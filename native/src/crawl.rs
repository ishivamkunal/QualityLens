//! Bounded site crawler: discovers the pages of a website so they can be
//! checked. The product previously relied on sitemap import alone.
//!
//! Every dimension is bounded — pages, depth, wall-clock time, total and
//! per-host concurrency, per-host request spacing, response size, redirects —
//! and the crawl can be cancelled at any moment, returning what it found so
//! far, clearly marked partial.
//!
//! Scope protection: a crawl seeded on a public site never follows links into
//! loopback, private or link-local addresses (checked after DNS resolution),
//! so the crawler cannot be turned into an internal-network scanner. Seeding
//! on a private host (local or VPN testing) allows that host's network.

use crate::links::{now_iso, IDENTITY};
use anyhow::{bail, Result};
use regex::Regex;
use reqwest::{redirect::Policy, Client};
use scraper::{Html, Selector};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Semaphore};
use tokio_util::sync::CancellationToken;
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    /// Only the seed's exact host.
    Host,
    /// The seed's registrable domain and all its sub-domains.
    Site,
    /// Only URLs under the seed's path.
    Prefix,
}

#[derive(Clone)]
pub struct CrawlOptions {
    pub max_pages: usize,
    pub max_depth: usize,
    pub max_duration: Duration,
    pub concurrency: usize,
    pub per_host: usize,
    pub host_spacing: Duration,
    pub timeout: Duration,
    pub max_bytes: usize,
    pub scope: Scope,
    pub include: Option<Regex>,
    pub exclude: Option<Regex>,
    pub respect_robots: bool,
    pub use_sitemaps: bool,
    pub keep_query: bool,
    pub allow_private: bool,
}

