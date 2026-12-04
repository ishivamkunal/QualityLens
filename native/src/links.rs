//! Link validation.
//!
//! The classification rules are a direct port of `engines/link/validator.js`
//! (`classify`, `hostMatches`, `registrableDomain`, `environmentToken`,
//! `mergePageFiles`) so the Rust and JavaScript engines agree on every
//! category. What changes is the execution model:
//!
//!   * a global concurrency cap AND a per-host cap with minimum spacing, so a
//!     large page cannot hammer one server;
//!   * a timeout per request and an optional deadline for the whole run;
//!   * cancellation (Ctrl+C / a token) that stops new work and still writes
//!     the partial result, flagged as such;
//!   * every failure keeps its reason; nothing is reported as success-shaped.

use anyhow::{Context, Result};
use regex::Regex;
use reqwest::{redirect::Policy, Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Semaphore};
use tokio_util::sync::CancellationToken;
use url::Url;

pub const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";

/// The browser identity the dashboard passes (QL_USER_AGENT, QL_SEC_CH_UA,
/// QL_SEC_CH_UA_PLATFORM), so these checks present the same version and
/// platform as the capture browser. Defaults apply when run on its own.
pub struct Identity {
    pub ua: String,
    pub sec_ch_ua: String,
    pub platform: String,
}

fn env_or(name: &str, fallback: &str) -> String {
    std::env::var(name).ok().filter(|v| !v.is_empty() && !v.contains(['\r', '\n'])).unwrap_or_else(|| fallback.to_string())
}

pub static IDENTITY: LazyLock<Identity> = LazyLock::new(|| Identity {
    ua: env_or("QL_USER_AGENT", DEFAULT_UA),
    sec_ch_ua: env_or("QL_SEC_CH_UA", "\"Chromium\";v=\"149\", \"Not)A;Brand\";v=\"24\""),
    platform: env_or("QL_SEC_CH_UA_PLATFORM", "\"Windows\""),
});

/// Request headers for the site under test only, from QL_SITE_HEADERS
/// (`{"headers": {...}, "hosts": [...]}`). Never sent to other hosts or over
/// a connection whose certificate was not verified.
#[derive(Clone, Default)]
pub struct SiteHeaders {
    pub headers: Vec<(reqwest::header::HeaderName, reqwest::header::HeaderValue)>,
    pub hosts: HashSet<String>,
}

pub fn parse_site_headers(raw: &str) -> SiteHeaders {
    use reqwest::header::{HeaderName, HeaderValue};
    let mut out = SiteHeaders { headers: Vec::new(), hosts: HashSet::new() };
    let Ok(v) = serde_json::from_str::<Value>(raw) else { return out };
    let forbidden = Regex::new(r"(?i)^(host|content-length|connection|transfer-encoding|upgrade|keep-alive|te|trailer|proxy-.*)$").unwrap();
    if let Some(map) = v.get("headers").and_then(Value::as_object) {
        for (name, value) in map {
            let (Some(value), false) = (value.as_str(), forbidden.is_match(name)) else { continue };
            if let (Ok(n), Ok(val)) = (HeaderName::from_bytes(name.as_bytes()), HeaderValue::from_str(value)) {
                out.headers.push((n, val));
            }
        }
    }
    if let Some(hosts) = v.get("hosts").and_then(Value::as_array) {
        out.hosts = hosts.iter().filter_map(Value::as_str).map(str::to_lowercase).collect();
    }
    out
}

pub static SITE_HEADERS: LazyLock<SiteHeaders> = LazyLock::new(|| parse_site_headers(&std::env::var("QL_SITE_HEADERS").unwrap_or_default()));

