//! Visual comparison.
//!
//! `compare` reproduces the JavaScript comparator in
//! `forks/backstopjs/core/qualitylens/compare.js` (`comparePixels`): the same
//! alpha compositing over white, the same 8×8 luminance windows for SSIM, the
//! same pixel and perceptual tolerances, the same pass rules and the same
//! heatmap colours. Tile scores are computed in parallel and summed in the
//! original row-major order, so results match the JavaScript engine to the
//! last bit on the same input (verified by `tests/parity.rs`).
//!
//! Two additions are reported separately and never change the parity metrics
//! unless explicitly enabled:
//!   * anti-aliasing detection — changed pixels that sit on an anti-aliased
//!     edge in either image (the approach popularised by pixelmatch);
//!     `ignore_antialiasing` lets the pass rule discount them;
//!   * changed regions — changed 8×8 tiles grouped into connected regions so a
//!     reviewer can jump from change to change instead of scanning the page.

use anyhow::{bail, Context, Result};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufReader, BufWriter};
use std::path::Path;

/// Same budget as the JavaScript engine.
pub const MAX_PIXELS: u64 = 32_000_000;
const TILE: usize = 8;

/// Decoded RGBA8 image.
pub struct Image {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

pub fn decode(path: &Path) -> Result<Image> {
    let file = File::open(path).with_context(|| format!("cannot open {}", path.display()))?;
    let mut decoder = png::Decoder::new(BufReader::new(file));
    // Expand palette/low-bit images and strip 16-bit to 8-bit, like pngjs.
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|e| anyhow::anyhow!("Native comparison requires PNG images ({}): {e}", path.display()))?;
    let info = reader.info();
    if info.width as u64 * info.height as u64 > MAX_PIXELS {
        bail!("Screenshot exceeds the 32 megapixel comparison budget");
    }
    let mut buf = vec![0; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut buf)?;
    let (w, h) = (frame.width as usize, frame.height as usize);
    let data = match frame.color_type {
        png::ColorType::Rgba => buf[..w * h * 4].to_vec(),
        png::ColorType::Rgb => buf[..w * h * 3].chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        png::ColorType::GrayscaleAlpha => buf[..w * h * 2].chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(),
        png::ColorType::Grayscale => buf[..w * h].iter().flat_map(|&g| [g, g, g, 255]).collect(),
        other => bail!("unsupported PNG colour type {other:?}"),
    };
    Ok(Image { width: w, height: h, data })
}

pub fn encode(path: &Path, width: usize, height: usize, rgba: &[u8]) -> Result<()> {
    let file = File::create(path).with_context(|| format!("cannot write {}", path.display()))?;
    let mut encoder = png::Encoder::new(BufWriter::new(file), width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    encoder.write_header()?.write_image_data(rgba)?;
    Ok(())
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Options {
    pub mode: String,
    pub pixel_tolerance: f64,
    pub perceptual_tolerance: f64,
    pub max_mismatch: f64,
    #[serde(rename = "minSSIM")]
    pub min_ssim: f64,
    #[serde(rename = "minTileSSIM")]
    pub min_tile_ssim: f64,
    pub ignore_regions: Vec<Rect>,
    /// Extension: discount anti-aliased pixels when deciding pass/fail.
    pub ignore_antialiasing: bool,
    /// Extension: skip the heatmap when only numbers are needed.
    pub heatmap: bool,
    /// Extension: fail when more than this many pixels changed, whatever the
    /// page size (a percentage alone misses small changes on long pages).
    pub max_changed_pixels: Option<u64>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            mode: "pixel".into(),
            pixel_tolerance: 8.0,
            perceptual_tolerance: 0.08,
            max_mismatch: 0.1,
            min_ssim: 0.995,
            min_tile_ssim: -1.0,
            ignore_regions: vec![],
            ignore_antialiasing: false,
            heatmap: true,
            max_changed_pixels: None,
        }
    }
}