impl Default for CrawlOptions {
    fn default() -> Self {
        Self {
            max_pages: 200,
            max_depth: 6,
            max_duration: Duration::from_secs(180),
            concurrency: 6,
            per_host: 3,
            host_spacing: Duration::from_millis(200),
            timeout: Duration::from_secs(15),
            max_bytes: 3 * 1024 * 1024,
            scope: Scope::Site,
            include: None,
            exclude: None,
            respect_robots: true,
            use_sitemaps: true,
            keep_query: true,
            allow_private: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PageRecord {
    pub url: String,
    pub depth: usize,
    pub status: Option<u16>,
    pub content_type: String,
    pub title: String,
    pub canonical: Option<String>,
    pub redirected_to: Option<String>,
    pub links_found: usize,
    pub ms: u64,
    pub error: Option<String>,
    pub found_via: String,
    /// FNV-1a hash of the whitespace-normalised HTML; equal hashes are the
    /// same page served at two addresses (`/` and `/index.html`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicate_of: Option<String>,
}

fn fingerprint(html: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    let mut space = false;
    for b in html.bytes() {
        let ws = b.is_ascii_whitespace();
        if ws && space {
            continue;
        }
        space = ws;
        h ^= if ws { b' ' } else { b } as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

/// Query parameters that never change the page; dropped so one page is one URL.
const TRACKING: [&str; 10] = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "gclid", "fbclid", "msclkid", "mc_cid", "mc_eid"];
const SKIP_EXT: [&str; 22] = [
    "pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "avif", "mp4", "webm", "mp3", "zip", "gz", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "css", "js",
];

/// Canonical form used for deduplication.
pub fn normalize(raw: &Url, keep_query: bool) -> Option<Url> {
    if !matches!(raw.scheme(), "http" | "https") {
        return None;
    }
    let mut u = raw.clone();
    u.set_fragment(None);
    // Url already lowercases hosts and drops default ports.
    if keep_query {
        let kept: Vec<(String, String)> = u.query_pairs().filter(|(k, _)| !TRACKING.contains(&k.as_ref())).map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        if kept.is_empty() {
            u.set_query(None);
        } else {
            let mut sorted = kept;
            sorted.sort();
            u.query_pairs_mut().clear().extend_pairs(sorted);
        }
    } else {
        u.set_query(None);
    }
    if u.path().is_empty() {
        u.set_path("/");
    }
    Some(u)
}

fn in_scope(u: &Url, seed: &Url, scope: Scope) -> bool {
    let (Some(h), Some(sh)) = (u.host_str(), seed.host_str()) else { return false };
    match scope {
        Scope::Host => h == sh,
        Scope::Site => crate::links::registrable_domain(h) == crate::links::registrable_domain(sh),
        Scope::Prefix => h == sh && u.path().starts_with(seed.path().trim_end_matches(|c| c != '/')),
    }
}

fn looks_like_file(u: &Url) -> bool {
    u.path().rsplit('.').next().filter(|ext| ext.len() <= 5 && !ext.contains('/')).is_some_and(|ext| SKIP_EXT.contains(&ext.to_lowercase().as_str()))
}

pub fn is_private_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified() || v4.octets()[0] == 100 && (64..128).contains(&v4.octets()[1]),
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80,
    }
}

async fn host_is_private(host: &str) -> bool {
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        return is_private_ip(ip);
    }
    if host == "localhost" || host.ends_with(".localhost") {
        return true;
    }
    match tokio::net::lookup_host((host, 80)).await {
        Ok(addrs) => addrs.into_iter().any(|a| is_private_ip(a.ip())),
        Err(_) => false,
    }
}

/// Minimal robots.txt: the `User-agent: *` group's Disallow/Allow prefixes
/// (longest match wins) plus Sitemap lines.
#[derive(Default, Debug)]
pub struct Robots {
    rules: Vec<(String, bool)>,
    pub sitemaps: Vec<String>,
}

impl Robots {
    pub fn parse(text: &str) -> Self {
        let mut robots = Robots::default();
        let mut applies = false;
        let mut in_group_header = false;
        for line in text.lines() {
            let line = line.split('#').next().unwrap_or("").trim();
            let Some((key, value)) = line.split_once(':') else { continue };
            let (key, value) = (key.trim().to_lowercase(), value.trim());
            match key.as_str() {
                "user-agent" => {
                    if !in_group_header {
                        applies = false;
                    }
                    in_group_header = true;
                    if value == "*" {
                        applies = true;
                    }
                }
                "disallow" | "allow" => {
                    in_group_header = false;
                    if applies && !value.is_empty() {
                        robots.rules.push((value.to_string(), key == "allow"));
                    }
                }
                "sitemap" => robots.sitemaps.push(value.to_string()),
                _ => in_group_header = false,
            }
        }
        robots
    }

