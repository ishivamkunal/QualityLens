//! Tamper-evident run evidence.
//!
//! `seal` hashes every file a run left behind (SHA-256), derives a root hash
//! from the sorted list, and chains it to the seal of the previous run of the
//! same site: `chain = SHA-256(previous chain || root)`. `verify` recomputes
//! everything and names each changed, missing or added file.
//!
//! What this proves, honestly:
//! * Without a key, an edit is detected unless the editor re-seals this run
//!   *and* every later run. Accidental edits and naive tampering show up.
//! * With `QL_EVIDENCE_KEY` set, the chain is also signed (HMAC-SHA-256).
//!   Someone without the key cannot produce a valid re-seal.
//!
//! The manifest itself is `evidence.json` in the run folder. Paths use `/` so
//! a seal made on Windows verifies on Linux and back.

use anyhow::{Context, Result, bail};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

pub const MANIFEST: &str = "evidence.json";
/// Chain value of the first sealed run of a site.
pub const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";
/// Scratch folders a run may leave that are not evidence.
const SKIP_DIRS: &[&str] = &[".linkscan_tmp"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FileEntry {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Link {
    pub run: String,
    pub chain: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub algorithm: String,
    pub run: String,
    pub sealed_at: String,
    pub file_count: usize,
    pub total_bytes: u64,
    pub root: String,
    pub previous: Option<Link>,
    pub chain: String,
    /// HMAC-SHA-256 of `chain`, present when a key was supplied.
    pub signature: Option<String>,
    pub files: Vec<FileEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    /// "intact", "tampered" or "unsealed".
    pub status: &'static str,
    pub run: String,
    pub sealed_at: Option<String>,
    pub file_count: usize,
    pub changed: Vec<String>,
    pub missing: Vec<String>,
    pub added: Vec<String>,
    pub root_matches: bool,
    pub chain_matches: bool,
    /// None when the run has no predecessor or it cannot be found.
    pub previous_matches: Option<bool>,
    /// None when no key was supplied or the seal carries no signature.
    pub signature_valid: Option<bool>,
    pub signed: bool,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn hash_file(path: &Path) -> Result<(u64, String)> {
    let mut file = File::open(path).with_context(|| format!("cannot read {}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    let mut size = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        hasher.update(&buf[..n]);
    }
    Ok((size, hex(&hasher.finalize())))
}

fn walk(dir: &Path, base: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
    for entry in std::fs::read_dir(dir).with_context(|| format!("cannot list {}", dir.display()))? {
        let entry = entry?;
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            continue; // never follow links out of the run folder
        }
        if kind.is_dir() {
            let name = entry.file_name();
            if SKIP_DIRS.iter().any(|s| name == *s) {
                continue;
            }
            walk(&path, base, out)?;
        } else if kind.is_file() {
            if path.parent() == Some(base) && entry.file_name() == MANIFEST {
                continue;
            }
            out.push(path);
        }
    }
    Ok(())
}

fn rel(path: &Path, base: &Path) -> String {
    path.strip_prefix(base).unwrap_or(path).components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/")
}

/// Hash every evidence file under `dir`, sorted by path.
pub fn inventory(dir: &Path) -> Result<Vec<FileEntry>> {
    let mut paths = Vec::new();
    walk(dir, dir, &mut paths)?;
    let mut files = paths
        .iter()
        .map(|p| hash_file(p).map(|(size, sha256)| FileEntry { path: rel(p, dir), size, sha256 }))
        .collect::<Result<Vec<_>>>()?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

/// Root hash: SHA-256 over `sha256  path\n` lines (the sha256sum format), sorted by path.
pub fn root_of(files: &[FileEntry]) -> String {
    let mut h = Sha256::new();
    for f in files {
        h.update(format!("{}  {}\n", f.sha256, f.path).as_bytes());
    }
    hex(&h.finalize())
}

pub fn chain_of(previous_chain: &str, root: &str) -> String {
    let mut h = Sha256::new();
    h.update(previous_chain.as_bytes());
    h.update(root.as_bytes());
    hex(&h.finalize())
}

fn sign(key: &[u8], chain: &str) -> String {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(chain.as_bytes());
    hex(&mac.finalize().into_bytes())
}

fn signature_matches(key: &[u8], chain: &str, signature: &str) -> bool {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(chain.as_bytes());
    let Some(bytes) = (0..signature.len()).step_by(2).map(|i| signature.get(i..i + 2).and_then(|s| u8::from_str_radix(s, 16).ok())).collect::<Option<Vec<u8>>>() else {
        return false;
    };
    mac.verify_slice(&bytes).is_ok() // constant time
}

pub fn read_manifest(dir: &Path) -> Result<Option<Manifest>> {
    let path = dir.join(MANIFEST);
    if !path.exists() {
        return Ok(None);
    }
    let text = std::fs::read_to_string(&path)?;
    Ok(Some(serde_json::from_str(&text).with_context(|| format!("{} is not a valid seal", path.display()))?))
}

fn run_name(dir: &Path) -> String {
    dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The newest sealed sibling run older than `dir` (run ids sort by time).
pub fn previous_sealed(dir: &Path) -> Result<Option<(PathBuf, Manifest)>> {
    let Some(parent) = dir.parent() else { return Ok(None) };
    let me = run_name(dir);
    let mut siblings: Vec<PathBuf> = std::fs::read_dir(parent)?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .map(|e| e.path())
        .filter(|p| run_name(p) < me)
        .collect();
    siblings.sort();
    for candidate in siblings.into_iter().rev() {
        if let Ok(Some(m)) = read_manifest(&candidate) {
            return Ok(Some((candidate, m)));
        }
    }
    Ok(None)
}

/// Seal a run folder and write `evidence.json`. Re-sealing a sealed run is
/// refused: that is exactly the operation tamper evidence must make visible.
pub fn seal(dir: &Path, key: Option<&[u8]>, sealed_at: String, force: bool) -> Result<Manifest> {
    if !dir.is_dir() {
        bail!("{} is not a run folder", dir.display());
    }
    // "." or a relative path has no run name or siblings until resolved.
    let resolved = dir.canonicalize()?;
    let dir = resolved.as_path();
    if !force && dir.join(MANIFEST).exists() {
        bail!("{} is already sealed; verify it instead", dir.display());
    }
    let files = inventory(dir)?;
    let root = root_of(&files);
    let previous = previous_sealed(dir)?.map(|(p, m)| Link { run: run_name(&p), chain: m.chain });
    let chain = chain_of(previous.as_ref().map(|l| l.chain.as_str()).unwrap_or(GENESIS), &root);
    let manifest = Manifest {
        algorithm: "sha256".into(),
        run: run_name(dir),
        sealed_at,
        file_count: files.len(),
        total_bytes: files.iter().map(|f| f.size).sum(),
        signature: key.map(|k| sign(k, &chain)),
        root,
        previous,
        chain,
        files,
    };
    let tmp = dir.join(format!("{MANIFEST}.tmp"));
    std::fs::write(&tmp, serde_json::to_string_pretty(&manifest)?)?;
    std::fs::rename(&tmp, dir.join(MANIFEST))?;
    Ok(manifest)
}

pub fn verify(dir: &Path, key: Option<&[u8]>) -> Result<Verdict> {
    let resolved = dir.canonicalize().with_context(|| format!("{} is not a run folder", dir.display()))?;
    let dir = resolved.as_path();
    let run = run_name(dir);
    let Some(m) = read_manifest(dir)? else {
        return Ok(Verdict {
            status: "unsealed", run, sealed_at: None, file_count: 0, changed: vec![], missing: vec![], added: vec![],
            root_matches: false, chain_matches: false, previous_matches: None, signature_valid: None, signed: false,
        });
    };
    let now = inventory(dir)?;
    let sealed: std::collections::BTreeMap<&str, &FileEntry> = m.files.iter().map(|f| (f.path.as_str(), f)).collect();
    let current: std::collections::BTreeMap<&str, &FileEntry> = now.iter().map(|f| (f.path.as_str(), f)).collect();
    let changed: Vec<String> = sealed.iter().filter(|(p, f)| current.get(*p).is_some_and(|c| c.sha256 != f.sha256)).map(|(p, _)| p.to_string()).collect();
    let missing: Vec<String> = sealed.keys().filter(|p| !current.contains_key(*p)).map(|p| p.to_string()).collect();
    let added: Vec<String> = current.keys().filter(|p| !sealed.contains_key(*p)).map(|p| p.to_string()).collect();

    // The manifest's own numbers must agree with its file list and with each other.
    let root_matches = root_of(&m.files) == m.root;
    let prev_chain = m.previous.as_ref().map(|l| l.chain.as_str()).unwrap_or(GENESIS);
    let chain_matches = chain_of(prev_chain, &m.root) == m.chain;
    let previous_matches = match &m.previous {
        None => None,
        Some(link) => dir.parent().map(|p| p.join(&link.run)).and_then(|p| read_manifest(&p).ok().flatten()).map(|pm| pm.chain == link.chain),
    };
    let signature_valid = match (key, &m.signature) {
        (Some(k), Some(sig)) => Some(signature_matches(k, &m.chain, sig)),
        (Some(_), None) => Some(false), // a key is configured but the seal is unsigned
        _ => None,
    };
    let intact = changed.is_empty() && missing.is_empty() && added.is_empty() && root_matches && chain_matches && previous_matches != Some(false) && signature_valid != Some(false);
    Ok(Verdict {
        status: if intact { "intact" } else { "tampered" },
        run,
        sealed_at: Some(m.sealed_at.clone()),
        file_count: m.file_count,
        changed,
        missing,
        added,
        root_matches,
        chain_matches,
        previous_matches,
        signature_valid,
        signed: m.signature.is_some(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(parent: &Path, name: &str, files: &[(&str, &str)]) -> PathBuf {
        let dir = parent.join(name);
        for (p, body) in files {
            let path = dir.join(p);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, body).unwrap();
        }
        dir
    }

    #[test]
    fn seal_then_verify_is_intact_and_chains() {
        let tmp = tempfile::tempdir().unwrap();
        let a = run(tmp.path(), "20260101-000000", &[("run-summary.json", "{}"), ("img/a.png", "x")]);
        let b = run(tmp.path(), "20260102-000000", &[("run-summary.json", "{\"b\":1}")]);
        let ma = seal(&a, None, "t".into(), false).unwrap();
        let mb = seal(&b, None, "t".into(), false).unwrap();
        assert_eq!(ma.previous, None);
        assert_eq!(mb.previous, Some(Link { run: "20260101-000000".into(), chain: ma.chain.clone() }));
        assert_eq!(ma.files[0].path, "img/a.png");
        assert_eq!(verify(&a, None).unwrap().status, "intact");
        assert_eq!(verify(&b, None).unwrap().previous_matches, Some(true));
    }

    #[test]
    fn edits_missing_and_added_files_are_named() {
        let tmp = tempfile::tempdir().unwrap();
        let a = run(tmp.path(), "r1", &[("a.json", "1"), ("b.json", "2"), ("c.json", "3")]);
        seal(&a, None, "t".into(), false).unwrap();
        std::fs::write(a.join("a.json"), "changed").unwrap();
        std::fs::remove_file(a.join("b.json")).unwrap();
        std::fs::write(a.join("d.json"), "new").unwrap();
        let v = verify(&a, None).unwrap();
        assert_eq!(v.status, "tampered");
        assert_eq!(v.changed, vec!["a.json"]);
        assert_eq!(v.missing, vec!["b.json"]);
        assert_eq!(v.added, vec!["d.json"]);
    }

    #[test]
    fn resealing_an_earlier_run_breaks_the_next_link() {
        let tmp = tempfile::tempdir().unwrap();
        let a = run(tmp.path(), "r1", &[("a.json", "1")]);
        let b = run(tmp.path(), "r2", &[("b.json", "2")]);
        seal(&a, None, "t".into(), false).unwrap();
        seal(&b, None, "t".into(), false).unwrap();
        assert!(seal(&a, None, "t".into(), false).is_err(), "re-sealing is refused without force");
        std::fs::write(a.join("a.json"), "forged").unwrap();
        seal(&a, None, "t".into(), true).unwrap();
        assert_eq!(verify(&a, None).unwrap().status, "intact");
        let vb = verify(&b, None).unwrap();
        assert_eq!(vb.previous_matches, Some(false));
        assert_eq!(vb.status, "tampered");
    }

    #[test]
    fn signature_needs_the_key() {
        let tmp = tempfile::tempdir().unwrap();
        let a = run(tmp.path(), "r1", &[("a.json", "1")]);
        seal(&a, Some(b"secret"), "t".into(), false).unwrap();
        assert_eq!(verify(&a, Some(b"secret")).unwrap().signature_valid, Some(true));
        let wrong = verify(&a, Some(b"other")).unwrap();
        assert_eq!(wrong.signature_valid, Some(false));
        assert_eq!(wrong.status, "tampered");
        assert_eq!(verify(&a, None).unwrap().status, "intact", "without a key the signature is not judged");
    }

    #[test]
    fn root_is_sha256sum_format() {
        let files = vec![FileEntry { path: "a".into(), size: 1, sha256: "ab".into() }];
        let mut h = Sha256::new();
        h.update(b"ab  a\n");
        assert_eq!(root_of(&files), hex(&h.finalize()));
    }
}