impl SiteHeaders {
    pub fn apply(&self, h: &mut reqwest::header::HeaderMap, url: &Url) {
        if url.host_str().is_some_and(|host| self.hosts.contains(&host.to_lowercase())) {
            for (n, v) in &self.headers {
                h.insert(n.clone(), v.clone());
            }
        }
    }
    pub fn strip(&self, h: &mut reqwest::header::HeaderMap) {
        for (n, _) in &self.headers {
            h.remove(n);
        }
    }
}
const GOOGLEBOT_UA: &str = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const CC_SLD: [&str; 8] = ["co", "com", "org", "net", "gov", "edu", "ac", "me"];
const ENV_TOKENS: [&str; 16] = [
    "stage", "staging", "stg", "dev", "develop", "development", "qa", "uat", "test", "testing", "preprod", "pre-prod", "preview", "sandbox", "sbx",
    "integration",
];
static PLATFORM_HOSTS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(\.acquia-sites\.com|\.pantheonsite\.io|\.azurewebsites\.net|\.herokuapp\.com|\.netlify\.app|\.vercel\.app|\.amplifyapp\.com|\.web\.app|\.ngrok(-free)?\.(io|app)|\.wpengine\.com|\.kinsta\.cloud|\.cloudwaysapps\.com)$").unwrap()
});
static PRIVATE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)").unwrap());
static TRANSIENT_ERRORS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)timeout|ECONNRESET|socket hang up|EAI_AGAIN|ETIMEDOUT|EPIPE|connection reset|timed out").unwrap());
const TRANSIENT_STATUS: [u16; 3] = [502, 503, 504];
/// "Alive but guarded": bot protection, rate limits, LinkedIn's 999.
pub const GUARDED_STATUS: [u16; 4] = [401, 403, 429, 999];

pub fn registrable_domain(host: &str) -> String {
    let host = host.to_lowercase();
    let host = host.trim_end_matches('.');
    let parts: Vec<&str> = host.split('.').collect();
    if parts.len() <= 2 {
        return parts.join(".");
    }
    let last = parts[parts.len() - 1];
    if last.len() == 2 && CC_SLD.contains(&parts[parts.len() - 2]) {
        return parts[parts.len() - 3..].join(".");
    }
    parts[parts.len() - 2..].join(".")
}

/// A dotted entry matches that host or any sub-domain; a bare token (uat,
/// test-) matches only on a host-label boundary.
pub fn host_matches(host: &str, leak_hosts: &[String]) -> bool {
    if host.is_empty() {
        return false;
    }
    let h = host.to_lowercase();
    leak_hosts.iter().any(|raw| {
        let mut lh = raw.to_lowercase().trim().to_string();
        for prefix in ["https://", "http://"] {
            if let Some(rest) = lh.strip_prefix(prefix) {
                lh = rest.to_string();
            }
        }
        if let Some(i) = lh.find('/') {
            lh.truncate(i);
        }
        let lh = lh.trim_start_matches('.').to_string();
        if lh.is_empty() {
            return false;
        }
        if lh.contains('.') {
            return h == lh || h.ends_with(&format!(".{lh}"));
        }
        Regex::new(&format!("(^|[.-]){}", regex::escape(&lh))).map(|re| re.is_match(&h)).unwrap_or(false)
    })
}

/// The environment token carried by a host, or "" for a production-looking one.
pub fn environment_token(host: &str) -> &'static str {
    let h = host.to_lowercase();
    if h.is_empty() {
        return "";
    }
    if PLATFORM_HOSTS.is_match(&h) {
        return "platform origin";
    }
    if PRIVATE.is_match(&h) {
        return "private address";
    }
    let parts: Vec<&str> = h.split('.').collect();
    let head = parts[..parts.len().saturating_sub(1)].join(".");
    let labels: Vec<&str> = head.split(['.', '-']).collect();
    ENV_TOKENS.iter().find(|t| labels.contains(t)).copied().unwrap_or("")
}

/// Outcome of resolving one URL.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolved {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub final_url: String,
    pub redirects: u32,
    pub tls_relaxed: bool,
    #[serde(default)]
    pub in_browser: bool,
    #[serde(default)]
    pub ms: u64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Classification {
    pub category: &'static str,
    pub status: Option<u16>,
    pub detail: String,
}

fn host_of(u: &str) -> String {
    Url::parse(u).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default()
}