    pub fn allowed(&self, path: &str) -> bool {
        let mut best: Option<(usize, bool)> = None;
        for (prefix, allow) in &self.rules {
            let p = prefix.trim_end_matches('*').trim_end_matches('$');
            if path.starts_with(p) && best.is_none_or(|(len, _)| p.len() > len || (p.len() == len && *allow)) {
                best = Some((p.len(), *allow));
            }
        }
        best.is_none_or(|(_, allow)| allow)
    }
}

pub struct Crawl {
    pub pages: Vec<PageRecord>,
    pub discovered_not_fetched: Vec<String>,
    pub skipped: BTreeMap<String, u64>,
    pub limits_hit: Vec<String>,
    pub cancelled: bool,
    pub started: Instant,
}

impl Crawl {
    pub fn to_json(&self, seed: &Url, opts: &CrawlOptions) -> serde_json::Value {
        let html_pages: Vec<&PageRecord> = self.pages.iter().filter(|p| p.status.is_some_and(|s| s < 400) && p.content_type.contains("html") && p.duplicate_of.is_none()).collect();
        let duplicates: Vec<serde_json::Value> = self.pages.iter().filter_map(|p| p.duplicate_of.as_ref().map(|d| serde_json::json!({ "url": p.url, "sameAs": d }))).collect();
        serde_json::json!({
            "seed": seed.as_str(),
            "scope": opts.scope,
            "limits": { "maxPages": opts.max_pages, "maxDepth": opts.max_depth, "maxDurationSec": opts.max_duration.as_secs(), "concurrency": opts.concurrency, "perHost": opts.per_host },
            "respectRobots": opts.respect_robots,
            "pages": self.pages,
            // The list a scan should check: reachable HTML pages, canonical first.
            "urls": html_pages.iter().map(|p| p.url.clone()).collect::<Vec<_>>(),
            "duplicates": duplicates,
            "discoveredNotFetched": self.discovered_not_fetched.iter().take(500).collect::<Vec<_>>(),
            "skipped": self.skipped,
            "limitsHit": self.limits_hit,
            "partial": self.cancelled || !self.limits_hit.is_empty(),
            "cancelled": self.cancelled,
            "durationMs": self.started.elapsed().as_millis() as u64,
            "finishedAt": now_iso(),
            "engine": { "name": "qlens", "version": env!("CARGO_PKG_VERSION") },
        })
    }
}

struct Shared {
    opts: CrawlOptions,
    seed: Url,
    seed_private: bool,
    client: Client,
    global: Semaphore,
    hosts: Mutex<HashMap<String, (Arc<Semaphore>, Arc<Mutex<Instant>>)>>,
    robots: Mutex<HashMap<String, Arc<Robots>>>,
    private_cache: Mutex<HashMap<String, bool>>,
}

impl Shared {
    async fn slot(&self, host: &str) -> (Arc<Semaphore>, Arc<Mutex<Instant>>) {
        let mut map = self.hosts.lock().await;
        map.entry(host.to_string())
            .or_insert_with(|| (Arc::new(Semaphore::new(self.opts.per_host.max(1))), Arc::new(Mutex::new(Instant::now() - Duration::from_secs(60)))))
            .clone()
    }

    /// GET inside the global/per-host limits, body capped at max_bytes.
    async fn get(&self, url: &Url) -> std::result::Result<(u16, String, Option<String>, String), String> {
        let host = url.host_str().unwrap_or("").to_string();
        let (sem, last) = self.slot(&host).await;
        let _g = self.global.acquire().await.map_err(|e| e.to_string())?;
        let _h = sem.acquire().await.map_err(|e| e.to_string())?;
        {
            let mut last = last.lock().await;
            let wait = self.opts.host_spacing.saturating_sub(last.elapsed());
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
            *last = Instant::now();
        }
        let mut headers = reqwest::header::HeaderMap::new();
        crate::links::SITE_HEADERS.apply(&mut headers, url);
        let mut res = self
            .client
            .get(url.clone())
            .header("User-Agent", IDENTITY.ua.as_str())
            .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
            .headers(headers)
            .send()
            .await
            .map_err(|e| if e.is_timeout() { "timeout".to_string() } else { e.to_string() })?;
        let status = res.status().as_u16();
        let ct = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_lowercase();
        let location = res.headers().get("location").and_then(|v| v.to_str().ok()).map(str::to_string);
        let mut body = Vec::new();
        if ct.contains("html") || ct.contains("xml") || ct.contains("text/plain") {
            while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
                body.extend_from_slice(&chunk);
                if body.len() > self.opts.max_bytes {
                    body.truncate(self.opts.max_bytes);
                    break;
                }
            }
        }
        Ok((status, ct, location, String::from_utf8_lossy(&body).into_owned()))
    }

    async fn robots_for(&self, url: &Url) -> Arc<Robots> {
        let origin = url.origin().ascii_serialization();
        if let Some(r) = self.robots.lock().await.get(&origin) {
            return r.clone();
        }
        let robots = match Url::parse(&format!("{origin}/robots.txt")) {
            Ok(u) => match self.get(&u).await {
                Ok((200, _, _, body)) => Robots::parse(&body),
                _ => Robots::default(),
            },
            Err(_) => Robots::default(),
        };
        let robots = Arc::new(robots);
        self.robots.lock().await.insert(origin, robots.clone());
        robots
    }

    async fn blocked_private(&self, url: &Url) -> bool {
        if self.opts.allow_private || self.seed_private {
            return false;
        }
        let host = url.host_str().unwrap_or("").to_string();
        if let Some(v) = self.private_cache.lock().await.get(&host) {
            return *v;
        }
        let v = host_is_private(&host).await;
        self.private_cache.lock().await.insert(host, v);
        v
    }
}

