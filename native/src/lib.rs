//! QualityLens native engine.
//!
//! * [`diff`]  — visual comparison with exact parity to the JavaScript engine,
//!   plus anti-aliasing detection and changed-region extraction.
//! * [`links`] — link classification (ported rules) and bounded resolution.
//! * [`crawl`] — bounded, scope-safe page discovery.
//! * [`evidence`] — tamper-evident, chained seals of finished runs.

pub mod crawl;
pub mod diff;
pub mod evidence;
pub mod links;