/// Same order as validator.js: skipped → declared leak → network error →
/// guarded → HTTP error → environment host → external → redirect → ok.
pub fn classify(href: &str, page_host: &str, r: &Resolved, leak_hosts: &[String]) -> Classification {
    let c = |category: &'static str, status: Option<u16>, detail: String| Classification { category, status, detail };
    let host = host_of(href);
    if host.is_empty() {
        return c("skipped", None, "unparseable".into());
    }
    let status = r.status;
    let final_host = if r.final_url.is_empty() { host.clone() } else { host_of(&r.final_url) };
    let final_host = if final_host.is_empty() { host.clone() } else { final_host };

    if host_matches(&host, leak_hosts) {
        return c("env-leak", status, "declared leak host".into());
    }
    if final_host != host && host_matches(&final_host, leak_hosts) {
        return c("env-leak", status, "redirects to a declared leak host".into());
    }
    let same_site = registrable_domain(&host) == registrable_domain(page_host);
    if let Some(err) = &r.error {
        if !same_site && TRANSIENT_ERRORS.is_match(err) {
            return c("external", None, format!("external, not verified ({err})"));
        }
        return c("broken", None, err.clone());
    }
    if let Some(s) = status {
        if GUARDED_STATUS.contains(&s) {
            if !same_site {
                return c("external", status, format!("external, not verified (HTTP {s})"));
            }
            return c("blocked", status, "access-restricted".into());
        }
        if s >= 400 {
            return c("broken", status, format!("HTTP {s}"));
        }
    }
    let page_env = environment_token(page_host);
    let link_env = match environment_token(&host) {
        "" if final_host != host => environment_token(&final_host),
        e => e,
    };
    if !link_env.is_empty() && page_env.is_empty() && (same_site || link_env == "platform origin" || link_env == "private address") {
        return c("env-leak", status, format!("points to a non-production host ({link_env})"));
    }
    if !same_site {
        return c("external", status, "external domain".into());
    }
    if r.redirects > 0 {
        return c("redirect", status, format!("{} redirect(s)", r.redirects));
    }
    if final_host != host {
        return c("redirect", status, format!("redirects to {final_host}"));
    }
    c("ok", status, "ok".into())
}

// ── Resolver ────────────────────────────────────────────────────────────────

#[derive(Clone)]
pub struct ResolverConfig {
    pub concurrency: usize,
    pub per_host: usize,
    pub host_spacing: Duration,
    pub timeout: Duration,
    pub max_redirects: u32,
    pub authorization: Option<String>,
    pub auth_hosts: HashSet<String>,
    /// Never retry with certificate checks off (the run asked for strict TLS).
    pub strict_tls: bool,
    /// Headers for the site under test only.
    pub site: SiteHeaders,
}

impl Default for ResolverConfig {
    fn default() -> Self {
        Self {
            concurrency: 8,
            per_host: 2,
            host_spacing: Duration::from_millis(150),
            timeout: Duration::from_secs(15),
            max_redirects: 10,
            authorization: None,
            auth_hosts: HashSet::new(),
            strict_tls: false,
            site: SiteHeaders::default(),
        }
    }
}

/// Bounded, polite HTTP resolution shared by the link checker and the crawler.
pub struct Resolver {
    strict: Client,
    relaxed: Client,
    cfg: ResolverConfig,
    global: Arc<Semaphore>,
    hosts: Mutex<HashMap<String, (Arc<Semaphore>, Arc<Mutex<Instant>>)>>,
}

impl Resolver {
    pub fn new(cfg: ResolverConfig) -> Result<Self> {
        let build = |relaxed: bool| {
            Client::builder()
                .redirect(Policy::none())
                .timeout(cfg.timeout)
                .danger_accept_invalid_certs(relaxed)
                .pool_max_idle_per_host(cfg.per_host)
                .build()
        };
        Ok(Self {
            strict: build(false)?,
            relaxed: build(true)?,
            global: Arc::new(Semaphore::new(cfg.concurrency.max(1))),
            hosts: Mutex::new(HashMap::new()),
            cfg,
        })
    }

    async fn host_slot(&self, host: &str) -> (Arc<Semaphore>, Arc<Mutex<Instant>>) {
        let mut map = self.hosts.lock().await;
        map.entry(host.to_string())
            .or_insert_with(|| (Arc::new(Semaphore::new(self.cfg.per_host.max(1))), Arc::new(Mutex::new(Instant::now() - Duration::from_secs(60)))))
            .clone()
    }

    /// Request headers. `auth_origin` is the origin of the URL originally being
    /// checked: credentials and site headers never follow a redirect to a
    /// different origin, never ride an unverified connection, and never go out
    /// with the crawler-UA retry (which is what `sensitive` controls).
    fn request_headers(
        &self,
        ua: &str,
        url: &Url,
        relaxed: bool,
        auth_origin: Option<&str>,
        sensitive: bool,
    ) -> reqwest::header::HeaderMap {
        let mut h = self.headers(ua, url, auth_origin, sensitive);
        if relaxed {
            h.remove(reqwest::header::AUTHORIZATION);
            self.cfg.site.strip(&mut h);
        }
        h
    }