fn extract(base: &Url, html: &str) -> (String, Option<String>, Vec<Url>) {
    let doc = Html::parse_document(html);
    let title = Selector::parse("title").ok().and_then(|s| doc.select(&s).next()).map(|t| t.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
    let canonical = Selector::parse("link[rel=canonical][href]").ok().and_then(|s| doc.select(&s).next()).and_then(|l| l.value().attr("href")).and_then(|h| base.join(h).ok()).map(|u| u.to_string());
    // A <base href> changes how relative links resolve.
    let base = Selector::parse("base[href]").ok().and_then(|s| doc.select(&s).next()).and_then(|b| b.value().attr("href")).and_then(|h| base.join(h).ok()).unwrap_or_else(|| base.clone());
    let links = Selector::parse("a[href], area[href]")
        .map(|s| {
            doc.select(&s)
                .filter(|a| a.value().attr("rel").is_none_or(|r| !r.contains("nofollow")) && a.value().attr("download").is_none())
                .filter_map(|a| a.value().attr("href"))
                .filter_map(|h| base.join(h.trim()).ok())
                .collect()
        })
        .unwrap_or_default();
    (title, canonical, links)
}

fn sitemap_locs(xml: &str) -> Vec<String> {
    let re = Regex::new(r"(?is)<loc>\s*(.*?)\s*</loc>").unwrap();
    re.captures_iter(xml).map(|c| c[1].replace("&amp;", "&")).collect()
}

pub async fn crawl(seed_raw: &str, opts: CrawlOptions, cancel: CancellationToken, on_page: impl Fn(&PageRecord, usize, usize) + Send + Sync + 'static) -> Result<(Url, Crawl)> {
    let seed = normalize(&Url::parse(seed_raw.trim()).map_err(|e| anyhow::anyhow!("invalid start address: {e}"))?, opts.keep_query).ok_or_else(|| anyhow::anyhow!("only http and https addresses can be crawled"))?;
    if opts.max_pages == 0 {
        bail!("max pages must be at least 1");
    }
    let started = Instant::now();
    let seed_private = host_is_private(seed.host_str().unwrap_or("")).await;
    let shared = Arc::new(Shared {
        client: Client::builder().redirect(Policy::none()).timeout(opts.timeout).build()?,
        global: Semaphore::new(opts.concurrency.max(1)),
        hosts: Mutex::new(HashMap::new()),
        robots: Mutex::new(HashMap::new()),
        private_cache: Mutex::new(HashMap::new()),
        seed: seed.clone(),
        seed_private,
        opts: opts.clone(),
    });

    let mut queue: VecDeque<(Url, usize, String)> = VecDeque::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut skipped: BTreeMap<String, u64> = BTreeMap::new();
    let bump = |k: &str, skipped: &mut BTreeMap<String, u64>| *skipped.entry(k.to_string()).or_insert(0) += 1;
    seen.insert(seed.to_string());
    queue.push_back((seed.clone(), 0, "seed".into()));

    // Sitemaps (robots.txt Sitemap lines, else /sitemap.xml) seed depth 1,
    // following one level of sitemap indexes, bounded by max_pages.
    if opts.use_sitemaps {
        let robots = shared.robots_for(&seed).await;
        let mut maps: Vec<String> = robots.sitemaps.clone();
        if maps.is_empty() {
            maps.push(format!("{}/sitemap.xml", seed.origin().ascii_serialization()));
        }
        let mut fetched = 0;
        while let Some(m) = maps.pop() {
            if fetched >= 20 || cancel.is_cancelled() {
                break;
            }
            fetched += 1;
            let Ok(mu) = Url::parse(&m) else { continue };
            if let Ok((200, _, _, body)) = shared.get(&mu).await {
                for loc in sitemap_locs(&body) {
                    let Ok(u) = Url::parse(&loc) else { continue };
                    if u.path().ends_with(".xml") || u.path().ends_with(".xml.gz") {
                        maps.push(loc);
                        continue;
                    }
                    if let Some(n) = normalize(&u, opts.keep_query) {
                        if in_scope(&n, &seed, opts.scope) && seen.len() < opts.max_pages * 4 && seen.insert(n.to_string()) {
                            queue.push_back((n, 1, "sitemap".into()));
                        }
                    }
                }
            }
        }
    }

    let mut pages: Vec<PageRecord> = Vec::new();
    let mut limits_hit: Vec<String> = Vec::new();
    let on_page = Arc::new(on_page);
    let mut tasks: tokio::task::JoinSet<(PageRecord, Vec<Url>)> = tokio::task::JoinSet::new();
    let mut scheduled = 0usize;
    let mut fingerprints: HashMap<String, String> = HashMap::new();

    loop {
        // Fill the worker window from the queue.
        while tasks.len() < opts.concurrency.max(1) && !cancel.is_cancelled() {
            if started.elapsed() > opts.max_duration {
                if !limits_hit.contains(&"maxDuration".to_string()) {
                    limits_hit.push("maxDuration".into());
                }
                break;
            }
            if scheduled >= opts.max_pages {
                if !queue.is_empty() && !limits_hit.contains(&"maxPages".to_string()) {
                    limits_hit.push("maxPages".into());
                }
                break;
            }
            let Some((url, depth, via)) = queue.pop_front() else { break };
            if opts.respect_robots && !shared.robots_for(&url).await.allowed(url.path()) {
                bump("robots", &mut skipped);
                continue;
            }
            if shared.blocked_private(&url).await {
                bump("privateNetwork", &mut skipped);
                continue;
            }
            scheduled += 1;
            let shared = shared.clone();
            tasks.spawn(async move { fetch_page(&shared, url, depth, via).await });
        }
        if tasks.is_empty() {
            break;
        }
        let next = tokio::select! {
            r = tasks.join_next() => r,
            _ = cancel.cancelled() => { tasks.abort_all(); while tasks.join_next().await.is_some() {} break; }
        };
        let Some(Ok((mut record, links))) = next else { continue };
        // The same HTML at a second address is recorded, not scanned twice.
        if let Some(fp) = &record.fingerprint {
            match fingerprints.get(fp) {
                Some(first) => record.duplicate_of = Some(first.clone()),
                None => {
                    fingerprints.insert(fp.clone(), record.url.clone());
                }
            }
        }
        let depth = record.depth;
        for link in links {
            let Some(n) = normalize(&link, opts.keep_query) else { bump("nonHttp", &mut skipped); continue };
            let key = n.to_string();
            if seen.contains(&key) {
                continue;
            }
            seen.insert(key.clone());
            if !in_scope(&n, &seed, opts.scope) {
                bump("outOfScope", &mut skipped);
                continue;
            }
            if looks_like_file(&n) {
                bump("file", &mut skipped);
                continue;
            }
            if opts.exclude.as_ref().is_some_and(|re| re.is_match(&key)) || opts.include.as_ref().is_some_and(|re| !re.is_match(&key)) {
                bump("filtered", &mut skipped);
                continue;
            }
            if depth + 1 > opts.max_depth {
                if !limits_hit.contains(&"maxDepth".to_string()) {
                    limits_hit.push("maxDepth".into());
                }
                bump("tooDeep", &mut skipped);
                continue;
            }
            queue.push_back((n, depth + 1, record.url.clone()));
        }
        on_page(&record, pages.len() + 1, (pages.len() + 1 + queue.len()).min(opts.max_pages));
        pages.push(record);
    }

    let cancelled = cancel.is_cancelled();
    Ok((
        seed,
        Crawl { pages, discovered_not_fetched: queue.into_iter().map(|(u, _, _)| u.to_string()).collect(), skipped, limits_hit, cancelled, started },
    ))
}

async fn fetch_page(shared: &Shared, url: Url, depth: usize, via: String) -> (PageRecord, Vec<Url>) {
    let started = Instant::now();
    let mut record = PageRecord { url: url.to_string(), depth, found_via: via, ..Default::default() };
    let mut current = url;
    for _ in 0..10 {
        match shared.get(&current).await {
            Err(e) => {
                record.error = Some(e);
                break;
            }
            Ok((status, ct, location, body)) => {
                if (300..400).contains(&status) {
                    if let Some(next) = location.and_then(|l| current.join(&l).ok()) {
                        let next = normalize(&next, shared.opts.keep_query).unwrap_or(next);
                        record.redirected_to = Some(next.to_string());
                        // A redirect that leaves the crawl's scope is recorded, not followed.
                        if !in_scope(&next, &shared.seed, shared.opts.scope) || shared.blocked_private(&next).await {
                            record.status = Some(status);
                            break;
                        }
                        current = next;
                        continue;
                    }
                }
                record.status = Some(status);
                record.content_type = ct.split(';').next().unwrap_or("").trim().to_string();
                record.ms = started.elapsed().as_millis() as u64;
                if status < 400 && ct.contains("html") {
                    let (title, canonical, links) = extract(&current, &body);
                    record.title = title.chars().take(200).collect();
                    record.canonical = canonical.filter(|c| c != record.url.as_str());
                    record.links_found = links.len();
                    record.fingerprint = Some(fingerprint(&body));
                    return (record, links);
                }
                return (record, vec![]);
            }
        }
    }
    record.ms = started.elapsed().as_millis() as u64;
    (record, vec![])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalization_drops_fragments_tracking_and_sorts_query() {
        let u = Url::parse("HTTPS://Example.COM:443/a?utm_source=x&b=2&a=1#top").unwrap();
        assert_eq!(normalize(&u, true).unwrap().as_str(), "https://example.com/a?a=1&b=2");
        assert_eq!(normalize(&u, false).unwrap().as_str(), "https://example.com/a");
        assert!(normalize(&Url::parse("mailto:a@b.c").unwrap(), true).is_none());
    }

    #[test]
    fn scope_rules() {
        let seed = Url::parse("https://www.shop.test/blog/").unwrap();
        let u = |s: &str| Url::parse(s).unwrap();
        assert!(in_scope(&u("https://cdn.shop.test/x"), &seed, Scope::Site));
        assert!(!in_scope(&u("https://cdn.shop.test/x"), &seed, Scope::Host));
        assert!(in_scope(&u("https://www.shop.test/blog/post"), &seed, Scope::Prefix));
        assert!(!in_scope(&u("https://www.shop.test/about"), &seed, Scope::Prefix));
        assert!(!in_scope(&u("https://other.test/"), &seed, Scope::Site));
    }

    #[test]
    fn robots_longest_match_wins_and_sitemaps_are_read() {
        let r = Robots::parse("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nAllow: /admin/public\nSitemap: https://x.test/sm.xml\n");
        assert!(r.allowed("/"));
        assert!(!r.allowed("/admin/secret"));
        assert!(r.allowed("/admin/public/page"));
        assert_eq!(r.sitemaps, vec!["https://x.test/sm.xml"]);
    }

    #[test]
    fn private_addresses_are_recognised() {
        for ip in ["127.0.0.1", "10.1.2.3", "192.168.0.10", "172.20.0.1", "169.254.1.1", "100.64.0.1", "::1", "fd00::1", "fe80::1"] {
            assert!(is_private_ip(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "1.1.1.1", "2606:4700::1111"] {
            assert!(!is_private_ip(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn fingerprints_ignore_whitespace_differences_only() {
        assert_eq!(fingerprint("<p>a  b</p>
"), fingerprint("<p>a b</p> "));
        assert_ne!(fingerprint("<p>a b</p>"), fingerprint("<p>a c</p>"));
    }

    #[test]
    fn files_are_not_crawled() {
        assert!(looks_like_file(&Url::parse("https://a.test/doc.PDF").unwrap()));
        assert!(!looks_like_file(&Url::parse("https://a.test/v1.2/page").unwrap()));
    }
}
