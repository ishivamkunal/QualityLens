---
name: QualityLens
description: Local website quality assurance, read as a ledger of measurements.
colors:
  rust-field: "#9E4A17"
  rust: "#B8571A"
  rust-ink: "#9A4512"
  rust-wash: "#F7EBE1"
  paper: "#FAFAF9"
  paper-deep: "#F3F2EF"
  rail-paper: "#F4F2EE"
  sheet: "#FFFFFF"
  ink: "#111316"
  graphite: "#5C6066"
  pencil: "#6B6F75"
  hairline: "#E6E3DE"
  rule: "#D3CFC8"
  critical: "#B42318"
  major: "#8A5A00"
  minor: "#3E5C76"
  clean: "#1F6B3A"
  night: "#141312"
  night-ink: "#EEECE8"
  night-field: "#6E3412"
typography:
  display:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "34px"
    fontWeight: 400
    lineHeight: 1.1
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 500
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "16px"
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Geist, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
  measure:
    fontFamily: "Geist Mono, ui-monospace, monospace"
    fontSize: "34px"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-0.04em"
rounded:
  sm: "4px"
  md: "8px"
  full: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
  section: "40px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "0 14px"
  button-secondary:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "0 14px"
  input:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    height: "36px"
    padding: "7px 12px"
  chip:
    backgroundColor: "{colors.sheet}"
    textColor: "{colors.graphite}"
    rounded: "{rounded.full}"
    height: "32px"
    padding: "0 12px"
  chip-selected:
    backgroundColor: "{colors.rust-wash}"
    textColor: "{colors.ink}"
  run-field:
    backgroundColor: "{colors.rust-field}"
    textColor: "{colors.sheet}"
    padding: "32px"
  ledger-value:
    textColor: "{colors.ink}"
    typography: "{typography.measure}"
---

# Design System: QualityLens

## Overview

**Creative North Star: "The Measured Ledger"**