    fn headers(
        &self,
        ua: &str,
        url: &Url,
        auth_origin: Option<&str>,
        sensitive: bool,
    ) -> reqwest::header::HeaderMap {
        use reqwest::header::*;
        let mut h = HeaderMap::new();
        h.insert(USER_AGENT, HeaderValue::from_str(ua).unwrap());
        h.insert(ACCEPT, HeaderValue::from_static("text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"));
        h.insert(ACCEPT_LANGUAGE, HeaderValue::from_static("en-US,en;q=0.9"));
        if !ua.contains("bot") {
            // Client hints matching the user-agent (same version and platform).
            if let Ok(v) = HeaderValue::from_str(&IDENTITY.sec_ch_ua) {
                h.insert("sec-ch-ua", v);
            }
            h.insert("sec-ch-ua-mobile", HeaderValue::from_static("?0"));
            if let Ok(v) = HeaderValue::from_str(&IDENTITY.platform) {
                h.insert("sec-ch-ua-platform", v);
            }
            h.insert("Sec-Fetch-Dest", HeaderValue::from_static("document"));
            h.insert("Sec-Fetch-Mode", HeaderValue::from_static("navigate"));
            h.insert("Sec-Fetch-Site", HeaderValue::from_static("same-origin"));
            h.insert("Upgrade-Insecure-Requests", HeaderValue::from_static("1"));
        }
        if let Ok(v) = HeaderValue::from_str(&format!("{}/", url.origin().ascii_serialization())) {
            h.insert(REFERER, v);
        }
        // Credentials go only to the original origin (a different port on the
        // same host is a different service), and only on requests that are
        // allowed to carry them at all.
        if sensitive {
            if let Some(auth) = &self.cfg.authorization {
                let origin = url.origin().ascii_serialization();
                let declared = url.host_str()
                    .is_some_and(|host| self.cfg.auth_hosts.contains(&host.to_lowercase()));
                if auth_origin == Some(origin.as_str()) && declared {
                    if let Ok(v) = HeaderValue::from_str(auth) {
                        h.insert(AUTHORIZATION, v);
                    }
                }
            }
            self.cfg.site.apply(&mut h, url);
        }
        h
    }

    /// One request, inside the global and per-host limits.
    async fn once(
        &self,
        url: &Url,
        method: Method,
        ua: &str,
        relaxed: bool,
        auth_origin: Option<&str>,
        sensitive: bool,
    ) -> std::result::Result<reqwest::Response, String> {
        let host = url.host_str().unwrap_or("").to_lowercase();
        let (host_sem, last) = self.host_slot(&host).await;
        let _g = self.global.acquire().await.map_err(|e| e.to_string())?;
        let _h = host_sem.acquire().await.map_err(|e| e.to_string())?;
        {
            let mut last = last.lock().await;
            let wait = self.cfg.host_spacing.saturating_sub(last.elapsed());
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
            }
            *last = Instant::now();
        }
        let client = if relaxed { &self.relaxed } else { &self.strict };
        client.request(method, url.clone()).headers(self.request_headers(ua, url, relaxed, auth_origin, sensitive)).send().await.map_err(describe_error)
    }

    /// Follow redirects with HEAD→GET fallback, TLS-relaxed retry, one
    /// transient retry and a crawler-UA retry on bot walls (validator.js rules).
    pub async fn resolve(&self, href: &str) -> Resolved {
        let started = Instant::now();
        let mut out = Resolved { final_url: href.to_string(), ..Default::default() };
        let Ok(mut current) = Url::parse(href) else {
            out.error = Some("invalid-url".into());
            return out;
        };
        // Only the originally requested origin may receive credentials, even
        // if a redirect later lands back on a host in --auth-host (or on the
        // same hostname at a different port).
        let auth_origin = current.origin().ascii_serialization();
        let auth_origin = Some(auth_origin.as_str());
        let mut relaxed = false;
        for _ in 0..=self.cfg.max_redirects {
            let mut method = Method::HEAD;
            let mut res = self.once(&current, method.clone(), &IDENTITY.ua, relaxed, auth_origin, true).await;
            if let Err(e) = &res {
                if is_tls_error(e) && !relaxed && !self.cfg.strict_tls {
                    relaxed = true;
                    res = self.once(&current, method.clone(), &IDENTITY.ua, true, auth_origin, true).await;
                }
            }
            let transient = match &res {
                Err(e) => TRANSIENT_ERRORS.is_match(e),
                Ok(r) => TRANSIENT_STATUS.contains(&r.status().as_u16()),
            };
            if transient {
                tokio::time::sleep(Duration::from_millis(700)).await;
                method = Method::GET;
                res = self.once(&current, method.clone(), &IDENTITY.ua, relaxed, auth_origin, true).await;
            }
            if let Ok(r) = &res {
                if method == Method::HEAD && [400, 403, 404, 405, 501].contains(&r.status().as_u16()) {
                    method = Method::GET;
                    res = self.once(&current, method.clone(), &IDENTITY.ua, relaxed, auth_origin, true).await;
                }
            }
            if let Ok(r) = &res {
                if r.status() == StatusCode::FORBIDDEN {
                    // A crawler-UA retry is not an authenticated request.
                    if let Ok(retry) = self.once(&current, Method::GET, GOOGLEBOT_UA, relaxed, None, false).await {
                        if retry.status().as_u16() < 400 {
                            res = Ok(retry);
                        }
                    }
                }
            }
            match res {
                Err(e) => {
                    out.error = Some(e);
                    break;
                }
                Ok(r) => {
                    let status = r.status().as_u16();
                    if (300..400).contains(&status) {
                        if let Some(next) = r.headers().get("location").and_then(|l| l.to_str().ok()).and_then(|l| current.join(l).ok()) {
                            current = next;
                            out.redirects += 1;
                            out.final_url = current.to_string();
                            continue;
                        }
                    }
                    out.status = Some(status);
                    out.final_url = current.to_string();
                    break;
                }
            }
        }
        if out.status.is_none() && out.error.is_none() {
            out.status = Some(310);
            out.error = None;
        }
        out.tls_relaxed = relaxed;
        out.ms = started.elapsed().as_millis() as u64;
        out
    }
}

