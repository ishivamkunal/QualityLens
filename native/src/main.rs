//! `qlens` — the QualityLens native engine.
//!
//! Results are written as versioned JSON (to --out, or stdout). With
//! --events, progress is streamed to stderr as one JSON object per line
//! (NDJSON) so the Node server, CI logs and a future desktop shell can all
//! consume the same stream. Ctrl+C stops new work and still writes the
//! partial result, marked as such.

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use qlens::{crawl, diff, evidence, links};
use regex::Regex;
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

/// Schema version of every JSON document qlens writes.
const SCHEMA: u32 = 1;

#[derive(Parser)]
#[command(name = "qlens", version, about = "QualityLens native engine: visual diff, link validation, crawling and run evidence")]
struct Cli {
    /// Stream progress to stderr as NDJSON events.
    #[arg(long, global = true)]
    events: bool,
    /// Cancel gracefully (writing the partial result) when stdin closes.
    /// Works on every platform, unlike signals; the Node bridge uses it.
    #[arg(long, global = true)]
    stdin_cancel: bool,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Compare two PNG screenshots.
    Diff {
        reference: PathBuf,
        test: PathBuf,
        /// Comparison options as JSON (same fields as the JavaScript engine).
        #[arg(long, default_value = "{}")]
        options: String,
        /// Where to write the heatmap PNG.
        #[arg(long)]
        heatmap: Option<PathBuf>,
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// Compare many pairs, one pair in memory at a time: a JSON array of
    /// { reference, test, heatmap?, options? } from a file or stdin ("-").
    DiffBatch {
        input: PathBuf,
        #[arg(long)]
        out: Option<PathBuf>,
    },
    /// Validate link data written by the scan runner (link-data/*.json).
    Links {
        data: PathBuf,
        #[arg(long)]
        out: Option<PathBuf>,
        /// Hosts or tokens that must never be linked to (repeatable).
        #[arg(long = "leak-host")]
        leak_hosts: Vec<String>,
        #[arg(long, default_value_t = 8)]
        concurrency: usize,
        /// Concurrent requests to one host.
        #[arg(long, default_value_t = 4)]
        per_host: usize,
        /// Minimum milliseconds between requests to one host.
        #[arg(long, default_value_t = 50)]
        host_spacing_ms: u64,
        #[arg(long, default_value_t = 15)]
        timeout_sec: u64,
        /// Stop starting new checks after this many seconds (partial result).
        #[arg(long)]
        deadline_sec: Option<u64>,
        /// Environment variable holding an Authorization header value. The
        /// secret is never accepted on the command line.
        #[arg(long)]
        auth_env: Option<String>,
        /// Hosts the Authorization header may be sent to (repeatable).
        #[arg(long = "auth-host")]
        auth_hosts: Vec<String>,
        /// Treat certificate errors as failures instead of retrying unverified.
        #[arg(long)]
        strict_tls: bool,
    },
    /// Discover the pages of a website.
    Crawl {
        url: String,
        #[arg(long)]
        out: Option<PathBuf>,
        #[arg(long, default_value_t = 200)]
        max_pages: usize,
        #[arg(long, default_value_t = 6)]
        max_depth: usize,
        #[arg(long, default_value_t = 180)]
        max_duration_sec: u64,
        #[arg(long, default_value_t = 6)]
        concurrency: usize,
        #[arg(long, default_value_t = 3)]
        per_host: usize,
        #[arg(long, default_value_t = 200)]
        host_spacing_ms: u64,
        #[arg(long, value_enum, default_value_t = crawl::Scope::Site)]
        scope: crawl::Scope,
        /// Only crawl URLs matching this regular expression.
        #[arg(long)]
        include: Option<String>,
        /// Never crawl URLs matching this regular expression.
        #[arg(long)]
        exclude: Option<String>,
        #[arg(long)]
        ignore_robots: bool,
        #[arg(long)]
        no_sitemaps: bool,
        /// Drop all query strings (by default only tracking parameters go).
        #[arg(long)]
        drop_query: bool,
        /// Allow following links into private/loopback networks from a public seed.
        #[arg(long)]
        allow_private: bool,
    },
    /// Seal a finished run: hash every file into evidence.json, chained to the
    /// previous sealed run of the same site. Signed when QL_EVIDENCE_KEY is set.
    Seal {
        run: PathBuf,
        #[arg(long)]
        out: Option<PathBuf>,
        /// Timestamp to record (RFC 3339); defaults to now.
        #[arg(long)]
        sealed_at: Option<String>,
        /// Replace an existing seal. Later runs will then show a broken link.
        #[arg(long)]
        force: bool,
    },
    /// Check a sealed run against its evidence.json. Exit code 1 when tampered
    /// or unsealed.
    Verify {
        run: PathBuf,
        #[arg(long)]
        out: Option<PathBuf>,
    },
}

/// The signing key, if configured. Never accepted on the command line.
fn evidence_key() -> Option<Vec<u8>> {
    std::env::var("QL_EVIDENCE_KEY").ok().filter(|k| !k.is_empty()).map(String::into_bytes)
}

/// Current UTC time as RFC 3339, without a date library.
fn now_rfc3339() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn event(enabled: bool, value: Value) {
    if enabled {
        let mut err = std::io::stderr().lock();
        let _ = writeln!(err, "{value}");
    }
}

fn write_output(out: Option<&Path>, mut value: Value) -> Result<()> {
    if let Value::Object(map) = &mut value {
        map.insert("schema".into(), json!(SCHEMA));
    }
    let text = serde_json::to_string_pretty(&value)?;
    match out {
        Some(path) => {
            if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
                std::fs::create_dir_all(dir)?;
            }
            // Write then rename: a reader never sees half a file.
            let tmp = path.with_extension("tmp");
            std::fs::write(&tmp, text).with_context(|| format!("cannot write {}", tmp.display()))?;
            std::fs::rename(&tmp, path).with_context(|| format!("cannot write {}", path.display()))?;
        }
        None => println!("{text}"),
    }
    Ok(())
}