impl Options {
    pub fn validate(&self) -> Result<()> {
        let check = |v: f64, min: f64, max: f64| -> Result<()> {
            if !v.is_finite() || v < min || v > max {
                bail!("Comparison option must be between {min} and {max}");
            }
            Ok(())
        };
        check(self.pixel_tolerance, 0.0, 255.0)?;
        check(self.perceptual_tolerance, 0.0, 1.0)?;
        check(self.max_mismatch, 0.0, 100.0)?;
        check(self.min_ssim, -1.0, 1.0)?;
        check(self.min_tile_ssim, -1.0, 1.0)?;
        if !["pixel", "ssim", "perceptual", "hybrid"].contains(&self.mode.as_str()) {
            bail!("Unknown comparison mode");
        }
        if self.ignore_regions.len() > 100 {
            bail!("Expected at most 100 ignore rectangles");
        }
        for r in &self.ignore_regions {
            for v in [r.x, r.y, r.width, r.height] {
                check(v, 0.0, 100000.0)?;
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
pub struct Bounds {
    pub left: usize,
    pub top: usize,
    pub right: usize,
    pub bottom: usize,
}

/// A group of neighbouring changed tiles.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
    pub changed_pixels: u64,
    pub antialiased_pixels: u64,
    /// Lowest SSIM of a tile inside the region (-1..1).
    pub worst_ssim: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diff {
    pub is_same_dimensions: bool,
    pub dimension_difference: Dimension,
    pub mis_match_percentage: f64,
    pub raw_mis_match_percentage: f64,
    pub ssim: f64,
    #[serde(rename = "worstTileSSIM")]
    pub worst_tile_ssim: f64,
    pub perceptual_mismatch_percentage: f64,
    pub changed_pixels: u64,
    pub compared_pixels: u64,
    pub ignored_pixels: u64,
    pub bounds: Option<Bounds>,
    pub algorithm: String,
    pub local_structure_passed: bool,
    pub thresholds: Thresholds,
    // ── Extensions (not part of the JavaScript result) ────────────────────
    pub antialiased_pixels: u64,
    pub regions: Vec<Region>,
    pub engine: &'static str,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Dimension {
    pub width: i64,
    pub height: i64,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thresholds {
    pub pixel_tolerance: f64,
    pub perceptual_tolerance: f64,
    pub max_mismatch: f64,
    #[serde(rename = "minSSIM")]
    pub min_ssim: f64,
    #[serde(rename = "minTileSSIM")]
    pub min_tile_ssim: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_changed_pixels: Option<u64>,
}

pub struct Outcome {
    pub status: &'static str,
    pub diff: Diff,
    pub width: usize,
    pub height: usize,
    pub heatmap: Option<Vec<u8>>,
}

/// White compositing makes fully transparent RGB noise irrelevant.
#[inline]
fn rgb(data: &[u8], offset: usize) -> [f64; 3] {
    let a = data[offset + 3] as f64 / 255.0;
    [
        data[offset] as f64 * a + 255.0 * (1.0 - a),
        data[offset + 1] as f64 * a + 255.0 * (1.0 - a),
        data[offset + 2] as f64 * a + 255.0 * (1.0 - a),
    ]
}

#[inline]
fn pixel_at(img: &Image, x: usize, y: usize) -> [f64; 3] {
    if x < img.width && y < img.height {
        rgb(&img.data, (y * img.width + x) * 4)
    } else {
        [255.0, 255.0, 255.0]
    }
}

#[inline]
fn lum(v: [f64; 3]) -> f64 {
    0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]
}

/// JavaScript's Math.round for the non-negative values used here.
#[inline]
fn js_round(v: f64) -> u8 {
    (v + 0.5).floor().clamp(0.0, 255.0) as u8
}

/// Per-tile accumulator; produced in parallel, folded in row-major order.
#[derive(Default, Clone)]
struct TileStat {
    n: u64,
    ssim: Option<f64>,
    compared: u64,
    ignored: u64,
    changed: u64,
    perceptual: u64,
    antialiased: u64,
    bounds: Option<Bounds>,
}

/// Anti-aliasing test for one pixel of one image (pixelmatch's approach):
/// an anti-aliased pixel has at most two identical neighbours, and both its
/// darkest and brightest neighbours sit on flat areas in either image.
fn antialiased(img: &Image, other: &Image, x: usize, y: usize) -> bool {
    if x >= img.width || y >= img.height {
        return false;
    }
    let (x0, y0) = (x.saturating_sub(1), y.saturating_sub(1));
    let (x1, y1) = ((x + 1).min(img.width - 1), (y + 1).min(img.height - 1));
    let centre = lum(rgb(&img.data, (y * img.width + x) * 4));
    let mut zeroes = if x == x0 || x == x1 || y == y0 || y == y1 { 1 } else { 0 };
    let (mut min, mut max) = (0.0f64, 0.0f64);
    let (mut min_p, mut max_p) = ((0, 0), (0, 0));
    for ny in y0..=y1 {
        for nx in x0..=x1 {
            if nx == x && ny == y {
                continue;
            }
            let delta = lum(rgb(&img.data, (ny * img.width + nx) * 4)) - centre;
            if delta == 0.0 {
                zeroes += 1;
                if zeroes > 2 {
                    return false;
                }
            } else if delta < min {
                min = delta;
                min_p = (nx, ny);
            } else if delta > max {
                max = delta;
                max_p = (nx, ny);
            }
        }
    }
    if min == 0.0 || max == 0.0 {
        return false;
    }
    (flat(img, min_p.0, min_p.1) && flat(other, min_p.0, min_p.1))
        || (flat(img, max_p.0, max_p.1) && flat(other, max_p.0, max_p.1))
        || (flat(img, min_p.0, min_p.1) && flat(img, max_p.0, max_p.1))
}

/// Three or more identical neighbours: a flat area.
fn flat(img: &Image, x: usize, y: usize) -> bool {
    if x >= img.width || y >= img.height {
        return false;
    }
    let (x0, y0) = (x.saturating_sub(1), y.saturating_sub(1));
    let (x1, y1) = ((x + 1).min(img.width - 1), (y + 1).min(img.height - 1));
    let o = (y * img.width + x) * 4;
    let centre = &img.data[o..o + 4];
    let mut same = if x == x0 || x == x1 || y == y0 || y == y1 { 1 } else { 0 };
    for ny in y0..=y1 {
        for nx in x0..=x1 {
            if nx == x && ny == y {
                continue;
            }
            let p = (ny * img.width + nx) * 4;
            if &img.data[p..p + 4] == centre {
                same += 1;
                if same > 2 {
                    return true;
                }
            }
        }
    }
    false
}

pub fn compare(a: &Image, b: &Image, opts: &Options) -> Result<Outcome> {
    opts.validate()?;
    let width = a.width.max(b.width);
    let height = a.height.max(b.height);
    if width as u64 * height as u64 > MAX_PIXELS {
        bail!("Combined image exceeds comparison budget");
    }

    // Ignore mask, built exactly like the JavaScript fill.
    let mut mask = vec![0u8; width * height];
    for r in &opts.ignore_regions {
        let y_start = r.y.floor() as usize;
        let y_end = (height as f64).min((r.y + r.height).ceil()) as usize;
        let x_start = (width as f64).min(r.x.floor()) as usize;
        let x_end = (width as f64).min((r.x + r.width).ceil()) as usize;
        for y in y_start..y_end {
            if x_start < x_end {
                mask[y * width + x_start..y * width + x_end].fill(1);
            }
        }
    }

    let tiles_x = width.div_ceil(TILE);
    let tiles_y = height.div_ceil(TILE);
    let want_heatmap = opts.heatmap;
    let pixel_tolerance = opts.pixel_tolerance;
    let perceptual_tolerance = opts.perceptual_tolerance;

    // One band of tiles per task: rows of the heatmap are written by exactly
    // one task, so no synchronisation is needed.
    let band_bytes = width * TILE * 4;
    let mut heatmap = if want_heatmap { vec![0u8; width * height * 4] } else { Vec::new() };
    let mut bands: Vec<&mut [u8]> = if want_heatmap { heatmap.chunks_mut(band_bytes).collect() } else { Vec::new() };

    let process_band = |ty: usize, band: Option<&mut [u8]>| -> Vec<TileStat> {
        let mut band = band;
        let mut out = Vec::with_capacity(tiles_x);
        for tx in 0..tiles_x {
            let (bx, by) = (tx * TILE, ty * TILE);
            let mut st = TileStat::default();
            let (mut sx, mut sy, mut sxx, mut syy, mut sxy) = (0.0, 0.0, 0.0, 0.0, 0.0);
            for y in by..(by + TILE).min(height) {
                for x in bx..(bx + TILE).min(width) {
                    let index = y * width + x;
                    let hm = ((y - by) * width + x) * 4;
                    if mask[index] == 1 {
                        st.ignored += 1;
                        if let Some(b) = band.as_deref_mut() {
                            b[hm..hm + 4].copy_from_slice(&[100, 116, 139, 120]);
                        }
                        continue;
                    }
                    let missing = x >= a.width || y >= a.height || x >= b.width || y >= b.height;
                    let p = pixel_at(a, x, y);
                    let q = pixel_at(b, x, y);
                    let (dr, dg, db) = (p[0] - q[0], p[1] - q[1], p[2] - q[2]);
                    let l = lum(p);
                    let m = lum(q);
                    st.n += 1;
                    sx += l;
                    sy += m;
                    sxx += l * l;
                    syy += m * m;
                    sxy += l * m;
                    let delta = ((0.2126 * dr * dr + 0.7152 * dg * dg + 0.0722 * db * db) / (255.0 * 255.0)).sqrt();
                    let different = missing || dr.abs().max(dg.abs()).max(db.abs()) > pixel_tolerance;
                    st.compared += 1;
                    if missing || delta > perceptual_tolerance {
                        st.perceptual += 1;
                    }
                    if different {
                        st.changed += 1;
                        if !missing && (antialiased(a, b, x, y) || antialiased(b, a, x, y)) {
                            st.antialiased += 1;
                        }
                        let bd = st.bounds.get_or_insert(Bounds { left: x, top: y, right: x + 1, bottom: y + 1 });
                        bd.left = bd.left.min(x);
                        bd.top = bd.top.min(y);
                        bd.right = bd.right.max(x + 1);
                        bd.bottom = bd.bottom.max(y + 1);
                    }
                    if let Some(b) = band.as_deref_mut() {
                        let strength = if different { (0.15 + delta * 0.75).min(0.9) } else { 0.0 };
                        let context = js_round(90.0 + m * 0.647) as f64;
                        b[hm] = js_round(context * (1.0 - strength) + 225.0 * strength);
                        b[hm + 1] = js_round(context * (1.0 - strength) + 45.0 * strength);
                        b[hm + 2] = js_round(context * (1.0 - strength) + 65.0 * strength);
                        b[hm + 3] = 255;
                    }
                }
            }
            if st.n > 0 {
                let n = st.n as f64;
                let (mx, my) = (sx / n, sy / n);
                let vx = (sxx / n - mx * mx).max(0.0);
                let vy = (syy / n - my * my).max(0.0);
                let cov = sxy / n - mx * my;
                st.ssim = Some(((2.0 * mx * my + 6.5025) * (2.0 * cov + 58.5225)) / ((mx * mx + my * my + 6.5025) * (vx + vy + 58.5225)));
            }
            out.push(st);
        }
        out
    };

    let rows: Vec<Vec<TileStat>> = if want_heatmap {
        bands.par_iter_mut().enumerate().map(|(ty, band)| process_band(ty, Some(&mut **band))).collect()
    } else {
        (0..tiles_y).into_par_iter().map(|ty| process_band(ty, None)).collect()
    };

    // Fold in the JavaScript engine's order so floating-point sums match.
    let (mut compared, mut ignored, mut changed, mut perceptual, mut aa) = (0u64, 0u64, 0u64, 0u64, 0u64);
    let (mut sum_ssim, mut tiles, mut worst) = (0.0f64, 0u64, 1.0f64);
    let mut bounds: Option<Bounds> = None;
    for row in &rows {
        for st in row {
            compared += st.compared;
            ignored += st.ignored;
            changed += st.changed;
            perceptual += st.perceptual;
            aa += st.antialiased;
            if let Some(s) = st.ssim {
                sum_ssim += s;
                tiles += 1;
                worst = worst.min(s);
            }
            if let Some(b) = st.bounds {
                let acc = bounds.get_or_insert(b);
                acc.left = acc.left.min(b.left);
                acc.top = acc.top.min(b.top);
                acc.right = acc.right.max(b.right);
                acc.bottom = acc.bottom.max(b.bottom);
            }
        }
    }
    if compared == 0 {
        bail!("Ignore regions cover the entire comparison; no evidence remains");
    }

    let pixel_percent = 100.0 * changed as f64 / compared as f64;
    let perceptual_percent = 100.0 * perceptual as f64 / compared as f64;
    let ssim = if tiles > 0 { sum_ssim / tiles as f64 } else { 1.0 };
    let same_dimensions = a.width == b.width && a.height == b.height;
    // Extension: optionally judge pixel/perceptual modes without anti-aliasing noise.
    let discount = if opts.ignore_antialiasing { aa } else { 0 };
    let pixel_for_pass = 100.0 * (changed - discount) as f64 / compared as f64;
    let perceptual_for_pass = 100.0 * perceptual.saturating_sub(discount) as f64 / compared as f64;
    let passes = match opts.mode.as_str() {
        "pixel" => pixel_for_pass <= opts.max_mismatch,
        "perceptual" => perceptual_for_pass <= opts.max_mismatch,
        "ssim" => ssim >= opts.min_ssim,
        _ => perceptual_for_pass <= opts.max_mismatch && ssim >= opts.min_ssim,
    };
    let floor_ok = opts.max_changed_pixels.map_or(true, |m| changed.saturating_sub(discount) <= m);
    let status = if same_dimensions && passes && floor_ok && worst >= opts.min_tile_ssim { "pass" } else { "fail" };

    Ok(Outcome {
        status,
        width,
        height,
        heatmap: if want_heatmap { Some(heatmap) } else { None },
        diff: Diff {
            is_same_dimensions: same_dimensions,
            dimension_difference: Dimension { width: b.width as i64 - a.width as i64, height: b.height as i64 - a.height as i64 },
            mis_match_percentage: pixel_percent,
            raw_mis_match_percentage: pixel_percent,
            ssim,
            worst_tile_ssim: worst,
            perceptual_mismatch_percentage: perceptual_percent,
            changed_pixels: changed,
            compared_pixels: compared,
            ignored_pixels: ignored,
            bounds: if changed > 0 { bounds } else { None },
            algorithm: opts.mode.clone(),
            local_structure_passed: worst >= opts.min_tile_ssim,
            thresholds: Thresholds {
                pixel_tolerance: opts.pixel_tolerance,
                perceptual_tolerance: opts.perceptual_tolerance,
                max_mismatch: opts.max_mismatch,
                min_ssim: opts.min_ssim,
                min_tile_ssim: opts.min_tile_ssim,
                max_changed_pixels: opts.max_changed_pixels,
            },
            antialiased_pixels: aa,
            regions: regions(&rows, tiles_x, width, height),
            engine: "qlens",
        },
    })
}

/// Group changed tiles (8-connected) into regions, largest first.
fn regions(rows: &[Vec<TileStat>], tiles_x: usize, width: usize, height: usize) -> Vec<Region> {
    let tiles_y = rows.len();
    let changed = |tx: usize, ty: usize| rows[ty][tx].changed > 0;
    let mut seen = vec![false; tiles_x * tiles_y];
    let mut out = Vec::new();
    for ty in 0..tiles_y {
        for tx in 0..tiles_x {
            if seen[ty * tiles_x + tx] || !changed(tx, ty) {
                continue;
            }
            let (mut x0, mut y0, mut x1, mut y1) = (tx, ty, tx, ty);
            let (mut px, mut paa, mut worst) = (0u64, 0u64, 1.0f64);
            let mut stack = vec![(tx, ty)];
            seen[ty * tiles_x + tx] = true;
            while let Some((cx, cy)) = stack.pop() {
                let st = &rows[cy][cx];
                px += st.changed;
                paa += st.antialiased;
                if let Some(s) = st.ssim {
                    worst = worst.min(s);
                }
                x0 = x0.min(cx);
                y0 = y0.min(cy);
                x1 = x1.max(cx);
                y1 = y1.max(cy);
                for dy in -1i64..=1 {
                    for dx in -1i64..=1 {
                        let (nx, ny) = (cx as i64 + dx, cy as i64 + dy);
                        if nx < 0 || ny < 0 || nx >= tiles_x as i64 || ny >= tiles_y as i64 {
                            continue;
                        }
                        let (nx, ny) = (nx as usize, ny as usize);
                        if !seen[ny * tiles_x + nx] && changed(nx, ny) {
                            seen[ny * tiles_x + nx] = true;
                            stack.push((nx, ny));
                        }
                    }
                }
            }
            out.push(Region {
                x: x0 * TILE,
                y: y0 * TILE,
                width: ((x1 + 1) * TILE).min(width) - x0 * TILE,
                height: ((y1 + 1) * TILE).min(height) - y0 * TILE,
                changed_pixels: px,
                antialiased_pixels: paa,
                worst_ssim: worst,
            });
        }
    }
    out.sort_by(|a, b| b.changed_pixels.cmp(&a.changed_pixels));
    out.truncate(50);
    out
}

#[cfg(test)]
mod tests {
    #[test]
    fn absolute_pixel_floor_catches_small_changes_on_long_pages() {
        let w = 200usize;
        let h = 2000usize;
        let a = Image { width: w, height: h, data: vec![255u8; w * h * 4] };
        let mut b = Image { width: w, height: h, data: a.data.clone() };
        for x in 10..30 { for y in 10..12 { let i = (y * w + x) * 4; b.data[i] = 0; b.data[i + 1] = 0; b.data[i + 2] = 0; } }
        let mut o = Options { heatmap: false, max_mismatch: 0.01, ..Default::default() };
        assert_eq!(compare(&a, &b, &o).unwrap().status, "pass", "40 px is 0.01 % of 400k px");
        o.max_changed_pixels = Some(7);
        assert_eq!(compare(&a, &b, &o).unwrap().status, "fail");
    }

    use super::*;

    fn solid(w: usize, h: usize, rgba: [u8; 4]) -> Image {
        Image { width: w, height: h, data: rgba.iter().copied().cycle().take(w * h * 4).collect() }
    }

    #[test]
    fn identical_images_pass_with_perfect_scores() {
        let a = solid(40, 30, [10, 20, 30, 255]);
        let out = compare(&a, &solid(40, 30, [10, 20, 30, 255]), &Options::default()).unwrap();
        assert_eq!(out.status, "pass");
        assert_eq!(out.diff.changed_pixels, 0);
        assert!(out.diff.ssim > 0.99999, "solid tiles score ~1 (same rounding as the JavaScript engine)");
        assert!(out.diff.bounds.is_none());
        assert!(out.diff.regions.is_empty());
    }

    #[test]
    fn a_controlled_change_is_counted_bounded_and_grouped() {
        let a = solid(64, 64, [255, 255, 255, 255]);
        let mut b = solid(64, 64, [255, 255, 255, 255]);
        for y in 10..20 {
            for x in 30..40 {
                let o = (y * 64 + x) * 4;
                b.data[o..o + 4].copy_from_slice(&[0, 0, 0, 255]);
            }
        }
        let out = compare(&a, &b, &Options::default()).unwrap();
        assert_eq!(out.status, "fail");
        assert_eq!(out.diff.changed_pixels, 100);
        assert_eq!(out.diff.bounds, Some(Bounds { left: 30, top: 10, right: 40, bottom: 20 }));
        assert_eq!(out.diff.regions.len(), 1);
        assert_eq!(out.diff.regions[0].changed_pixels, 100);
    }

    #[test]
    fn different_dimensions_always_fail_and_pad_white() {
        let out = compare(&solid(10, 10, [255; 4]), &solid(10, 12, [255; 4]), &Options::default()).unwrap();
        assert_eq!(out.status, "fail");
        assert_eq!(out.diff.dimension_difference.height, 2);
        assert_eq!(out.diff.changed_pixels, 20, "the missing rows count as changed");
    }

    #[test]
    fn transparent_pixels_composite_over_white() {
        let out = compare(&solid(8, 8, [0, 0, 0, 0]), &solid(8, 8, [255, 255, 255, 255]), &Options::default()).unwrap();
        assert_eq!(out.diff.changed_pixels, 0);
    }

    #[test]
    fn ignore_regions_are_excluded_and_full_cover_is_refused() {
        let a = solid(16, 16, [0, 0, 0, 255]);
        let b = solid(16, 16, [255, 255, 255, 255]);
        let mut o = Options::default();
        o.ignore_regions = vec![Rect { x: 0.0, y: 0.0, width: 16.0, height: 8.0 }];
        let out = compare(&a, &b, &o).unwrap();
        assert_eq!(out.diff.ignored_pixels, 128);
        assert_eq!(out.diff.changed_pixels, 128);
        o.ignore_regions = vec![Rect { x: 0.0, y: 0.0, width: 16.0, height: 16.0 }];
        assert!(compare(&a, &b, &o).is_err());
    }

    #[test]
    fn invalid_options_are_rejected() {
        let mut o = Options::default();
        o.mode = "fuzzy".into();
        assert!(compare(&solid(2, 2, [0; 4]), &solid(2, 2, [0; 4]), &o).is_err());
        let mut o = Options::default();
        o.max_mismatch = 101.0;
        assert!(o.validate().is_err());
    }

    #[test]
    fn antialiased_edges_are_detected_and_can_be_discounted() {
        // A hard black/white edge (a) against the same edge with a grey
        // anti-aliased column (b): only that column differs.
        let mut a = solid(32, 32, [255, 255, 255, 255]);
        for y in 0..32 {
            for x in 0..16 {
                let o = (y * 32 + x) * 4;
                a.data[o..o + 4].copy_from_slice(&[0, 0, 0, 255]);
            }
        }
        let mut b = Image { width: 32, height: 32, data: a.data.clone() };
        for y in 0..32 {
            let o = (y * 32 + 16) * 4;
            b.data[o..o + 4].copy_from_slice(&[128, 128, 128, 255]);
        }
        let mut o = Options::default();
        let strict = compare(&a, &b, &o).unwrap();
        assert_eq!(strict.diff.changed_pixels, 32);
        assert_eq!(strict.diff.antialiased_pixels, 32);
        assert_eq!(strict.status, "fail");
        o.ignore_antialiasing = true;
        assert_eq!(compare(&a, &b, &o).unwrap().status, "pass");
    }
}