Every result is a measurement with a line saying where it lost. The system borrows the discipline of a published benchmark table (innernet.live's "measured, not promised" section was the named reference): a large measured number, what it measured, and an honest caveat, ruled with hairlines rather than boxed in cards. One committed rust field carries the run's verdict in plain words; everything else is warm paper, ink and graphite.

Density is high but calm. Hierarchy comes from size and space, never from weight (two weights only) or from colour, which is reserved for state. The interface is a working tool: standard navigation, tables, tabs and controls, with the world entering only through type, palette, density and the ledger.

**Key Characteristics:**
- A plain-language verdict on a rust field heads every run.
- Checks, issues and rules are ruled ledger rows, worst first.
- Geist for words, Geist Mono only for measured values.
- Status is a small square plus a word; colour is never the only signal.
- Light by default (a desk in daylight), dark from the system or the toggle.

## Colors

Warm paper and ink with one rust; four status colours that appear only where they carry meaning.

### Primary
- **Rust Field** (#9E4A17): the run header field behind the verdict and the evidence-pack header. Dark theme uses Night Field (#6E3412). Text on it is #FFF5EC, secondary text #FBE3D2 (4.9:1).
- **Rust** (#B8571A): selection marks, the active tab underline, focus rings, the logo dot, checked boxes, visual-change regions.
- **Rust Ink** (#9A4512): links and selector text on paper.
- **Rust Wash** (#F7EBE1): selected rows, pressed chips and filters.

### Neutral
- **Paper** (#FAFAF9): page ground. **Paper Deep** (#F3F2EF): sunken wells, screenshot backgrounds. **Rail Paper** (#F4F2EE): the navigation rail.
- **Sheet** (#FFFFFF): inputs, buttons, floating panes.
- **Ink** (#111316): text, the primary button, the ledger's top rule.
- **Graphite** (#5C6066) and **Pencil** (#6B6F75): secondary text and metadata.
- **Hairline** (#E6E3DE): row rules. **Rule** (#D3CFC8): control borders.
- **Night** (#141312) / **Night Ink** (#EEECE8): dark theme ground and text.

### Status
- **Critical** (#B42318), **Major** (#8A5A00), **Minor** (#3E5C76), **Clean** (#1F6B3A), each with a pale wash for backgrounds; lifted variants in dark (#F0766A, #E2B04A, #93B2CD, #6CC08A).

### Named Rules
**The State-Only Colour Rule.** Colour marks state (severity, selection, the verdict field) and nothing else. Check types, engines and icons are monochrome.
**The One Field Rule.** The rust field appears once per screen, behind the verdict. It is never a card fill, a button or a badge.

## Typography

**Body Font:** Geist (with system-ui)
**Mono Font:** Geist Mono (with ui-monospace)
Both SIL OFL, bundled locally and embedded in generated reports.

**Character:** a precise, quiet grotesk set at regular weight with tight display tracking; a mono that only ever holds numbers, durations, IDs and selectors.

### Hierarchy
- **Display** (400, 34px, 1.1, −0.035em): page headlines and the run verdict.
- **Headline** (500, 20px): section titles.
- **Title** (500, 16px): ledger row names, issue titles at 14px.
- **Body** (400, 14px, 1.5): text, tables, controls.
- **Label** (400, 13px; 12px for meta): table headers in sentence case, captions.
- **Measure** (Geist Mono 400, 34px ledger values, 64px run score, 28px stat cells).

### Named Rules
**The Measured-Values-Only Rule.** Mono is for numbers and machine strings. Prose, labels and explanations are always Geist.
**The Two-Weight Rule.** 400 and 500 only. Hierarchy comes from size and space.

## Layout

A 232px rail, a 56px sticky top bar with a translucent paper ground, and a content column up to 1440px with 32px gutters (16px on phones). Sections are separated by 40px and a heading, not by boxes. Run pages: the field spans the content width, tabs sit under it, then the body. On working tabs (Issues, Visual changes, Accessibility, Links) the field compacts to one line so the work keeps the space. Issues is a three-column layout (filters, ledger list, sticky detail pane) that collapses to two columns at 1280px and one at 760px. No horizontal scroll at 375px.

## Elevation & Depth

Flat. Depth comes from hairlines and tone, not shadow. A single overlay shadow exists for things that float above the page: the command palette, toasts, the site-map side panel and tooltips.

### Shadow Vocabulary
- **Overlay** (`0 1px 2px rgba(17,19,22,.06), 0 12px 32px rgba(17,19,22,.12)`): floating layers only.

### Named Rules
**The Ruled-Not-Boxed Rule.** Lists and sections are separated by a 1px rule (ink above a ledger, hairline between rows). A bordered container is allowed only for a floating pane, a form's action summary, or an input.

## Shapes

Small, quiet radii: 4px for thumbnails, status squares and code; 8px for controls, panes and screenshots; full pills only for chips and toggles. Status markers are 7–9px squares with a 2px radius.

## Components

### Buttons
- **Shape:** gently rounded (8px), 36px tall; 32px small.
- **Primary:** ink fill with paper text; the one primary action per view (New scan, Launch scan).
- **Secondary:** sheet fill, rule border. **Ghost:** no border, graphite text.
- **Hover / Focus:** tone shift only; 2px rust focus ring offset 2px. On the rust field, buttons become transparent with a translucent light border.

### Chips
- **Style:** pill, sheet fill, rule border, graphite text, mono count.
- **State:** pressed uses Rust Wash with a rust-tinted border.

### Inputs / Fields
- **Style:** sheet fill, rule border, 8px radius; textareas use mono for lists of addresses.
- **Focus:** rust border plus a 3px translucent rust ring.

### Navigation
- **Rail:** 34px rows, graphite text, 16px stroked icons; the active row sits on a sheet with a hairline ring and a rust icon. Group labels are sentence case, 12px, pencil.
- **Tabs:** text only, rust 2px underline on the current tab.

### Ledger Row (signature)
A measured value (Geist Mono, 34px; critical red under 70, major amber under 90), the check or issue name (16px, 500), then a "Where it lost" line in Geist naming its worst problems with severity and page counts, and a right-aligned count with an arrow icon. Rows are sorted worst first and appear at once: the ledger is read on every visit, so it has no entrance.

### Run Field (signature)
The site name and outcome in small light text, the verdict as one display sentence written from the run's own numbers ("44 findings to review. Accessibility lost the most."), meta in a single line, the score in 64px mono on the right, and the run's actions below.

### Status Label
A 7–9px square in the status colour followed by the word (Critical, Issues found, Not tested). Never a filled pill.

## Motion

Motion is productive, not expressive: it confirms that something happened and where it went, and the best of it goes unnoticed. Things people do many times a day stay instant.

### Tokens (app.css)
| Token | Value | Use |
|---|---|---|
| `--dur-press` | 80ms | press feedback, hover colour |
| `--dur-fast` | 120ms | fades, exits, page fade, toast exit |
| `--dur-base` | 180ms | rows, tiles, panes entering; list closing a gap |
| `--dur-slow` | 240ms | dialog and toast entering |
| `--dur-ring` | 350ms | progress ring retargeting |
| `--dur-draw` | 600ms | a history line drawn once per session |
| `--ease-standard` | cubic-bezier(0.2, 0, 0.38, 0.9) | things that stay on screen |
| `--ease-enter` | cubic-bezier(0, 0, 0.38, 0.9) | things arriving |
| `--ease-exit` | cubic-bezier(0.2, 0, 1, 0.9) | things leaving for good |
| `--move` | 1 (0 reduced) | multiplies every translate and scale |
| `--loader-delay` | 200ms | loads faster than this show no placeholder |

Curves are IBM Carbon's productive set. Exits are one step faster than entrances. Only transform and opacity move. Script motion goes through `studio/app/js/motion.js`, which never rejects, does nothing on a hidden window, and lands any animation a stalled window could not finish.

### Where motion is used
- **Live view:** the progress ring retargets (350ms); a finished tile's screenshot fades in as it decodes, in the order pages finish; a counter swaps its number at once and its cell tints for 700ms; the log follows only while you are at its end and otherwise offers "Jump to latest".
- **Completion dialog:** the scrim fades (120ms), the card rises 4px from 98% (240ms), the score counts up once (400ms), and it leaves in 120ms.
- **Triage:** with the pointer, the row fades (120ms) and the list closes the gap (180ms, FLIP); focus is already on the next issue. From the keyboard there is no animation. Undo is in the toast and on Ctrl+Z.
- **Toasts:** rise 8px and fade in (240ms), fade out (120ms), stay while hovered, focused or hidden, at most three.
- **New issues:** one soft tint (1.2s) the first time a run's list is opened, beside the lasting New badge.
- **Pages:** a 120ms fade of the content only when you move to a different page with the pointer; never between tabs of one run or from the keyboard.
- **History charts:** lines draw once per session and run count; afterwards they are simply there.
- **Press:** buttons give 2% under the pointer, never under the keyboard.

### Never animated
Keyboard actions and navigation, the search palette, focus rings, the run page's score and ledger, hover on dense rows, tab switches inside a run, loading placeholders (they are still, and only appear after 200ms).

### Reduced motion
Reduce, don't remove. `data-motion` on `<html>` is set before first paint from the in-app setting (Settings → Motion: follow system, reduced, full) and the system preference. Under reduced, `--move` is 0 so movement becomes a short fade, the ring and chart lines jump to their value, the counter tint and new-issue tint are off, and nothing loops. Switching to reduced lands running animations on their end state. The Live view can always be paused (WCAG 2.2.2): the scan keeps running and Resume paints the latest state at once.

## Do's and Don'ts

### Do:
- **Do** write the verdict as a plain sentence from real numbers before showing detail.
- **Do** sort ledgers worst first and say where points were lost.
- **Do** pair every status colour with a word.
- **Do** keep reports, the evidence pack and the desktop splash in the same tokens and faces.

### Don't:
- **Don't** colour icons or rows by check type; the rainbow of engines was removed on purpose.
- **Don't** add glow, gradient text, pulsing dots, looping animations, or striped fills.
- **Don't** animate anything done from the keyboard, count up a number people came to read, stagger a list on every visit, or use bounce, blur or a slide across the page.
- **Don't** put a bar down one side of a box to mark severity; use the status label.
- **Don't** set prose or labels in mono, or use weights above 500.
- **Don't** place a small uppercase label above a heading.