fn is_tls_error(e: &str) -> bool {
    let e = e.to_lowercase();
    e.contains("certificate") || e.contains("tls") || e.contains("ssl") || e.contains("altname") || e.contains("self signed")
}

fn describe_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        return "timeout".into();
    }
    // The innermost cause is the useful one ("dns error", "connection refused").
    let mut msg = e.to_string();
    let mut source = std::error::Error::source(&e);
    while let Some(s) = source {
        msg = s.to_string();
        source = s.source();
    }
    msg
}

// ── Link data (written by the scan runner) ──────────────────────────────────

/// Fold page × screen files into one record per page, deduped by destination
/// AND text, each link tagged with the screens it appeared on.
pub fn merge_page_files(files: &[Value]) -> Vec<Value> {
    let mut order: Vec<String> = Vec::new();
    let mut pages: HashMap<String, (Value, Vec<String>, Vec<String>, HashMap<String, Value>)> = HashMap::new();
    for data in files {
        let Some(links) = data.get("links").and_then(Value::as_array) else { continue };
        let key = ["pageLabel", "requestedUrl", "pageUrl"]
            .iter()
            .find_map(|k| data.get(*k).and_then(Value::as_str).filter(|s| !s.is_empty()))
            .unwrap_or("")
            .to_string();
        let device = data.get("viewport").and_then(Value::as_str).unwrap_or("desktop").to_string();
        let entry = pages.entry(key.clone()).or_insert_with(|| {
            order.push(key.clone());
            let page_url = data.get("requestedUrl").or_else(|| data.get("pageUrl")).cloned().unwrap_or(Value::Null);
            let head = serde_json::json!({
                "pageUrl": page_url,
                "finalUrl": data.get("pageUrl").cloned().unwrap_or(Value::Null),
                "pageLabel": data.get("pageLabel").cloned().unwrap_or(Value::String(String::new())),
            });
            (head, Vec::new(), Vec::new(), HashMap::new())
        });
        if !entry.1.contains(&device) {
            entry.1.push(device.clone());
        }
        for link in links {
            let Some(href) = link.get("href").and_then(Value::as_str) else { continue };
            let text = link.get("text").and_then(Value::as_str).unwrap_or("");
            let lk = format!("{href}\n{text}");
            match entry.3.get_mut(&lk) {
                Some(existing) => {
                    let devices = existing["devices"].as_array_mut().unwrap();
                    if !devices.iter().any(|d| d == &device) {
                        devices.push(Value::String(device.clone()));
                    }
                    let verified = existing.get("verifiedInBrowser").and_then(Value::as_bool).unwrap_or(false);
                    if !verified && link.get("verifiedInBrowser").and_then(Value::as_bool).unwrap_or(false) {
                        let devices = existing["devices"].clone();
                        *existing = link.clone();
                        existing["devices"] = devices;
                    }
                }
                None => {
                    let mut l = link.clone();
                    l["devices"] = serde_json::json!([device]);
                    entry.2.push(lk.clone());
                    entry.3.insert(lk, l);
                }
            }
        }
    }
    order
        .into_iter()
        .map(|key| {
            let (mut head, devices, link_order, mut links) = pages.remove(&key).unwrap();
            let total = devices.len();
            let list: Vec<Value> = link_order
                .iter()
                .map(|k| {
                    let mut l = links.remove(k).unwrap();
                    let ds: Vec<String> = l["devices"].as_array().unwrap().iter().filter_map(|d| d.as_str().map(str::to_string)).collect();
                    l["deviceScope"] = Value::String(if ds.len() == total { "all".into() } else { format!("{} only", ds.join(" + ")) });
                    l
                })
                .collect();
            head["devices"] = serde_json::json!(devices);
            head["links"] = Value::Array(list);
            head
        })
        .collect()
}