fn run_diff(reference: &Path, test: &Path, options: diff::Options, heatmap: Option<&Path>) -> Result<Value> {
    let started = std::time::Instant::now();
    let a = diff::decode(reference)?;
    let b = diff::decode(test)?;
    let mut opts = options;
    opts.heatmap = heatmap.is_some();
    let outcome = diff::compare(&a, &b, &opts)?;
    drop((a, b));
    if let (Some(path), Some(pixels)) = (heatmap, &outcome.heatmap) {
        diff::encode(path, outcome.width, outcome.height, pixels)?;
    }
    let mut d = serde_json::to_value(&outcome.diff)?;
    d["analysisTime"] = json!(started.elapsed().as_millis() as u64);
    Ok(json!({ "status": outcome.status, "diff": d, "diffImage": heatmap.map(|p| p.to_string_lossy().to_string()) }))
}

static STDIN_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn cancel_on_ctrl_c(events: bool) -> CancellationToken {
    let token = CancellationToken::new();
    if STDIN_CANCEL.load(std::sync::atomic::Ordering::Relaxed) {
        let t = token.clone();
        std::thread::spawn(move || {
            let mut sink = [0u8; 64];
            // Read until EOF: the parent closing stdin is the cancel signal.
            while let Ok(n) = std::io::Read::read(&mut std::io::stdin(), &mut sink) {
                if n == 0 {
                    break;
                }
            }
            event(events, json!({ "event": "cancelling", "reason": "stdin closed" }));
            t.cancel();
        });
    }
    let t = token.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            event(events, json!({ "event": "cancelling" }));
            t.cancel();
        }
    });
    token
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    let events = cli.events;
    if let Err(e) = run(cli).await {
        // One clear line on stderr and a non-zero exit; never a success-shaped result.
        event(events, json!({ "event": "error", "message": format!("{e:#}") }));
        eprintln!("qlens: {e:#}");
        std::process::exit(2);
    }
}

