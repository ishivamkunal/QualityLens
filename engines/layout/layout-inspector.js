'use strict';

/**
 * engines/layout/layout-inspector.js  —  Layout Defect Detection Engine v2
 *
 * Six heuristics to catch real, user-visible layout defects on mobile device viewports:
 *
 *   H1. 5-Point Occlusion Scan (merged paint-obscure + buried-interactive)
 *       Uses elementFromPoint() at center + 4 inset corners. Threshold: 3/5 points
 *       intercepted by a foreign element → flagged. Severity elevated if interactive
 *       or if z-index corroboration (H6) confirms intentional stacking.
 *
 *   H2. Zero-Size Content Element
 *       Visible elements with text/img content rendered at 0×0 or 1×1.
 *
 *   H3. Broken / Missing Images
 *       <img> tags that 404'd (naturalWidth=0, complete=true), rendered invisible,
 *       or have no src/srcset.
 *
 *   H4. Text Overflow & Content Clipping (improved)
 *       Catches: white-space:nowrap + scrollWidth overflow, overflow:hidden clipping,
 *       -webkit-line-clamp truncation.
 *
 *   H5. Absolute / Fixed Viewport Escape
 *       Positioned elements bleeding outside screen bounds (excludes header allowlist).
 *
 *   H6. Z-index Corroboration (severity signal only, not standalone issue)
 *       Used internally to upgrade H1 occlusion findings from High → Critical.
 *
 * ALLOWLIST: Built-in site-pattern suppression (common gate/overlay patterns)
 *   + user-configurable overrides via cfg.layoutAllowlist.
 *
 * SCREENSHOTS: Single annotated full-viewport screenshot per page×device with numbered
 *   SVG callout boxes. Encoded as JPEG base64 inline, or saved as PNG if embedScreenshots=false.
 */

const path = require('path');
const fs   = require('fs');

// ─── Built-in Allowlist ─────────────────────────────────────────────────────
// Derived from observed class/ID/data-attr signatures across multiple production
// site crawls. Prevents false-positives on common patterns: sticky trays,
// skip-links, tooltips, off-canvas drawers, etc.

const SKIP_CLASSES = new Set([
  // Accessibility skip links — intentionally off-screen until focused
  'visually-hidden', 'skip-link', 'focusable',
  // Decorative overlays / tooltips — not interactive content
  'tooltip', 'tooltip-inline-content',
  // Mobile hamburger menu icon — 0×0 on desktop is expected
  'hamburger-box',
  // Off-canvas drawer wrapper — intentionally outside viewport when closed
  'dialog-off-canvas-main-canvas',
  // Animation entry classes — elements mid-animation may be 0×0 / offscreen
  'dx8-aov', 'fadeInUp', 'coh-image-responsive',
  // Welcome popup anchor triggers — hidden until activated
  'welcome-popups-text',
  // Right-rail sidebar structural wrapper
  'sidebar-item',
]);

const SKIP_IDS = new Set(['sidebar']);

const SKIP_DATA_ATTRS = ['data-off-canvas-main-canvas'];

// Structural tags whose own rect is skipped (children still scanned within)
const SKIP_STRUCTURAL_TAGS = new Set(['header', 'nav', 'footer', 'html', 'body']);

// ─── Severity Constants ─────────────────────────────────────────────────────────
const SEV = { CRITICAL: 'critical', HIGH: 'high', MEDIUM: 'medium', LOW: 'low' };

// ─── Helpers ────────────────────────────────────────────────────────────────────