pub fn read_link_files(dir: &Path) -> Result<Vec<Value>> {
    let mut names: Vec<_> = std::fs::read_dir(dir)
        .with_context(|| format!("cannot read link data in {}", dir.display()))?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    names.sort();
    Ok(names
        .iter()
        .filter_map(|p| std::fs::read_to_string(p).ok())
        .filter_map(|s| serde_json::from_str(&s).ok())
        .collect())
}

pub struct ValidateOptions {
    pub leak_hosts: Vec<String>,
    pub resolver: ResolverConfig,
    pub deadline: Option<Duration>,
}

/// Validate merged link data. Same output shape as validator.js
/// (`{ summary, pages, validatedAt }`) plus `engine`, `partial` and timings.
pub async fn validate(files: &[Value], opts: ValidateOptions, cancel: CancellationToken, progress: impl Fn(usize, usize) + Send + Sync + 'static) -> Result<Value> {
    let started = Instant::now();
    let pages = merge_page_files(files);

    // In-browser evidence for one URL is trusted everywhere it appears; a
    // transient gateway status from the browser is re-verified here.
    let mut results: HashMap<String, Resolved> = HashMap::new();
    for page in &pages {
        for link in page["links"].as_array().unwrap() {
            let href = link["href"].as_str().unwrap_or("").to_string();
            if results.contains_key(&href) {
                continue;
            }
            let verified = link.get("verifiedInBrowser").and_then(Value::as_bool).unwrap_or(false);
            if let (true, Some(status)) = (verified, link.get("browserStatus").and_then(Value::as_u64)) {
                if !TRANSIENT_STATUS.contains(&(status as u16)) {
                    let final_url = link.get("browserFinalUrl").and_then(Value::as_str).unwrap_or(&href).to_string();
                    let redirects = if final_url.split('#').next() != Some(href.as_str()) { 1 } else { 0 };
                    results.insert(href.clone(), Resolved { status: Some(status as u16), final_url, redirects, in_browser: true, ..Default::default() });
                }
            }
        }
    }
    let mut pending: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    for page in &pages {
        for link in page["links"].as_array().unwrap() {
            let href = link["href"].as_str().unwrap_or("").to_string();
            if !results.contains_key(&href) && seen.insert(href.clone()) {
                pending.push(href);
            }
        }
    }

    let total = pending.len();
    let resolver = Arc::new(Resolver::new(opts.resolver)?);
    let resolved: Arc<Mutex<HashMap<String, Resolved>>> = Arc::new(Mutex::new(HashMap::new()));
    let done = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let progress = Arc::new(progress);
    let deadline_hit = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut tasks = tokio::task::JoinSet::new();
    // Tasks are created lazily inside a bounded window so a page with 50 000
    // links never allocates 50 000 futures at once.
    let window = Arc::new(Semaphore::new(64));
    for href in pending {
        let permit = tokio::select! {
            p = window.clone().acquire_owned() => p?,
            _ = cancel.cancelled() => break,
        };
        if let Some(limit) = opts.deadline {
            if started.elapsed() > limit {
                deadline_hit.store(true, std::sync::atomic::Ordering::Relaxed);
                break;
            }
        }
        let (resolver, resolved, done, progress, cancel) = (resolver.clone(), resolved.clone(), done.clone(), progress.clone(), cancel.clone());
        tasks.spawn(async move {
            let _permit = permit;
            let r = tokio::select! {
                r = resolver.resolve(&href) => r,
                _ = cancel.cancelled() => return,
            };
            resolved.lock().await.insert(href, r);
            let n = done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            progress(n, total);
        });
    }
    while tasks.join_next().await.is_some() {}
    results.extend(resolved.lock().await.drain());

    let cancelled = cancel.is_cancelled();
    let mut summary: BTreeMap<&str, u64> = ["ok", "broken", "blocked", "external", "redirect", "env-leak", "skipped", "unchecked"].iter().map(|k| (*k, 0)).collect();
    let mut out_pages = Vec::new();
    for page in pages {
        let page_host = host_of(page["finalUrl"].as_str().or(page["pageUrl"].as_str()).unwrap_or(""));
        let links: Vec<Value> = page["links"]
            .as_array()
            .unwrap()
            .iter()
            .map(|link| {
                let href = link["href"].as_str().unwrap_or("");
                let mut l = link.clone();
                match results.get(href) {
                    Some(r) => {
                        let c = classify(href, &page_host, r, &opts.leak_hosts);
                        l["category"] = Value::String(c.category.into());
                        l["status"] = serde_json::json!(c.status);
                        l["detail"] = Value::String(c.detail);
                        l["finalUrl"] = Value::String(if r.final_url.is_empty() { href.into() } else { r.final_url.clone() });
                        l["tlsRelaxed"] = Value::Bool(r.tls_relaxed);
                        l["verifiedInBrowser"] = Value::Bool(r.in_browser);
                    }
                    // Not checked because the run was cancelled or hit its
                    // deadline: never shown as OK.
                    None => {
                        l["category"] = Value::String("unchecked".into());
                        l["status"] = Value::Null;
                        l["detail"] = Value::String("not checked (run stopped early)".into());
                    }
                }
                *summary.get_mut(l["category"].as_str().unwrap()).unwrap() += 1;
                l
            })
            .collect();
        out_pages.push(serde_json::json!({
            "pageUrl": page["pageUrl"], "pageLabel": page["pageLabel"], "pageHost": page_host,
            "devices": page["devices"], "links": links,
        }));
    }
    let partial = cancelled || deadline_hit.load(std::sync::atomic::Ordering::Relaxed);
    Ok(serde_json::json!({
        "summary": summary,
        "pages": out_pages,
        "validatedAt": now_iso(),
        "engine": { "name": "qlens", "version": env!("CARGO_PKG_VERSION") },
        "partial": partial,
        "partialReason": if cancelled { "cancelled" } else if partial { "deadline" } else { "" },
        "durationMs": started.elapsed().as_millis() as u64,
        "checkedServerSide": total,
    }))
}