async fn run(cli: Cli) -> Result<()> {
    let events = cli.events;
    STDIN_CANCEL.store(cli.stdin_cancel, std::sync::atomic::Ordering::Relaxed);
    match cli.command {
        Command::Diff { reference, test, options, heatmap, out } => {
            let opts: diff::Options = serde_json::from_str(&options).context("--options must be a JSON object")?;
            let result = tokio::task::spawn_blocking(move || run_diff(&reference, &test, opts, heatmap.as_deref())).await??;
            let failed = result["status"] == "fail";
            write_output(out.as_deref(), result)?;
            if failed {
                std::process::exit(1);
            }
        }
        Command::DiffBatch { input, out } => {
            let text = if input.as_os_str() == "-" {
                let mut s = String::new();
                std::io::Read::read_to_string(&mut std::io::stdin(), &mut s)?;
                s
            } else {
                std::fs::read_to_string(&input).with_context(|| format!("cannot read {}", input.display()))?
            };
            let pairs: Vec<Value> = serde_json::from_str(&text).context("batch input must be a JSON array")?;
            let total = pairs.len();
            let cancel = cancel_on_ctrl_c(events);
            let mut results = Vec::with_capacity(total);
            for (i, pair) in pairs.into_iter().enumerate() {
                if cancel.is_cancelled() {
                    break;
                }
                let reference = PathBuf::from(pair["reference"].as_str().unwrap_or_default());
                let test = PathBuf::from(pair["test"].as_str().unwrap_or_default());
                let heatmap = pair["heatmap"].as_str().map(PathBuf::from);
                let opts: diff::Options = serde_json::from_value(pair.get("options").cloned().unwrap_or(json!({}))).unwrap_or_default();
                let r = tokio::task::spawn_blocking(move || run_diff(&reference, &test, opts, heatmap.as_deref())).await?;
                // One bad pair is reported with its reason; the rest continue.
                let r = r.unwrap_or_else(|e| json!({ "status": "error", "error": format!("{e:#}") }));
                event(events, json!({ "event": "pair", "index": i, "total": total, "status": r["status"] }));
                results.push(r);
            }
            let cancelled = cancel.is_cancelled();
            write_output(out.as_deref(), json!({ "results": results, "partial": cancelled, "engine": { "name": "qlens", "version": env!("CARGO_PKG_VERSION") } }))?;
        }
        Command::Links { data, out, leak_hosts, concurrency, per_host, host_spacing_ms, timeout_sec, deadline_sec, auth_env, auth_hosts, strict_tls } => {
            let files = links::read_link_files(&data)?;
            if files.is_empty() {
                anyhow::bail!("no link data found in {}", data.display());
            }
            let authorization = match auth_env {
                Some(name) => Some(std::env::var(&name).with_context(|| format!("environment variable {name} is not set"))?),
                None => None,
            };
            let cancel = cancel_on_ctrl_c(events);
            let result = links::validate(
                &files,
                links::ValidateOptions {
                    leak_hosts,
                    resolver: links::ResolverConfig {
                        concurrency,
                        per_host,
                        host_spacing: Duration::from_millis(host_spacing_ms),
                        timeout: Duration::from_secs(timeout_sec),
                        authorization,
                        auth_hosts: auth_hosts.into_iter().map(|h| h.to_lowercase()).collect(),
                        strict_tls,
                        site: links::SITE_HEADERS.clone(),
                        ..Default::default()
                    },
                    deadline: deadline_sec.map(Duration::from_secs),
                },
                cancel,
                move |done, total| event(events, json!({ "event": "link", "done": done, "total": total })),
            )
            .await?;
            let s = &result["summary"];
            let problems = s["broken"].as_u64().unwrap_or(0) + s["env-leak"].as_u64().unwrap_or(0);
            write_output(out.as_deref(), result)?;
            if problems > 0 {
                std::process::exit(1);
            }
        }
        Command::Crawl {
            url, out, max_pages, max_depth, max_duration_sec, concurrency, per_host, host_spacing_ms, scope, include, exclude,
            ignore_robots, no_sitemaps, drop_query, allow_private,
        } => {
            let compile = |p: Option<String>| p.map(|s| Regex::new(&s)).transpose();
            let opts = crawl::CrawlOptions {
                max_pages: max_pages.clamp(1, 20_000),
                max_depth: max_depth.min(50),
                max_duration: Duration::from_secs(max_duration_sec.clamp(5, 3600)),
                concurrency: concurrency.clamp(1, 32),
                per_host: per_host.clamp(1, 16),
                host_spacing: Duration::from_millis(host_spacing_ms),
                scope,
                include: compile(include).context("--include is not a valid regular expression")?,
                exclude: compile(exclude).context("--exclude is not a valid regular expression")?,
                respect_robots: !ignore_robots,
                use_sitemaps: !no_sitemaps,
                keep_query: !drop_query,
                allow_private,
                ..Default::default()
            };
            let cancel = cancel_on_ctrl_c(events);
            let (seed, result) = crawl::crawl(&url, opts.clone(), cancel, move |page, done, queued| {
                event(events, json!({ "event": "page", "url": page.url, "status": page.status, "depth": page.depth, "done": done, "known": queued, "error": page.error }));
            })
            .await?;
            write_output(out.as_deref(), result.to_json(&seed, &opts))?;
        }
        Command::Seal { run, out, sealed_at, force } => {
            let key = evidence_key();
            let manifest = evidence::seal(&run, key.as_deref(), sealed_at.unwrap_or_else(now_rfc3339), force)?;
            event(events, json!({ "event": "sealed", "files": manifest.file_count, "chain": manifest.chain }));
            write_output(out.as_deref(), json!({
                "status": "sealed", "run": manifest.run, "sealedAt": manifest.sealed_at, "fileCount": manifest.file_count,
                "totalBytes": manifest.total_bytes, "root": manifest.root, "chain": manifest.chain,
                "previous": manifest.previous, "signed": manifest.signature.is_some(),
            }))?;
        }
        Command::Verify { run, out } => {
            let key = evidence_key();
            let verdict = evidence::verify(&run, key.as_deref())?;
            let ok = verdict.status == "intact";
            write_output(out.as_deref(), serde_json::to_value(&verdict)?)?;
            if !ok {
                std::process::exit(1);
            }
        }
    }
    Ok(())
}