function isAllowlisted(el, userAllowlist) {
  if (!el) return true;
  if (SKIP_STRUCTURAL_TAGS.has(el.tagName.toLowerCase())) return true;
  if (el.id && SKIP_IDS.has(el.id.replace(/^#/, ''))) return true;

  const classes = (typeof el.className === 'string' ? el.className : '').split(/\s+/);
  if (classes.some(c => SKIP_CLASSES.has(c))) return true;

  for (const attr of SKIP_DATA_ATTRS) {
    if (el.hasAttribute && el.hasAttribute(attr)) return true;
  }

  // User-configurable allowlist
  if (userAllowlist) {
    const uClasses = Array.isArray(userAllowlist.classes) ? userAllowlist.classes : [];
    const uIds     = Array.isArray(userAllowlist.ids)     ? userAllowlist.ids     : [];
    if (el.id && uIds.some(id => el.id === id || el.id === '#' + id)) return true;
    if (classes.some(c => uClasses.includes(c))) return true;
    if (Array.isArray(userAllowlist.selectors)) {
      for (const sel of userAllowlist.selectors) {
        try { if (el.matches && el.matches(sel)) return true; } catch (_) {}
      }
    }
  }
  return false;
}

// ─── Main Inspector ─────────────────────────────────────────────────────────────

async function inspectPageLayout(page, scenarioLabel, deviceName, outDir, options) {
  const opts = options || {};
  const embedScreenshots  = opts.embedScreenshots  !== false; // default true
  const screenshotQuality = opts.screenshotQuality || 70;
  const elementCap        = opts.layoutElementCap  || 150;
  const userAllowlist     = opts.layoutAllowlist   || null;

  // ── In-browser DOM analysis ──────────────────────────────────────────────────
  const data = await page.evaluate(({ label, device, cap, skipClasses, skipIds, skipDataAttrs, skipTags }) => {
    // Severity constants defined inside evaluate context (browser VM — no outer scope access)
    const SEV_CRITICAL = 'critical';
    const SEV_HIGH     = 'high';
    const SEV_MEDIUM   = 'medium';
    const SEV_LOW      = 'low';

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    // ── Allowlist check (in-browser version, receives serialised lists) ─────────
    function isSkipped(el) {
      if (!el) return true;
      const tag = el.tagName.toLowerCase();
      if (skipTags.includes(tag)) return true;
      if (el.id && skipIds.includes(el.id.replace(/^#/, ''))) return true;
      const cls = (typeof el.className === 'string') ? el.className.split(/\s+/) : [];
      if (cls.some(c => skipClasses.includes(c))) return true;
      for (const attr of skipDataAttrs) {
        if (el.hasAttribute && el.hasAttribute(attr)) return true;
      }
      return false;
    }

    function isVisible(el) {
      if (!el) return false;
      const s = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'
        && r.width > 0 && r.height > 0;
    }

    function isInteractive(el) {
      const tag = el.tagName.toLowerCase();
      if (['a', 'button', 'input', 'select', 'textarea'].includes(tag)) return true;
      const role = el.getAttribute('role') || '';
      if (['button', 'link', 'menuitem', 'option', 'tab'].includes(role)) return true;
      if (el.onclick != null) return true;
      const cls = (typeof el.className === 'string') ? el.className : '';
      if (cls.includes('btn') || cls.includes('cta') || cls.includes('button')) return true;
      return false;
    }

    function getSelector(el) {
      if (el.id) return `#${el.id}`;
      const cls = (typeof el.className === 'string')
        ? el.className.trim().split(/\s+/).filter(c => c && !c.startsWith('ng-') && !c.startsWith('vqa-') && !c.startsWith('coh-ce-')).slice(0, 2).join('.')
        : '';
      if (cls) return `${el.tagName.toLowerCase()}.${cls}`;
      return el.tagName.toLowerCase();
    }

    function getSnippet(el) {
      const txt = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
      return txt ? txt.slice(0, 60) : `<${el.tagName.toLowerCase()}>`;
    }

    function rectOf(el) {
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    }

    // Collect all visible candidate elements
    const allElements = Array.from(document.querySelectorAll('*')).filter(el => {
      if (isSkipped(el)) return false;
      if (!isVisible(el)) return false;
      return true;
    });

    const issues = [];

    // ── H2: Zero-Size Content Elements ──────────────────────────────────────────
    for (const el of allElements) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) {
        const hasContent = (el.innerText || '').trim().length > 0
          || el.tagName === 'IMG'
          || el.querySelector('img, svg, canvas') != null;
        if (hasContent) {
          issues.push({
            type: 'zero-size',
            severity: SEV_HIGH,
            selector: getSelector(el),
            snippet: getSnippet(el),
            rect: rectOf(el),
            explanation: `Element '${getSelector(el)}' has content but renders at ${Math.round(r.width)}×${Math.round(r.height)}px (effectively invisible).`,
            recommendation: `Check for missing 'display', collapsed flex/grid parent, or height:0. Ensure the element has intrinsic size.`,
          });
        }
      }
    }

    // ── H3: Broken / Missing Images ─────────────────────────────────────────────
    const imgs = Array.from(document.querySelectorAll('img'));
    for (const img of imgs) {
      if (isSkipped(img)) continue;
      const r = img.getBoundingClientRect();
      const hasSrc = img.src || img.srcset || img.getAttribute('data-src');

      if (!hasSrc) {
        issues.push({
          type: 'broken-image',
          severity: SEV_MEDIUM,
          selector: getSelector(img),
          snippet: img.alt || `<img src="${img.src}">`,
          rect: rectOf(img),
          explanation: `Image element '${getSelector(img)}' has no src or srcset attribute — nothing will render.`,
          recommendation: `Add a valid src, srcset, or data-src attribute. Check lazy-load implementation.`,
        });
      } else if (img.complete && img.naturalWidth === 0 && img.src && !img.src.startsWith('data:')) {
        issues.push({
          type: 'broken-image',
          severity: SEV_CRITICAL,
          selector: getSelector(img),
          snippet: img.alt || `<img src="${img.src.slice(-60)}">`,
          rect: rectOf(img),
          explanation: `Image '${getSelector(img)}' failed to load (naturalWidth=0, src="${img.src.slice(-80)}"). Likely a 404 or CORS error.`,
          recommendation: `Verify the image URL is valid and accessible from this environment. Check CDN rules.`,
        });
      } else if (img.naturalWidth > 0 && r.width < 2 && r.height < 2 && isVisible(img.parentElement)) {
        issues.push({
          type: 'broken-image',
          severity: SEV_HIGH,
          selector: getSelector(img),
          snippet: img.alt || `<img>`,
          rect: rectOf(img),
          explanation: `Image '${getSelector(img)}' loaded successfully but renders at 0×0px (invisible despite parent being visible).`,
          recommendation: `Check for 'width:0; height:0' or 'max-width:0' CSS. Ensure explicit dimensions or 'width:100%' are set.`,
        });
      }
    }

    // ── H4: Text Overflow & Content Clipping (improved) ─────────────────────────
    const textEls = allElements.filter(el => {
      const tag = el.tagName.toLowerCase();
      return ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'div', 'li', 'td', 'a', 'label', 'button'].includes(tag);
    });

    for (const el of textEls) {
      const s = window.getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      const txt = (el.innerText || el.textContent || '').trim();
      if (!txt) continue;

      // white-space: nowrap + scrollWidth overflow
      if (s.whiteSpace === 'nowrap' && el.scrollWidth > el.clientWidth + 4) {
        issues.push({
          type: 'text-overflow',
          severity: SEV_HIGH,
          selector: getSelector(el),
          snippet: txt.slice(0, 60),
          rect: rectOf(el),
          explanation: `Text inside '${getSelector(el)}' overflows horizontally by ${el.scrollWidth - el.clientWidth}px (white-space:nowrap). Content is clipped and invisible to the user.`,
          recommendation: `Use 'white-space: normal' or 'text-overflow: ellipsis; overflow: hidden; white-space: nowrap' for intentional truncation. On mobile, consider 'word-break: break-word'.`,
        });
      }
      // overflow:hidden + scrollHeight clipping
      else if ((s.overflow === 'hidden' || s.overflowY === 'hidden') && el.scrollHeight > el.clientHeight + 6) {
        // Only flag if this isn't a line-clamp (those are intentional)
        const isLineClamped = s.webkitLineClamp && s.webkitLineClamp !== 'none';
        if (!isLineClamped) {
          issues.push({
            type: 'text-clipping',
            severity: SEV_MEDIUM,
            selector: getSelector(el),
            snippet: txt.slice(0, 60),
            rect: rectOf(el),
            explanation: `Content inside '${getSelector(el)}' is clipped (rendered ${el.clientHeight}px tall, full content is ${el.scrollHeight}px under overflow:hidden). Text or content is hidden.`,
            recommendation: `Increase container min-height, remove overflow:hidden, or explicitly limit lines with '-webkit-line-clamp' if intentional.`,
          });
        }
      }
    }

    // ── H5: Absolute / Fixed Element Viewport Escape ─────────────────────────────
    const positionedEls = allElements.filter(el => {
      const pos = window.getComputedStyle(el).position;
      return pos === 'absolute' || pos === 'fixed';
    });

    for (const el of positionedEls) {
      const r = el.getBoundingClientRect();
      const sel = getSelector(el);
      // Only flag substantial content elements, not tiny decorative icons
      if (r.width < 10 || r.height < 10) continue;

      if (r.right > vw + 10) {
        issues.push({
          type: 'viewport-escape',
          severity: SEV_HIGH,
          selector: sel,
          snippet: getSnippet(el),
          rect: rectOf(el),
          explanation: `Positioned element '${sel}' leaks ${Math.round(r.right - vw)}px past the right edge of the screen (viewport: ${vw}px wide).`,
          recommendation: `Add 'max-width: 100vw; overflow: hidden' to parent, or change position to 'relative' with proper containment.`,
        });
      } else if (r.bottom < -5 && r.height > 20) {
        issues.push({
          type: 'viewport-escape',
          severity: SEV_LOW,
          selector: sel,
          snippet: getSnippet(el),
          rect: rectOf(el),
          explanation: `Positioned element '${sel}' is entirely above the viewport (bottom: ${Math.round(r.bottom)}px). Content is invisible on first paint.`,
          recommendation: `Review 'top' value for this positioned element — a negative 'top' may be hiding content above the screen.`,
        });
      }
    }

    // ── H1: 5-Point Occlusion Scan ───────────────────────────────────────────────
    // Cap at 'cap' elements for the expensive elementFromPoint pass
    const occlusionCandidates = allElements.slice(0, cap);

    for (const el of occlusionCandidates) {
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      // Must be at least partially in viewport
      if (r.top > vh || r.bottom < 0 || r.left > vw || r.right < 0) continue;

      // Build 5 probe points (center + 4 inset corners, 5px inset)
      const INSET = 5;
      const probePoints = [
        { x: r.left + r.width / 2,              y: r.top  + r.height / 2 },            // center
        { x: Math.min(r.left + INSET, r.left + r.width / 2),  y: Math.min(r.top + INSET, r.top + r.height / 2) },    // TL
        { x: Math.max(r.right - INSET, r.left + r.width / 2), y: Math.min(r.top + INSET, r.top + r.height / 2) },    // TR
        { x: Math.min(r.left + INSET, r.left + r.width / 2),  y: Math.max(r.bottom - INSET, r.top + r.height / 2) }, // BL
        { x: Math.max(r.right - INSET, r.left + r.width / 2), y: Math.max(r.bottom - INSET, r.top + r.height / 2) }, // BR
      ];

      let occludedCount = 0;
      let interceptor = null;

      for (const pt of probePoints) {
        // Clamp to viewport
        const px = Math.max(0, Math.min(vw - 1, pt.x));
        const py = Math.max(0, Math.min(vh - 1, pt.y));
        const hit = document.elementFromPoint(px, py);
        if (!hit) continue;
        // Is the hit a foreign element (not self, ancestor, or descendant)?
        if (hit === el) continue;
        if (el.contains(hit) || hit.contains(el)) continue;
        occludedCount++;
        if (!interceptor) interceptor = hit;
      }

      if (occludedCount >= 3) {
        const sel = getSelector(el);
        const interactive = isInteractive(el);
        const interceptorZIndex = interceptor ? parseInt(window.getComputedStyle(interceptor).zIndex, 10) || 0 : 0;
        const hasZIndexSignal = interceptorZIndex > 0; // H6 corroboration

        let severity = SEV_MEDIUM;
        let explanation = '';
        let recommendation = '';

        if (interactive && hasZIndexSignal) {
          severity = SEV_CRITICAL;
          explanation = `Interactive element '${sel}' is occluded at ${occludedCount}/5 probe points by '${interceptor ? getSelector(interceptor) : '?'}' (z-index: ${interceptorZIndex}). Users CANNOT click or tap this element.`;
          recommendation = `Remove or reduce the z-index of the covering element, or restructure DOM order so the interactive element paints above its sibling.`;
        } else if (interactive) {
          severity = SEV_HIGH;
          explanation = `Interactive element '${sel}' is painted over at ${occludedCount}/5 probe points by '${interceptor ? getSelector(interceptor) : '?'}'. Tap/click may not reach the intended target.`;
          recommendation = `Check z-index stacking order and ensure the interactive element is the topmost painted element at its position.`;
        } else {
          severity = SEV_MEDIUM;
          explanation = `Content element '${sel}' is visually obscured at ${occludedCount}/5 probe points by '${interceptor ? getSelector(interceptor) : '?'}'. Content may be partially or fully hidden.`;
          recommendation = `Review z-index, margin, or absolute positioning of the overlapping sibling. Consider using 'position: relative' with proper stacking.`;
        }

        issues.push({
          type: 'occlusion',
          severity,
          selector: sel,
          snippet: getSnippet(el),
          interceptor: interceptor ? getSelector(interceptor) : null,
          occludedPoints: occludedCount,
          rect: rectOf(el),
          explanation,
          recommendation,
        });
      }
    }

    // Sort by severity
    const sevOrder = { critical: 0, high: 1, medium: 2, low: 3 };
    issues.sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);

    const summary = {
      totalIssues: issues.length,
      critical:    issues.filter(i => i.severity === SEV_CRITICAL).length,
      high:        issues.filter(i => i.severity === SEV_HIGH).length,
      medium:      issues.filter(i => i.severity === SEV_MEDIUM).length,
      low:         issues.filter(i => i.severity === SEV_LOW).length,
      // Legacy compat
      totalOverlaps:         issues.filter(i => i.type === 'occlusion').length,
      totalOverflows:        issues.filter(i => i.type === 'viewport-escape').length,
      totalClippers:         issues.filter(i => i.type === 'text-overflow' || i.type === 'text-clipping').length,
      totalTouchViolations:  0,
    };

    return {
      scenarioLabel: label,
      device: device || 'Default',
      url: window.location.href,
      viewport: { width: vw, height: vh },
      summary,
      issues: issues.slice(0, 30), // cap at 30 per page×device
    };

  }, {
    label:         scenarioLabel,
    device:        deviceName,
    cap:           elementCap,
    skipClasses:   Array.from(SKIP_CLASSES),
    skipIds:       Array.from(SKIP_IDS),
    skipDataAttrs: SKIP_DATA_ATTRS,
    skipTags:      Array.from(SKIP_STRUCTURAL_TAGS),
  });

  // ── Annotated Screenshot ─────────────────────────────────────────────────────
  if (data.summary.totalIssues > 0) {
    try {
      data.screenshotBase64 = await captureAnnotatedScreenshot(
        page, data.issues, scenarioLabel, deviceName, outDir,
        { embed: embedScreenshots, quality: screenshotQuality }
      );
    } catch (e) {
      // Non-fatal — report still generated without screenshot
    }
  }

  return data;
}

// ─── Annotated Screenshot Capture ───────────────────────────────────────────────

async function captureAnnotatedScreenshot(page, issues, scenarioLabel, deviceName, outDir, opts) {
  const { embed, quality } = opts || {};

  // Inject numbered callout boxes for all issues (max 15 visible labels)
  const labeled = issues.slice(0, 15);

  await page.evaluate((items) => {
    // Remove any previous callouts
    document.querySelectorAll('[data-vqa-callout]').forEach(e => e.remove());

    const COLORS = {
      critical: '#ef4444',
      high:     '#f97316',
      medium:   '#eab308',
      low:      '#22c55e',
    };

    items.forEach((issue, idx) => {
      const r = issue.rect;
      if (!r || r.width < 1 || r.height < 1) return;
      const color = COLORS[issue.severity] || '#3b82f6';
      const num   = idx + 1;

      // Bounding box overlay
      const box = document.createElement('div');
      box.setAttribute('data-vqa-callout', '1');
      box.style.cssText = [
        `position: fixed`,
        `left: ${r.left}px`,
        `top: ${r.top}px`,
        `width: ${Math.max(r.width, 20)}px`,
        `height: ${Math.max(r.height, 20)}px`,
        `border: 3px solid ${color}`,
        `box-shadow: 0 0 10px ${color}, inset 0 0 8px ${color}33`,
        `background: ${color}22`,
        `z-index: 2147483647`,
        `pointer-events: none`,
        `box-sizing: border-box`,
      ].join('; ');
      document.body.appendChild(box);

      // Numbered badge
      const badge = document.createElement('div');
      badge.setAttribute('data-vqa-callout', '1');
      badge.style.cssText = [
        `position: fixed`,
        `left: ${r.left}px`,
        `top: ${Math.max(0, r.top - 22)}px`,
        `background: ${color}`,
        `color: #ffffff`,
        `font: bold 11px/18px -apple-system, sans-serif`,
        `padding: 1px 6px`,
        `border-radius: 4px`,
        `z-index: 2147483647`,
        `pointer-events: none`,
        `white-space: nowrap`,
        `max-width: 220px`,
        `overflow: hidden`,
        `text-overflow: ellipsis`,
      ].join('; ');
      const shortType = {
        'occlusion':       'Occluded',
        'zero-size':       'Zero Size',
        'broken-image':    'Broken Img',
        'text-overflow':   'Text Overflow',
        'text-clipping':   'Clipped Text',
        'viewport-escape': 'Viewport Leak',
      }[issue.type] || issue.type;
      badge.textContent = `${num}. ${shortType}`;
      document.body.appendChild(badge);
    });
  }, labeled);

  // Capture viewport screenshot (not full page — device viewport only)
  const pngBuffer = await page.screenshot({ fullPage: false });

  // Remove callouts
  await page.evaluate(() => {
    document.querySelectorAll('[data-vqa-callout]').forEach(e => e.remove());
  });

  if (embed) {
    // Return base64-encoded string for embedding in JSON/HTML
    return `data:image/png;base64,${pngBuffer.toString('base64')}`;
  } else {
    // Save to disk and return relative URL
    if (outDir) {
      const shotDir = path.join(outDir, 'screenshots');
      if (!fs.existsSync(shotDir)) fs.mkdirSync(shotDir, { recursive: true });
      const safeLabel = `${scenarioLabel.replace(/[^a-z0-9-]/gi, '_').slice(0, 60)}_${(deviceName || 'device').replace(/\s+/g, '_')}`;
      const filename  = `annotated_${safeLabel}.png`;
      fs.writeFileSync(path.join(shotDir, filename), pngBuffer);
      return `layout-data/screenshots/${filename}`;
    }
    return null;
  }
}

module.exports = { inspectPageLayout };