pub fn now_iso() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let (days, rem) = (secs / 86400, secs % 86400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days as i64 + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

#[cfg(test)]
mod tests {
    #[test]
    fn credentials_never_ride_an_unverified_connection() {
        let cfg = ResolverConfig { authorization: Some("Basic c2VjcmV0".into()), auth_hosts: ["site.test".to_string()].into_iter().collect(), ..Default::default() };
        let r = Resolver::new(cfg).unwrap();
        let own = Url::parse("https://site.test/a").unwrap();
        let other = Url::parse("https://cdn.test/a").unwrap();
        assert!(r.request_headers("ua", &own, false, Some("https://site.test"), true).contains_key(reqwest::header::AUTHORIZATION));
        assert!(!r.request_headers("ua", &own, true, Some("https://site.test"), true).contains_key(reqwest::header::AUTHORIZATION), "relaxed TLS drops credentials");
        assert!(!r.request_headers("ua", &other, false, Some("https://site.test"), true).contains_key(reqwest::header::AUTHORIZATION), "redirect targets never get them");
        assert!(!r.request_headers("ua", &own, false, None, false).contains_key(reqwest::header::AUTHORIZATION), "the crawler-UA retry is credential-free");
        let other_port = Url::parse("https://site.test:8443/a").unwrap();
        assert!(!r.request_headers("ua", &other_port, false, Some("https://site.test"), true).contains_key(reqwest::header::AUTHORIZATION), "a different port is a different service");
    }

    #[test]
    fn site_headers_go_only_to_the_site_over_verified_tls() {
        let site = parse_site_headers(r#"{"headers":{"X-Allow":"token","Host":"evil","Bad":"a\r\nb"},"hosts":["Site.test"]}"#);
        assert_eq!(site.headers.len(), 1, "Host and values with line breaks are refused");
        let r = Resolver::new(ResolverConfig { site, ..Default::default() }).unwrap();
        let own = Url::parse("https://site.test/a").unwrap();
        let other = Url::parse("https://cdn.test/a").unwrap();
        assert_eq!(r.request_headers("ua", &own, false, None, true).get("x-allow").unwrap(), "token");
        assert!(!r.request_headers("ua", &own, true, None, true).contains_key("x-allow"), "relaxed TLS drops them");
        assert!(!r.request_headers("ua", &other, false, None, true).contains_key("x-allow"), "other hosts never get them");
        assert!(!r.request_headers("ua", &own, false, None, false).contains_key("x-allow"), "the crawler-UA retry carries no allowlist token");
        assert!(parse_site_headers("not json").headers.is_empty());
    }

    use super::*;

    fn ok(final_url: &str) -> Resolved {
        Resolved { status: Some(200), final_url: final_url.into(), ..Default::default() }
    }

    // The same cases as tests/scan-runner.test.cjs, so both engines agree.
    #[test]
    fn classification_matches_the_javascript_rules() {
        let none: Vec<String> = vec![];
        assert_eq!(classify("https://shop.example.com/", "www.example.com", &ok("https://shop.example.com/"), &none).category, "ok");
        assert_eq!(classify("https://staging.example.com/", "www.example.com", &ok("https://staging.example.com/"), &none).category, "env-leak");
        assert_eq!(classify("https://staging.example.com/a", "staging.example.com", &ok("https://staging.example.com/a"), &none).category, "ok");
        let uat = vec!["uat".to_string()];
        assert_eq!(classify("https://uat-brand.com/", "brand.com", &ok(""), &uat).category, "env-leak");
        assert_eq!(classify("https://evaluation.com/", "brand.com", &ok(""), &uat).category, "external");
        let st = |s: u16| Resolved { status: Some(s), ..Default::default() };
        assert_eq!(classify("https://www.linkedin.com/x", "brand.com", &st(999), &none).category, "external");
        assert_eq!(classify("https://brand.com/x", "brand.com", &st(403), &none).category, "blocked");
        assert_eq!(classify("https://brand.com/x", "brand.com", &st(404), &none).category, "broken");
        assert_eq!(environment_token("preview-app.vercel.app"), "platform origin");
        assert_eq!(environment_token("www.contest.com"), "");
        assert_eq!(registrable_domain("a.b.example.co.uk"), "example.co.uk");
    }

    #[test]
    fn network_errors_are_broken_unless_external_and_transient() {
        let err = |e: &str| Resolved { error: Some(e.into()), ..Default::default() };
        assert_eq!(classify("https://brand.com/x", "brand.com", &err("dns error"), &[]).category, "broken");
        assert_eq!(classify("https://other.org/x", "brand.com", &err("timeout"), &[]).category, "external");
        assert_eq!(classify("not a url", "brand.com", &err("x"), &[]).category, "skipped");
    }

    #[test]
    fn merge_keeps_text_variants_and_device_scope() {
        let files = vec![
            serde_json::json!({"pageLabel":"p","pageUrl":"https://a.test/","viewport":"desktop","links":[{"href":"https://a.test/x","text":"X"}]}),
            serde_json::json!({"pageLabel":"p","pageUrl":"https://a.test/","viewport":"phone","links":[{"href":"https://a.test/x","text":"X"},{"href":"https://a.test/m","text":"Menu"},{"href":"https://a.test/x","text":"Other X"}]}),
        ];
        let merged = merge_page_files(&files);
        assert_eq!(merged.len(), 1);
        let links = merged[0]["links"].as_array().unwrap();
        assert_eq!(links.len(), 3);
        assert_eq!(links[0]["deviceScope"], "all");
        assert_eq!(links[1]["deviceScope"], "phone only");
    }

    #[test]
    fn timestamps_are_iso() {
        let t = now_iso();
        assert_eq!(t.len(), 20);
        assert!(t.ends_with('Z'));
    }
}
