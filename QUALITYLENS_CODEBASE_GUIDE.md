# QualityLens: JavaScript, Architecture, and Codebase Guide

An end-to-end learning guide for understanding, explaining, debugging, and extending this project.

**Audience:** a QA engineer who knows testing but is new to JavaScript and Node.js.  
**Code reviewed:** QualityLens 2.0.0, including the October 2026 fixes for layout-only execution, preset confirmation, issue summaries, console capture, and viewport selection.  
**How to read snippets:** blocks marked **Source excerpt** come from the named file; some omit surrounding code. Blocks marked **Learning example** or **Illustrative data** explain a concept and are not literal project files. Comments and headings are not proof of implementation: the explanations below follow executable code.

This is a guide to this repository, not a promise that reading one document makes you fluent in every part of JavaScript. The practice exercises are essential: reading, running, changing, and explaining a small example builds understanding.

> **What has changed since this guide was written (QualityLens 3.0).** The
> JavaScript lessons and the engine walk-throughs still apply. These parts of
> the product moved on:
>
> * **One dashboard.** `studio/app/` (Overview, New scan, Live, Findings,
>   Accessibility, Site map, Runs) replaces `studio/dashboard.html` and the
>   earlier workspace screen, which were removed. `/engines` and `/workspace`
>   forward into it.
> * **Per-run configuration.** `runtime-config.json` and
>   `runtime-backstop.json` are written into each run's folder; child
>   processes find them through `QL_RUNTIME_DIR` (see `src/utils/project-paths.js`).
> * **Shared scan runner.** `engines/scan/page-scanner.js` visits each page and
>   screen once for links, images, console, layout, health and accessibility.
> * **Native engine.** `native/` (Rust, `qlens`) handles screenshot comparison,
>   link checks, crawling and run evidence; the JavaScript engines remain the
>   fallback.
> * **Visual comparison** is calibrated (strict by default) and changes can be
>   approved as the new baseline from Findings.
> * **Evidence.** Every finished run is sealed in `evidence.json`.
>
> The README and `modernization/` describe the current system.

## Contents

1. [How to study this guide](#1-how-to-study-this-guide)
2. [What QualityLens does](#2-what-qualitylens-does)
3. [The technologies and who does what](#3-the-technologies-and-who-does-what)
4. [JavaScript from the beginning](#4-javascript-from-the-beginning)
5. [Asynchronous JavaScript and the event loop](#5-asynchronous-javascript-and-the-event-loop)
6. [Browser JavaScript versus Node.js](#6-browser-javascript-versus-nodejs)
7. [The repository map](#7-the-repository-map)
8. [Installation and startup](#8-installation-and-startup)
9. [Architecture and one complete run](#9-architecture-and-one-complete-run)
10. [The dashboard](#10-the-dashboard)
11. [The server, API, and live events](#11-the-server-api-and-live-events)
12. [Configuration generation](#12-configuration-generation)
13. [Baseline and cross-site comparison](#13-baseline-and-cross-site-comparison)
14. [The visual runtime](#14-the-visual-runtime)
15. [Stabilization before screenshots](#15-stabilization-before-screenshots)
16. [Entry gates and authentication](#16-entry-gates-and-authentication)
17. [Link checking and sitemap discovery](#17-link-checking-and-sitemap-discovery)
18. [Image checking](#18-image-checking)
19. [Console-error checking](#19-console-error-checking)
20. [Layout inspection](#20-layout-inspection)
21. [Lighthouse audits](#21-lighthouse-audits)
22. [Devices and network profiles](#22-devices-and-network-profiles)
23. [Reports, cancellation, and reliability](#23-reports-cancellation-and-reliability)
24. [Debugging and making changes](#24-debugging-and-making-changes)
25. [What to say in an interview](#25-what-to-say-in-an-interview)
26. [Exercises and answer checks](#26-exercises-and-answer-checks)
27. [Current limitations and accurate claims](#27-current-limitations-and-accurate-claims)
28. [Glossary and further reading](#28-glossary-and-further-reading)

## 1. How to study this guide

Work in five passes rather than trying to memorize every line.

1. **Understand the product.** Read chapters 2–3 and 7–9. Draw the path from the Run button to the report in your own words.
2. **Understand the language.** Read chapters 4–6. Type the learning examples into a disposable `.js` file and run them with `node your-file.js`. For browser examples use a local fixture page or DevTools, not a Node terminal.
3. **Trace one visual run.** Read chapters 10–16. Open each named source file and find the function discussed. Predict what it does before reading the explanation.
4. **Understand the engines.** Read chapters 17–23. Deliberately introduce a broken link, image, or clipped element on a local page and compare the output with your prediction.
5. **Practice explanation and modification.** Read chapters 24–28. Explain one function aloud without reading it, then make a small reversible change in a copy of the project.

The best test of comprehension is answering: “What inputs does this function receive, where does it run, what side effects does it have, what does it return, and what happens if it fails?”

## 2. What QualityLens does

QualityLens coordinates website quality checks from a local browser dashboard. You supply URLs and settings; the tool opens pages in automated browsers, gathers evidence, runs checks, and writes local reports.

Its six principal checks are:

- **Visual comparison:** compare current screenshots against references and highlight differences.
- **Link validation:** collect hyperlinks and classify destinations using browser or server HTTP evidence.
- **Image checking:** identify failed images using DOM dimensions and available HTTP checks.
- **Console monitoring:** capture selected JavaScript exceptions, `console.error()` calls, and unhandled promise rejections.
- **Layout inspection:** look for obscured elements, clipped text, broken images, and certain elements escaping the viewport.
- **Lighthouse:** generate performance, accessibility, best-practices, and SEO findings.

The project’s contribution is the integration: configuration generation, pre-capture stabilization, reusable gate handling, run orchestration, local storage, logs, and report presentation. BackstopJS and Lighthouse still perform their own specialist work.

It is not a general test recorder for arbitrary business workflows. Checking a checkout page visually is different from proving that a payment completed correctly. A screenshot mismatch is evidence to review, not an automatic diagnosis of the CSS rule responsible.

## 3. The technologies and who does what

### JavaScript, HTML, and CSS

JavaScript is the programming language. HTML describes the dashboard’s structure. CSS controls appearance and layout. The dashboard uses ordinary browser APIs rather than React, Angular, or Vue. There is no frontend build pipeline in this repository.

### Node.js

Node.js runs JavaScript outside the browser. It lets the project read files, serve HTTP requests, spawn processes, and use environment variables. JavaScript is the language; Node.js is one environment that executes it.

### npm and the two package files

`package.json` declares dependencies, scripts, and the supported Node range. `package-lock.json` records the resolved dependency tree. A declaration such as `^1.42.0` is a permitted version range, not proof that version 1.42.0 is installed.

At the reviewed snapshot, the direct declarations and resolved versions are:

- **BackstopJS:** declared `^6.3.23`, locked `6.3.25`. Runs screenshot capture, comparison, and visual-report generation.
- **Playwright:** declared `^1.42.0`, locked `1.61.1`. Provides browser, context, page, navigation, interaction, evaluation, screenshot, and network APIs.
- **Lighthouse:** declared `^11.7.1`, locked `11.7.1`. Audits browser pages and returns structured findings and scores.
- **Chalk:** declared `^4.1.2`, locked `4.1.2`. Colors terminal log output. It is not a test engine.
- **dotenv:** declared `^16.4.5`, locked `16.6.1`. Reads a local `.env` file and populates `process.env`.

Versions will change when dependencies are updated. Check the package files rather than reciting this snapshot forever.

**ExcelJS is optional in code, not a declared direct dependency.** The console reporter attempts to load it and returns without an Excel export if unavailable. The reviewed lockfile does not include it. The HTML report can therefore work while `.xlsx` export does not exist.

### Node built-in modules

These ship with Node.js and do not require separate npm installation:

- `fs`: files and directories.
- `path`: filesystem path construction and conversion.
- `http` / `https`: servers and HTTP requests.
- `child_process`: child programs, process output, and termination helpers.
- `net`: TCP facilities, including obtaining a free debugging port.
- `url` / the `URL` class: parsing origins, hostnames, paths, and query strings.
- `zlib`: compressed sitemap processing in the sitemap module.
- `Buffer`: binary bytes, including screenshots and Basic Auth encoding.

`fetch`, `Promise`, `Map`, `Set`, and `JSON` are available APIs/language facilities, not extra project npm packages. Browser DOM APIs such as `document.querySelectorAll` belong to the page environment.

### Direct versus transitive dependencies

A direct dependency is declared by this project. A transitive dependency is installed because one of those packages requires it. BackstopJS may bring additional browser and image-comparison tooling into `node_modules`; that does not mean QualityLens directly uses every installed package. For this project, the generated Backstop configuration selects the Playwright engine.

Browser engines are also not npm library names: Chromium and WebKit are engines that automation libraries can launch. Google Chrome and Microsoft Edge are browser applications based on Chromium.

## 4. JavaScript from the beginning

### 4.1 Values, variables, and types

**Learning example:**

```js
const siteName = 'demo';       // string: text
let completedPages = 0;       // number
const checkLinks = true;      // boolean
const reportPath = null;      // intentionally no value yet
let lastError;                // undefined: not assigned yet
completedPages += 1;          // completedPages is now 1
```

`const` prevents reassignment of the variable binding. `let` allows reassignment. Both have block scope: they belong to the nearest surrounding `{ ... }` block. `const` does not freeze an object’s properties.

```js
const settings = { checkLinks: false };
settings.checkLinks = true;   // valid: mutate the object
// settings = {};            // invalid: reassign a const binding
```

Strings can use single or double quotes. A backtick creates a template literal:

```js
const count = 3;
console.log(`Captured ${count} pages`); // Captured 3 pages
```

`${...}` evaluates the expression inside the braces and inserts its result into the string. Backticks are JavaScript syntax; they are not part of the resulting message.

### 4.2 Objects and arrays

An object groups named properties. An array holds an ordered sequence.

```js
const scenario = {
  label: 'home',
  url: 'https://example.com/',
  delay: 1500,
};
const viewports = [
  { label: 'desktop', width: 1440, height: 1015 },
  { label: 'phone', width: 390, height: 844 },
];
console.log(scenario.url);       // property access
console.log(viewports[1].width); // array index 1 is the second item
console.log(viewports.length);   // 2
```

When reading project code, `formData.checkLinks` means “the `checkLinks` property on the object named `formData`.” A name such as `scenario` has no magic meaning; its properties and the consuming code establish the contract.

### 4.3 Functions, arguments, and return values

```js
function add(a, b) {
  return a + b;
}
const result = add(2, 3); // 5
```

`a` and `b` are parameters in the definition; `2` and `3` are arguments supplied at the call. `return` hands a value back and ends that function invocation. A function without a returned value evaluates to `undefined`.

Arrow functions are another syntax:

```js
const add = (a, b) => a + b;
const describe = url => `Checking ${url}`;
```

An arrow expression without braces returns implicitly. With braces, write `return` if you want a result. Arrows do not have their own `this`; ordinary functions do. QualityLens mainly uses arrows for callbacks and short operations, not for complicated object-method inheritance.

### 4.4 Conditions, comparisons, and defaults

```js
if (status >= 400) {
  console.log('HTTP error');
} else {
  console.log('No HTTP error in this check');
}
```

`===` means strict equality; `!==` means strict inequality. `=` assigns a value. `&&` means logical AND, `||` logical OR, and `!` negates a boolean-like result. JavaScript treats `false`, `0`, `''`, `null`, `undefined`, and `NaN` as falsy.

These two expressions are importantly different:

```js
const delayA = 0 || 1500; // 1500: 0 is falsy
const delayB = 0 ?? 1500; // 0: only null/undefined trigger ??
```

You will find `parseInt(value, 10) || 1500` in dashboard payload creation. That currently replaces an entered zero with 1500. Understanding syntax lets you discover a behavior problem rather than simply paraphrase the line.

`cfg.checkLayout !== false` means the check is enabled unless the property is explicitly `false`. Missing/undefined is therefore treated as enabled. `cfg.checkLayout === true` would behave differently.

### 4.5 Loops and collection transformations

**Source excerpt — `studio/config-generator.js`:**

```js
const viewportChoices = Array.isArray(formData.viewportLabels) ? DEFAULT_VIEWPORTS : tpl.viewports;
let viewports = viewportChoices.filter(v => viewportLabels.includes(v.label));
```

Read it in order:

1. `Array.isArray(...)` checks whether the value is an array.
2. `condition ? a : b` is a ternary expression: choose `a` when true, otherwise `b`.
3. `filter` visits each viewport; `v` is the current item.
4. `includes(v.label)` checks whether that label was selected.
5. The result is a new array containing only matching viewports.

Other recurring methods:

```js
const urls = [' / ', '/about'];
const trimmed = urls.map(url => url.trim());     // transform each item
trimmed.forEach(url => console.log(url));       // perform a side effect
const longUrls = trimmed.filter(url => url.length > 1);
const first = trimmed.find(url => url === '/about');
const hasAbout = trimmed.some(url => url === '/about');
const totalChars = trimmed.reduce((total, url) => total + url.length, 0);
```

`map` returns transformed items; `filter` selects items; `find` returns the first match; `some` returns a boolean; `reduce` accumulates one result. `forEach` does not wait for asynchronous callbacks. When sequence matters, use `for...of` with `await`.

```js
for (const url of urls) {
  console.log(url);
}
```

### 4.6 Destructuring, spread, and optional chaining

**Source excerpt — `studio/server.js`:**

```js
const { code, lastError } = await runBackstopStage('test', shieldEnv);
```

Destructuring extracts named properties from an object. It is shorthand for assigning the returned object to a variable, then reading `.code` and `.lastError`.

```js
const original = { checkLinks: false, concurrency: 2 };
const changed = { ...original, checkLinks: true };
const combined = [...['home'], ...['about']];
```

Spread copies properties/items into a new container. Later object properties overwrite earlier ones. It is a shallow copy: nested objects may still be shared.

```js
const tests = visualResults?.tests || [];
```

`?.` prevents property access from throwing when the preceding value is `null` or `undefined`. It does not verify the property’s type, catch every exception, or guarantee the data is meaningful.

### 4.7 Regular expressions and escaping

**Source excerpt — `studio/config-generator.js`:**

```js
function parseUrls(rawText) {
  return (rawText || '').split('\n').map(u => u.trim()).filter(u => u.length > 0 && /^https?:\/\//i.test(u));
}
```

This converts multiline text into trimmed HTTP(S) entries. `.split('\n')` separates newline-delimited entries; `.trim()` also removes remaining carriage returns/outer whitespace. `^` anchors a pattern to the start. `https?` allows the final `s` to be optional. `\/\/` matches `//`. The trailing `i` makes matching case-insensitive. `.test(u)` returns true/false.

This checks a prefix, not complete URL validity or whether a host is reachable. Different validation layers answer different questions.

### 4.8 Sets, maps, JSON, and errors

`new Set()` stores unique values. The server uses a set of SSE clients; the link validator uses sets to avoid checking a destination unnecessarily many times. `new Map()` associates keys with values, such as a URL with its HTTP result.

```js
const unique = new Set(['home', 'home', 'about']); // two values
const results = new Map();
results.set('/about', { status: 200 });
console.log(results.get('/about').status);
```

JSON is a data format. It is not a JavaScript program: it cannot contain functions or comments.

```js
const text = JSON.stringify({ checkLinks: true }, null, 2);
const data = JSON.parse(text);
```

The `2` pretty-prints indentation. Parsing malformed JSON throws an exception.

```js
try {
  JSON.parse('not JSON');
} catch (error) {
  console.log(error.message);
} finally {
  console.log('This cleanup step still runs');
}
```

`throw new Error(...)` signals failure. `catch` handles it. `finally` performs cleanup whether the preceding work succeeds or fails. An empty catch hides the failure; it may preserve progress but reduces visibility.

### 4.9 Modules and scope

**Source excerpt — `utils/logger.js`, shortened:**

```js
module.exports = {
  info(msg, ...a) { console.log(chalk.blue(`${PREFIX} ℹ️  ${msg}`), ...a); },
};
```

`module.exports` publishes an API from a CommonJS file. `require('./utils/logger')` loads it. The rest parameter `...a` gathers additional arguments into an array; spreading `...a` into `console.log` passes them back as individual arguments.

`./` means current directory; `../` means parent directory. `__dirname` identifies the source file’s directory. `process.cwd()` identifies where the process was started. They are not always equal.

Some modern libraries are ES modules. The Lighthouse runner uses `await import('lighthouse')` inside this otherwise CommonJS project. Dynamic `import()` returns a promise; `.default` accesses the module’s default export.

## 5. Asynchronous JavaScript and the event loop

Opening a browser, receiving an HTTP response, and reading streams take time. A **Promise** represents an operation that can later fulfill or reject.

**Source excerpt — `studio/server.js`:**

```js
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
```

`r` is the promise’s resolve function. `setTimeout` schedules it after the delay. `await sleep(250)` suspends the current async function until that promise fulfills; it does not freeze all JavaScript activity.

```js
async function loadStatus() {
  const response = await fetch('/api/status');
  const data = await response.json();
  return data.state;
}
```

`async` makes the function return a promise. The first `await` waits for the HTTP response; the second waits for body parsing. Other callbacks can run while this function waits. If the promise rejects, `await` throws at that point.

The event loop coordinates queued callbacks and completion notifications. JavaScript in one Node process generally executes one JS callback at a time, but network operations, browsers, and child processes do work outside that callback. “Single-threaded JavaScript” does not mean only one HTTP request can exist at a time.

### Sequential versus concurrent work

```js
// Sequential: useful when step B depends on step A.
await acceptCookies();
await captureScreenshot();

// Concurrent: useful when tasks are independent.
const [first, second] = await Promise.all([checkLink('/one'), checkLink('/two')]);
```

These are learning examples; the named functions are placeholders. `Promise.all` rejects if any input rejects. It does not automatically cancel the other operations. QualityLens’s link validator uses worker loops to limit concurrency rather than launching an unlimited request for every link.

### Timeouts and `Promise.race`

**Source excerpt — `engines/visual/stabilizer/font-readiness.js`:**

```js
return Promise.race([
  (document.fonts && document.fonts.ready) ? document.fonts.ready : Promise.resolve(),
  new Promise((resolve) => setTimeout(resolve, timeoutMs)),
]);
```

Whichever promise settles first determines the result. This avoids waiting indefinitely for font readiness. The timeout does not prove fonts loaded; it permits the capture to proceed. `race` itself does not cancel the losing operation.

### Closures and debounce

The dashboard’s `debounce` helper retains a timer variable inside a returned function. That retained access is a **closure**. Each new URL input clears the prior timer; host grouping runs after a pause rather than on every keystroke.

**Source excerpt — `studio/dashboard.html`:**

```js
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
```

Expanded mentally: define timer `t`; return a function; when called, cancel the previous timer and schedule `fn` with the current arguments. This reduces repeated API work. It is not a general guarantee that overlapping network responses arrive in the order initiated.

## 6. Browser JavaScript versus Node.js

QualityLens uses JavaScript in three important places:

1. The **dashboard browser** reads input controls and displays logs.
2. The **Node server and CLI** access files, launch engines, and handle API requests.
3. The **automated target page** runs code injected through Playwright.

The dashboard’s `document` is the dashboard document. Inside `page.evaluate`, `document` belongs to the website being tested. Confusing those environments is a common source of bugs.

**Source excerpt — `runtime-handler.js`:**

```js
const count = await page.evaluate(() =>
  document.querySelectorAll('a[aria-expanded="false"][href^="#"]').length
);
```

`page` exists in the automation environment. Playwright sends the callback to the target page, executes the DOM query there, and returns the number to Node. Do not put `require('fs')` into that callback: the target browser has no Node filesystem module.

When the callback needs outside data, pass it explicitly:

```js
// Learning example
const count = await page.evaluate(selector => {
  return document.querySelectorAll(selector).length;
}, 'img');
```

The string `'img'` crosses the boundary as an argument. Arbitrary closures over Node variables do not travel into the page automatically. See the [Playwright evaluation guide](https://playwright.dev/docs/evaluating) for the environment boundary.

### DOM and selectors

The DOM is the browser’s tree of elements. `document.querySelector` returns the first matching element or `null`. `querySelectorAll` returns a list of matches. `#accept` selects an ID; `.banner` selects a class; `button` selects a tag; `[type="submit"]` selects an attribute.

`element.textContent` reads text. `.value` reads an input value. `.checked` reads a checkbox/radio state. `.classList.toggle('hidden', true)` adds a class. A selector is a way to identify an element, not a screenshot coordinate.

## 7. The repository map

```text
QualityLens/
├── README.md                         quick setup and product overview
├── QUALITYLENS_CODEBASE_GUIDE.md      this learning guide
├── package.json / package-lock.json  dependency declarations and resolved tree
├── cli.js                           CLI command dispatcher
├── run.bat                          Windows startup convenience
├── stealth-patch.js                 Playwright launch/context customization
├── scripts/patch-backstop-stealth.js postinstall dependency patch
├── studio/
│   ├── dashboard.html               HTML, CSS, browser JS in one file
│   ├── server.js                    HTTP API and run orchestration
│   ├── config-generator.js          form data → engine/runtime configs
│   ├── templates.js                 profiles, gate presets/components
│   ├── site-catalog.json            generic site/provider examples
│   └── saved-configs/               locally saved presets
├── src/
│   ├── device-presets.js            device descriptors
│   ├── network-profiles.js          route-based network profiles
│   └── utils/project-paths.js       common output path contract
├── utils/
│   ├── logger.js                    colored logging
│   └── browser-cleanup.js           browser/temp-profile cleanup
├── engines/
│   ├── visual/runtime/              before/ready hooks and session login
│   ├── visual/stabilizer/           stabilization helpers
│   ├── link/                       collector, validator, sitemap, reporter
│   ├── image/                      collector and reporter
│   ├── console/                    event capture and reports
│   ├── layout/                     DOM inspection and report
│   └── audit/                      Lighthouse execution and report
└── backstop_data/                   generated logs, cookies, runs, baselines
```

The files named `runtime-config.json` and `runtime-backstop.json` are generated at the root during a run. Their absence before a first run is normal. Most engine modules consume those files rather than receiving dashboard controls directly.

## 8. Installation and startup

From the project directory:

```sh
npm install
npm run studio
```

The `studio` npm script expands to `node cli.js studio`. The CLI loads environment variables, applies the browser patch if present, selects a command, and starts `studio/server.js`.

**Source excerpt — `cli.js`:**

```js
const command = process.argv[2] || 'studio';

case 'studio': {
  const { start } = require('./studio/server');
  start();
  break;
}
```

The `case` excerpt lives inside a `switch`. `process.argv` starts with the Node executable and script path; index 2 is the first user-supplied argument. `break` exits the switch branch. With no command, this code defaults to the dashboard.

The server uses `STUDIO_PORT` or port 7891. It can open the browser unless `VQA_SKIP_OPEN` is set. Windows `run.bat` checks for Node, installs dependencies if `node_modules` is absent, sets conservative capture values, and starts the dashboard.

**Launcher caution:** `run.bat` attempts to free port 7891 by killing the process listening there. It does not verify that the process is QualityLens. When learning or running several local applications, prefer `npm run studio` and choose an unused port.

### Why installation modifies a dependency

The postinstall script prepends a guarded `require` into BackstopJS’s `runPlaywright.js`. It first checks whether its marker already exists; that makes repeated installation attempts idempotent for the marker.

The patch couples the project to a dependency’s internal file path. It should be rechecked when BackstopJS changes. The intended relative import may not reach the project root from every dependency layout; the project also loads its patch through `NODE_OPTIONS`. Do not claim this is a guaranteed anti-bot bypass.

Use `npm ci` for a reproducible install from a compatible lockfile. Use `npm install` when intentionally changing dependencies. Browser availability is separate: Playwright and Lighthouse need launchable browsers, not just JavaScript packages.

## 9. Architecture and one complete run

The project is a local application with a dashboard, a Node orchestrator, child engine processes, and filesystem storage. It has no database, remote job queue, or cloud QA service requirement.

```text
Your dashboard browser
    │ POST /api/run: JSON form data
    ▼
Node HTTP server → configuration generator
    │ writes runtime-config.json + runtime-backstop.json
    │ launches child processes
    ▼
BackstopJS → Playwright → target website
    │ before hook → navigation → ready/stabilization hook
    │ screenshots + per-page collector JSON
    ▼
Visual report + CLI links/images/console + layout reporter + Lighthouse
    │ HTML / JSON / optional Excel output
    ▼
Dashboard report buttons

Server ── Server-Sent Events ──► dashboard live logs/progress/results
```

### Trace: one baseline-and-test run

1. You enter a site name, source URL, and selected checks in the dashboard.
2. `triggerRun()` reads controls into `payload`, performs initial URL checks, and posts JSON to `/api/run`.
3. The server rejects a concurrent active run or accepts this one with HTTP 202. Acceptance means the job was accepted, not that checks passed.
4. `runPipeline(formData)` marks the run active, creates a run ID, opens a log, and invokes `generateRuntimeConfigs()`.
5. The generator creates scenarios, resolves viewports and paths, and writes two configs.
6. If configured, the server tries establishing login sessions before page capture.
7. In reference-and-test mode with visual enabled, it rebuilds reference screenshots using a staging directory and capture chunks.
8. It captures test pages. Backstop calls the before hook before navigation and the ready hook after navigation but before the final screenshot.
9. The ready hook stabilizes the page and writes collector JSON for enabled checks.
10. Backstop compares screenshots and generates a visual report. The server runs the requested secondary report steps.
11. Lighthouse, if selected, launches its separate audit process.
12. The server gathers report findings, writes `run-summary.json`, and emits `complete` with report URLs and counts.
13. The dashboard shows a completed result or “Issues Found,” while operational exceptions use an error path.

For one URL and three standard viewports, visual capture typically produces three screenshot cases per capture phase. Collector deduplication means links/images may be gathered once per scenario, while console/layout data include viewport-specific filenames.

## 10. The dashboard

Open `studio/dashboard.html`. It contains the markup, styling, and a single inline script. The helper `const $ = id => document.getElementById(id)` looks up dashboard controls; here `$` is a local convenience function, not jQuery.

### Controls become data

**Source excerpt — `triggerRun()`, shortened:**

```js
const payload = {
  siteName: $('siteNameInput').value || 'qa-project',
  template: $('templateSelect').value,
  action: action,
  compareMode: compareMode,
  urlsRaw: $('refUrlInput').value,
  testBaseUrl: $('testUrlInput').value,
  viewportLabels: vps,
  devicePresets: devicePresets,
  networkProfile: networkProfile,
  checkVisual: $('checkVisual').checked,
  checkLinks: $('checkLinks').checked,
};
```

`.value` is generally text even for number inputs. Numeric controls use parsing. Checkboxes expose actual booleans through `.checked`. The full payload also includes image/console/layout/audit switches, selectors, concurrency, delay, and site groups.

```js
const res = await fetch('/api/run', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(payload)
});
```

This is a **source excerpt** from the same function. `POST` submits an operation, the header declares the body format, and `JSON.stringify` turns the object into text sent over HTTP. `fetch` does not reject merely because the server returns HTTP 409/500; check `res.ok` or `res.status`.

### Conditional fields

`updateWorkflowControls()` changes the form for the selected workflow:

- Baseline comparison hides the second-site base URL.
- Cross-site comparison reveals it and labels the source URLs accordingly.
- Reference-only capture hides comparison strategy and target controls.
- Link leak hosts appear when link checking is selected.

Hiding a control is presentation. It does not erase its value or automatically prevent that value from being included in the payload. The generator must interpret fields according to the selected mode.

### Tabs, chips, and presets

Tabs switch the `active` class on tab items/panels. Device chips similarly represent selections. Standard viewport chips have `data-vp`; real-device chips have `data-device`. The run payload now selects only `.chip.active[data-vp]` for viewport labels, avoiding undefined labels from real-device chips.

Save Preset opens a modal. The confirmation button sends the POST. Loading a preset updates controls and their selected styling, then recomputes workflow visibility. Presets are local JSON files, not database rows.

**Current persistence limit:** the preset-saving payload does not include every run field, such as all viewport/device/network/site-group settings. Do not assume Save Preset faithfully stores the entire dashboard until those fields are wired through save and restore.

## 11. The server, API, and live events

### A native HTTP server

`studio/server.js` imports Node’s `http` module and uses `handleRequest`. This is not Express: route matching and response handling are written directly.

Important routes are:

- `GET /`: dashboard HTML.
- `GET /health`: basic local health information.
- `GET /api/status`: current run state and selected report/error information.
- `POST /api/run`: accept a run request.
- `POST /api/stop`: request cancellation.
- `GET /api/stream`: live event stream.
- `GET /api/templates`, `/api/gate-presets`, `/api/gate-components`, `/api/catalog`: configuration metadata.
- `GET /api/device-presets`, `/api/network-profiles`: device/network descriptions.
- `POST /api/group-hosts`: group URLs by host/domain heuristics.
- `POST /api/fetch-sitemap`, `/api/parse-sitemap`: URL discovery.
- `GET/POST /api/configs`, `GET/DELETE /api/configs/:slug`: local preset management.
- `/open-report`, `/open-link-report`, `/open-image-report`, `/open-layout-report`, `/open-console-report`, `/open-audit-report`: attempt to open generated reports.
- `/backstop_data/...`: serve generated report resources.

An **HTTP status code** describes the request outcome: 200 OK, 202 accepted, 404 not found, 409 conflict, 500 server error. A visual mismatch is normally report data, not the same thing as an HTTP 500.

### Server-Sent Events (SSE)

**Source excerpt — `studio/server.js`, logging preamble omitted:**

```js
function sseSend(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch (_) { sseClients.delete(res); }
  }
}
```

The server writes a named event and its JSON data to each connected response. Two newlines terminate the SSE event. `sseClients` is a `Set`, not a collection of organizations or external clients.

**Source excerpt — dashboard event connection:**

```js
const evtSource = new EventSource('/api/stream');
```

Named listeners handle `log`, `progress`, `report-ready`, `complete`, `stopped`, and backend `error`. SSE sends information from server to browser; regular POST requests start and stop work. It is not a WebSocket bidirectional channel.

The named backend `error` event has JSON data. An EventSource transport error may not. The listener’s JSON parsing catches that difference, but the UI does not currently provide comprehensive reconnect/state restoration. Opening a dashboard during an existing run is not equivalent to watching its full event history.

### Why child processes?

Backstop and CLI engines run in separate programs. A browser crash can be contained without crashing the dashboard server. Each child receives a working directory and environment. The server can stream stdout/stderr, wait for termination, and keep the UI responsive.

**Source excerpt — `spawnStreaming()`, non-shell branch:**

```js
child = spawn(cmd, args, {
  cwd: cwd || PROJECT_ROOT, env: { ...process.env, ...extraEnv },
  shell: false, windowsHide: true,
});
```

`cmd` is the executable; `args` is its argument array. `cwd` determines relative paths. The environment merges existing variables and run-specific additions. `shell: false` launches directly; the Windows Backstop branch separately uses shell execution. `windowsHide` avoids a separate visible helper window.

Stream `data` events provide arbitrary chunks, not guaranteed whole lines. The server accumulates partial text, extracts newline-terminated lines, records notable errors, and emits logs. A `close` event resolves the promise with an exit code and error detail.

## 12. Configuration generation

`generateRuntimeConfigs(formData, projectRoot)` is the adapter between the UI’s vocabulary and the engine APIs. It resolves a profile, parses URLs, maps source/target URLs, creates scenarios, composes gate steps, chooses viewports, and establishes output paths.

### Profiles versus gate components

`studio/templates.js` defines `cookie-banner`, `access-gate`, `minimal`, and `custom`. Profiles supply defaults such as FAQ handling, delay, viewports, and mismatch threshold. `resolveTemplate()` copies selector arrays before applying overrides, so one run does not accidentally mutate shared defaults.

Gate components are smaller steps: cookie acceptance, opening a modal, choosing a role/region/country, entering a text value, confirming access, and submitting. `buildGateSteps()` translates component selections into ordered runtime instructions. A site profile and a gate preset are related configuration tools, not interchangeable concepts.

### The two generated JSON files

**Illustrative data — a shortened Backstop scenario:**

```json
{
  "label": "demo-home",
  "url": "https://staging.example.com/",
  "referenceUrl": "https://example.com/",
  "onBeforeScript": "runtime-before.js",
  "onReadyScript": "runtime-handler.js",
  "misMatchThreshold": 2,
  "requireSameDimensions": true
}
```

`runtime-backstop.json` is for Backstop: scenario URLs, viewport dimensions, hooks, capture limits, engine settings, report destinations. `runtime-config.json` is for QualityLens helpers: selected collectors, gates, selectors, cookies/auth application flags, and absolute output paths.

Two configs separate a third-party engine’s contract from application settings. They are still global mutable files, so the server limits active runs. A future concurrent-job design would need per-job configs and stronger job isolation.

### Paths and labels

`src/utils/project-paths.js` locates `package.json` by walking upward, then derives all output directories from the root. It exports `projectPaths(slug, runId)`.

**Source excerpt:**

```js
function projectPaths(slug, runId) {
  const base = path.join(PROJECTS_DIR, slug);
  const run  = path.join(base, 'runs', runId);
```

That is the start of the function, not its complete body. `path.join` handles platform separators. A slug is a filesystem-friendly name. A run ID distinguishes a specific execution.

The generator uses underscore-based site slugs in some paths; other server/dashboard helpers use hyphens. This inconsistency can affect baseline lookup for names containing spaces or punctuation. Always compare the actual runtime path with the status API’s lookup path when diagnosing a missing-baseline banner.

## 13. Baseline and cross-site comparison

### Baseline comparison

A baseline is a saved reference screenshot, not necessarily a known-correct page. Human review establishes whether it is acceptable. Test-only compares current images against that saved set.

For a stable page, baseline and current image should match within tolerance. Text updates, rendering differences, animation, font fallback, missing images, or a genuine layout regression can produce mismatches. Review the diff and expected change before approving it.

### Reference-and-test behavior in this code

The current server captures reference again for `reference-and-test` when visual is enabled. It does **not** simply reuse the old baseline unless missing, even though some UI wording suggests that behavior. If you want to detect a change against an earlier baseline, use **Test Only**. Capturing a new baseline immediately before testing the same site can make an existing regression look like the new normal.

### Staging and rebuild

Fresh capture writes into `.reference_staging`, keeps the old references while capture proceeds, checks staged images, then replaces the old directory. This reduces the chance a failed capture destroys the previous baseline.

The implementation uses removal and copying, not a single filesystem-atomic rename. Comments describing an “atomic swap” express the intention; it is not a complete guarantee against interruption during the copy. Cancellation during a partially successful staged capture deserves additional testing before relying on it for baseline safety.

### Cross-site comparison

Source URLs provide references; a target base URL provides corresponding pages for test capture. `mapToTestUrl` and `resolveTestUrl` handle mapping, including per-group comparison origins where supplied.

**Learning example:**

```text
Source: https://example.com/products?region=west
Target base: https://staging.example.com
Mapped target: https://staging.example.com/products?region=west
```

The actual helper replaces protocol, hostname, and port and preserves the source path/query. A path in the target base, such as `/preview`, is ignored by this helper. Explicit different-site URL pairing exists in generator/server fields, but the current dashboard does not expose every pairing option.

Cross-environment references live within a run rather than the ordinary persistent reference collection. Keeping the two modes separate avoids intentionally overwriting production baselines when comparing live sites.

## 14. The visual runtime

Backstop invokes two hooks:

1. **`runtime-before.js`:** before target navigation. Applies viewport/user-agent changes, tries Basic Auth, injects saved session cookies, and attaches console listeners.
2. **`runtime-handler.js`:** after page navigation and before the final capture. Stabilizes content, handles gates, and gathers enabled collector data.

`module.exports = async (page, scenario, viewport) => { ... }` exports the ready hook. Backstop supplies the page object and scenario/viewport metadata. You do not call this function from the dashboard.

### Page, context, and browser

A browser is the running Chromium/WebKit process. A context is an isolated browser session with cookies and settings. A page is a tab inside that context. Cookies belong to contexts; DOM inspection happens on pages.

`page.goto()` navigates. `page.setViewportSize()` changes dimensions. `page.evaluate()` runs in the page. `page.addInitScript()` installs code that runs early in future page documents. `page.screenshot()` returns image bytes or saves a file.

The browser patch and before hook both touch `navigator.webdriver`; repeated incompatible definitions previously caused an exception. The fix checks the property descriptor and uses a configurable definition. This is a good interview example of integration behavior creating false errors in a QA tool itself.

## 15. Stabilization before screenshots

### Why stabilization exists

Two screenshots of the same page can differ because of timing. Fonts, asynchronous content, cookie overlays, animated carousels, and lazy-loaded images introduce noise. Reducing avoidable noise makes visual findings easier to trust.

The runtime executes these major steps in order:

1. Freeze CSS animation/media-related activity.
2. Apply network-profile interception if configured.
3. Match and execute host-specific entry steps.
4. Hide configured sticky elements; apply legacy cookie/access handlers as needed.
5. Wait for fonts.
6. Expand FAQ accordions or pause supported carousels.
7. Scroll to trigger lazy loads, then re-hide sticky elements.
8. Freeze configured unstable zones and settle the viewport.
9. Wait for DOM/visual stability.
10. Collect images, attempt late-gate rescue, then collect links and console/layout evidence.

Read executable order: an old header comment can drift from it. Image collection currently happens before the late-gate rescue; links and layout happen afterward. Different collectors can therefore observe somewhat different page states.

### The fail-open wrapper

**Source excerpt — `runtime-handler.js`, shortened:**

```js
async function safeRun(name, fn) {
  const start = Date.now();
  try {
    await fn();
  } catch (e) {
    log.warn(`Stabilizer "${name}" error: ${e.message} — continuing.`);
  }
  const ms = Date.now() - start;
  if (isDebug() && ms > 400) log.debug(`⏱ ${name}: ${ms}ms`);
  return ms;
}
```

`fn` is a function passed as data. `safeRun('waitForFonts', () => waitForFonts(page))` defers invoking it until the wrapper calls it. The wrapper catches rejection, logs a warning, measures duration, and permits later steps.

Fail-open improves availability but does not prove the intended setup succeeded. An undismissed popup may still be captured and compared. A reliable interpretation includes warnings, page content, and reports rather than trusting completion alone.

### Each helper’s real responsibility

- **`core-handlers.js`:** freezes animations, identifies cookie/access controls, normalizes selectors, matches gates, executes interaction steps, and manages host gate locks.
- **`font-readiness.js`:** waits for `document.fonts.ready` or a timeout. The default is two seconds.
- **`lazy-load-detector.js`:** scrolls top-to-bottom-to-top and tries decoding selected images. Its rapid synchronous scroll loop and bounded checks do not guarantee every lazy-loading widget completes.
- **`carousel-stabilizer.js`:** pauses Slick/Swiper autoplay and certain carousel media. Despite a comment about generic intervals, it does not clear every `setInterval` on the page.
- **`unstable-zones.js`:** reads label-matching selector groups, pauses media, and changes animation state. The generator currently initializes `unstableZones` to an empty object; dashboard support is not complete.
- **`viewport-settle.js`:** checks a width and waits briefly. The handler calls it without a width, so its 1440 default can cause unnecessary timeout waits on phone captures. The earlier before hook still sets the requested viewport.
- **`visual-stability.js`:** waits for DOM quiet and samples screenshots.
- **`defaults.js`:** central values and environment-derived knobs, although not every advertised variable is consumed by every helper.

### Stability is a heuristic

The DOM check uses `MutationObserver` to notice changes and bounded polling to await quiet. Its current function returns `true` after either quiet or reaching the cap; the returned boolean does not distinguish timeout from success.

The screenshot poll captures a **200×100 top-left region**, then compares sampled encoded bytes and image length. It does not decode every pixel, inspect the whole page, or implement the same comparison as Backstop’s final visual diff. A moving footer can be missed by that sampled region.

These limitations do not make stabilization useless; they tell you exactly what evidence it provides.

## 16. Entry gates and authentication

Do not collapse all access controls into “login.” The project handles separate mechanisms:

- **Cookie consent:** click consent controls so a banner stops covering content.
- **Access confirmation/forms:** select fields, enter a value, confirm, and submit an interstitial.
- **HTTP Basic Auth:** browser/server request credentials for a protected environment.
- **Session login:** perform a form/SSO entry sequence, obtain cookies, and reuse them.

`matchEntryGate()` associates steps with a target host. `runEntrySteps()` executes actions such as selectors, select values, or text entry. Optional steps may fail without failing the entire sequence. `acquireGateLock()` / `releaseGateLock()` coordinate host interactions in a process; a `finally` block releases a lock even if a step fails.

### Session flow

```text
Run payload credentials
    → establishLoginSessions()
    → session-login.js launches a browser and attempts login
    → backstop_data/cookies.json
    → runtime-before.js injects cookies before target navigation
```

Cookies can grant access and must be treated as sensitive data. “Passwords are stripped from presets” does not mean “nothing sensitive ever touches disk.” Generated screenshots, logs, URLs, and cookies may all contain private content.

### Important implementation qualifications

The session module currently considers command-line arguments, environment variables, function arguments, and a fallback `config.json` when resolving credentials. Its comment saying the fallback is never on disk is misleading: it explicitly reads files. Do not describe the complete authentication path as exclusively in-memory.

The before hook attempts `page.authenticate()`, a Puppeteer-style API that is not the normal Playwright HTTP-credentials configuration API. It catches failure. Basic Auth has not been proven by the public local-fixture audit and needs dedicated verification.

Lighthouse preloads cookies into a Playwright context, then audits through a Chrome debugging connection. Sharing a browser does not automatically prove the audit uses the same context/session correctly. Test gated content explicitly and confirm the report audited the content page, not the login screen.

## 17. Link checking and sitemap discovery

### Collection and verification are different jobs

`engines/link/collector.js` runs DOM inspection in the target browser. It gathers anchors, resolves relative URLs, identifies surrounding context/selectors, and deduplicates repeated destinations.

**Learning example:**

```js
new URL('/about', 'https://example.com/').href;
// https://example.com/about
```

Browser-side verification is useful for same-origin links because that page’s authenticated session can access content a standalone Node request cannot. Browser fetches remain subject to web-origin rules, timeouts, and redirects.

`validator.js` reads the JSON produced by collection, trusts browser-verified outcomes, requests other destinations with bounded concurrency, and classifies results. The classifications are:

- `ok`: accepted same-site result.
- `redirect`: a followed redirect, where redirect evidence is available.
- `env-leak`: a declared inappropriate host or certain internal host changes.
- `external`: a different domain, not necessarily broken.
- `broken`: network failure or applicable HTTP error.
- `blocked`: same-site access restriction such as 401/403/429.
- `skipped`: unparseable/unhandled target.

**Source excerpt — `validator.js`:**

```js
if (httpResult && httpResult.error) {
  return { category: 'broken', status: null, detail: httpResult.error };
}

const status = httpResult ? httpResult.status : null;

if ([401, 403, 429].includes(status)) {
  if (registrableDomain(host) !== registrableDomain(pageHost)) {
    return { category: 'external', status, detail: `external, not verified (HTTP ${status})` };
  }
  return { category: 'blocked', status, detail: 'access-restricted' };
}
```

The distinction avoids calling every inaccessible third-party destination a dead link. It also means you must read the category and detail together.

The server-side resolver can retry with relaxed TLS checks and alternate user agents. A TLS-relaxed response is useful diagnostic evidence, not proof that certificate security is healthy. Registrable-domain grouping is a project heuristic, not a full public-suffix authority in every case.

**Current branch issue:** the broad “browserStatus is a number” branch precedes a branch intended to retry browser 502/503/504. Such numbers take the earlier branch, so the later retry path does not execute for those results. Follow control flow rather than trusting the retry comment.

The link reporter adds filtering and contextual presentation. HTTP 200 does not prove a meaningful page exists: a soft-404 can return success. Do not claim complete semantic validation of link destinations.

### Sitemaps

Sitemaps provide candidate URLs; they are not test results. The dashboard can fetch a sitemap or upload XML and fills the URL list. It sends an extension-exclusion setting, but the local fetch implementation does not actually consume that setting; uploaded-XML parsing uses the separate module's filtering path. Inspect the returned URLs rather than assuming the same filtering applies to both actions.

`engines/link/sitemap.js` contains discovery/parsing/fallback support. `server.js` also defines a request-local `fetchSitemap` function that shadows the imported name, so the dashboard’s fetch endpoint uses that local path. This duplication matters when debugging: changing only the module may not alter dashboard behavior.

Uploading a sitemap index can populate child sitemap URLs rather than recursively expanding every page. Verify the final URL list before running; otherwise the tool may test XML resources instead of content pages.

## 18. Image checking

The image collector examines rendered `<img>` elements and records source URL, alt text, dimensions, CSS selector, section context, and DOM evidence of failure. Relative sources are resolved against the page.

Two dimensions are easy to confuse:

- `naturalWidth` / `naturalHeight`: intrinsic decoded image dimensions.
- `clientWidth` / bounding rectangle: dimensions occupied in the page layout.

An image may download successfully but render at zero size; it may occupy a box but fail to decode. Checking both dimensions and HTTP evidence covers more than checking status alone.

**Source excerpt — `runtime-handler.js`:**

```js
if (!img.isSVG && !img.isDataURI && img.naturalWidth === 0 && img.naturalHeight === 0) {
  img.dimBroken = true;
}
if (img.httpBroken || img.dimBroken || img.brokenInDOM) img.broken = true;
```

SVG/data images have different handling. `cli.js images` reads page records, totals broken/OK images, writes JSON, and asks `image-reporter.js` to create HTML.

Alt text is recorded, but this image engine’s main result is image health, not a full accessibility audit. CSS background images and every possible `picture`/lazy widget behavior are not comprehensively guaranteed by scanning `<img>` nodes. Lighthouse supplies separate accessible-image checks.

## 19. Console-error checking

Listeners must be attached before navigation, otherwise errors during startup can be missed. `runtime-before.js` calls `attachConsoleCapture()` before Backstop loads the target.

**Source excerpt — `engines/console/console-errors.js`:**

```js
page.on('pageerror', (err) => {
  try { add('js-exception', (err && err.message) || String(err), firstFrame(err && err.stack)); } catch (_) {}
});
```

`page.on` registers a callback for future events. The callback extracts message/source information and adds an error record. It does not navigate the page or wait for an error to occur before returning.

Another listener handles `console.error`. An init script listens for browser `unhandledrejection` and emits a recognizable marker. The collector returns structured records; the reporter groups and summarizes them.

Noise patterns filter many network/CORS/favicon/deprecation messages. A third-party-origin filter also drops selected analytics, proxy, and consent-provider messages. That reduces noise but can hide meaningful problems. This is not a comprehensive failed-network-request monitor: the current module does not attach a general `requestfailed` listener.

Console report generation now exits nonzero when its summary has errors, allowing the server’s log wording to match the report. Browser-tool exceptions should be fixed at their source, not blindly filtered: the `webdriver` correction illustrates that principle.

## 20. Layout inspection

`inspectPageLayout()` in `engines/layout/layout-inspector.js` uses geometry and styles. It is independent of screenshot comparison: it can detect suspicious layout without a saved baseline.

It evaluates these main heuristic families:

1. **Occlusion:** five points on a visible element are tested with `document.elementFromPoint`. Three or more intercepted by a foreign element produce a finding.
2. **Zero-size content:** suspicious near-zero rectangles containing text or visual content.
3. **Broken/hidden images:** absent sources, failed decoding, or loaded images with negligible rendered size.
4. **Text overflow/clipping:** content extends beyond the visible box under certain style conditions.
5. **Viewport escape:** selected absolute/fixed elements extend beyond the viewport.
6. **Z-index corroboration:** a positive covering z-index increases confidence/severity for an occluded interactive element.

**Source excerpt — text overflow condition:**

```js
if (s.whiteSpace === 'nowrap' && el.scrollWidth > el.clientWidth + 4) {
```

`s` is computed style. `el` is an element. `scrollWidth` measures full content width; `clientWidth` measures visible inner width. The four-pixel allowance reduces tiny-rounding findings. This is a heuristic: intentional ellipsis can still require review.

`getBoundingClientRect()` returns geometry relative to the viewport. An element’s DOM existence is not proof of visibility, and visibility is not proof of clickability.

The occlusion pass caps candidates (default 150), returned issue details cap at 30, and annotated labels cap at 15. The summary can therefore report more issues than the detail list displays. The screenshots provide numbered visual context; the HTML reporter groups severity and device results.

**Important current limits:** `totalTouchViolations` is hardcoded to zero—there is no implemented touch-target-size audit behind that field. The visible-candidate filter rejects zero width/height before one zero-size pass, limiting what that pass can actually find. Viewport-only hit testing does not inspect every offscreen section of a long page. Layout checks also run for desktop selections, despite the “mobile” name.

## 21. Lighthouse audits

The CLI’s `audit` branch reads input URLs/configuration, calls `runLighthouseAudits`, persists results, and creates an aggregate HTML report. For each URL, the runner launches Chromium with a debugging port, optionally attempts access preparation, connects Lighthouse, saves a per-page report, and closes the browser in `finally`.

**Source excerpt — `lighthouse-runner.js`:**

```js
const runnerResult = await lighthouseFn(url, lhFlags, lhConfig);
if (!runnerResult) throw new Error('Lighthouse returned null result');

const lhr = runnerResult.lhr;
```

`lhFlags` supplies the debugging port. `lhConfig` extends Lighthouse defaults and overrides categories, screen emulation, headers, and simulated throttling. `lhr` is structured Lighthouse result data.

Scores are normalized to percentages for the report. `collectCategoryIssues()` ignores manual/not-applicable/informative/null-score results and includes certain audits with scores below 0.9. This is this project’s reporting threshold, not a universal pass/fail definition.

The four report categories answer different questions: loading/rendering performance, automated accessibility findings, implementation best practices, and discoverability-related SEO checks. A high performance score does not cancel a broken link or clipped button.

Lighthouse is **lab evidence** under specific settings, not production real-user monitoring. An accessibility score is not proof of full conformance; keyboard behavior, content meaning, and assistive-technology interactions still need manual review. See [Lighthouse overview](https://developer.chrome.com/docs/lighthouse/overview).

Audit results are stored as an array, while some run-summary code looks for `.summary` on that array. The standalone audit report and findings can work even when the machine-readable summary’s `audit` field is null. Inspect the actual audit result file when interpreting scores.

## 22. Devices and network profiles

### Standard viewports

`DEFAULT_VIEWPORTS` contains desktop 1440×1015, phone 390×844, and tablet 768×1024. Explicit viewport labels now use this common pool, even if a profile’s default is desktop only. This fixed the case where choosing Phone with the Minimal profile silently captured Desktop.

### Device descriptors

`src/device-presets.js` contains device names, user agents, viewport dimensions, device scale factors, mobile/touch flags, and an iOS classifier. The generator adds device-specific scenarios and context settings alongside standard ones.

Device emulation is an approximation of browser-visible conditions. It does not reproduce a physical device’s CPU, GPU, operating system, hardware, radio, or every browser-specific behavior. The “~97% accuracy” text in the code/UI is not backed by a benchmark in this repository.

The generated global engine is Chromium; a device scenario contains `contextOptions`, but the before hook explicitly applies only some settings, principally viewport/user-agent. Do not assume the `_isIOS` flag or a WebKit label makes Backstop launch WebKit. That needs dedicated wiring and verification.

### Network profiles

**Source excerpt — `src/network-profiles.js`, shortened:**

```js
const { latency } = profile;

await page.route('**', async (route, request) => {
  if (request.url().startsWith('data:') || request.url().startsWith('blob:')) {
    await route.continue();
    return;
  }
  if (latency > 0) {
    await new Promise(r => setTimeout(r, latency));
  }
  try {
    await route.continue();
  } catch (_) {
    await route.abort('internetdisconnected');
  }
});
```

`page.route` intercepts future matching requests. `route.continue` permits them; `abort` blocks them. The profile objects contain bandwidth values, but this implementation consumes latency only. It does not enforce the advertised upload/download throughput.

The hook installs routing after initial navigation, so the first navigation is not fully throttled/offlined. Lighthouse’s simulated throttling is a separate mechanism, not automatically identical to these route delays.

## 23. Reports, cancellation, and reliability

### Where artifacts live

```text
backstop_data/
├── logs/<run-log>.log
├── cookies.json                     when session login persists cookies
└── projects/<site-slug>/
    ├── reference/bitmaps_reference/
    └── runs/<run-id>/
        ├── bitmaps_test/<run-id>/report.json
        ├── html_report/index.html
        ├── link-data/ and link-results.json
        ├── image-data/ and image-results.json
        ├── console-data/ and console-results.json
        ├── layout-data/ and layout-report.html
        ├── lighthouse/ and audit-results.json
        ├── link-report.html / image-report.html / console-report.html
        ├── audit-report.html
        └── run-summary.json
```

Some paths or files are absent if the associated check was not enabled or produced no output. Reports become available incrementally through `report-ready`; completion is not required before every ready report can be opened.

### Operational completion versus quality outcome

There are three different things to explain:

- The API accepted a job.
- The job finished executing.
- The completed checks found no issues, or found issues.

The server’s internal `done` state means execution ended. `findings` in the completion event and run summary hold counts. The dashboard now displays “Issues Found” when these counts are nonzero. It does not call a known visual mismatch a clean success.

Finding counts are not necessarily unique defects. One page can produce a broken-image issue in both image and layout engines; a visual regression can affect several viewports. Do not add every number and claim that total is a deduplicated bug count.

Also, zero findings only describes the completed checks and observed states. It does not prove all selected checks collected valid evidence, all interactions occurred, or the application has no bugs.

### Cancellation

`POST /api/stop` sets `cancelRequested` and calls `killActiveChild()`. Windows uses `taskkill /PID ... /T /F` for the active child process tree; other platforms use a termination signal. Loops check the cancellation flag, and the pipeline emits `stopped` once it exits.

The dashboard disables cancellation during the request, displays a waiting message, and handles the stopped event. If there is no active backend run, it returns the UI to idle. Cancellation is useful for a wrong URL list, a hung run, or a long job you no longer need.

Cancellation is not instantaneous or a full transaction rollback. In-process session work is not the same as `activeChild`, some later stages do not check immediately, and partial artifacts may remain. Repeated cancellation and interrupted baseline rebuilds deserve their own regression scenarios.

### Chunking, retries, and resume

Chunking divides scenarios into smaller Backstop child executions, limiting resource accumulation. A run ID allows test chunks to merge into one visual report. Resume checks expected reference filenames and retries missing captures.

Retries apply to selected transient operational failures such as browser launch/navigation/process errors. A known screenshot mismatch is a quality finding, not a reason to retry until it disappears. `MAX_RETRYABLE_ATTEMPTS` and chunk sizes are clamped; increasing concurrency can make an overloaded machine less reliable rather than faster.

### Logging and cleanup

The logger provides levels and color through Chalk; the server adds run logs and live streaming. Runtime-handler also writes a debug log. Cleanup attempts to stop automation browser processes and remove temporary profiles. Broad name/command-line matching in cleanup should be reviewed carefully before assuming only this run’s processes can be affected.

## 24. Debugging and making changes

### First diagnose the correct layer

For a run that never starts: inspect browser validation, `/api/run` response, and console errors. For a run that starts but produces nothing: inspect the run log and generated configs. For a bad screenshot: inspect target URL, viewport, hooks, gate state, font/stability warnings, and the image itself. For wrong report counts: inspect raw collector JSON before changing HTML rendering.

Use DevTools **Network** for request bodies/status and **Console** for dashboard JavaScript errors. An issue in the dashboard console is different from an issue captured in the target website’s console report.

Useful commands, from the project root:

```sh
node --check studio/server.js
node --check studio/config-generator.js
node cli.js studio --debug
node cli.js links --debug
node cli.js images --debug
node cli.js console --debug
node cli.js audit --debug
```

`--check` checks JavaScript syntax; it does not execute an end-to-end test. The inline dashboard script must be checked as JavaScript separately; `node --check dashboard.html` is not a valid HTML/browser test.

The `backstop:*` npm scripts currently invoke default Backstop commands without the generated config filename. If the project only has `runtime-backstop.json`, use an explicit config:

```sh
npx backstop reference --config=runtime-backstop.json
npx backstop test --config=runtime-backstop.json
```

These commands need a previously generated, appropriate configuration. Approving or recapturing references changes what future tests compare against, so inspect findings first.

### Where to make a change

- New checkbox: dashboard markup/read/save/load → generator flag → runtime/server consumer → report/status.
- New cookie selector: templates/config-generator defaults and relevant handler, while respecting user overrides.
- New device: descriptor plus generator and actual context/browser wiring; a label alone is insufficient.
- New layout rule: inspector evidence/severity → reporter rendering → findings summary → deliberate fixture.
- New report: CLI/server orchestration → output paths → ready event → dashboard button → completion/summary.

Think in terms of contracts across files. Adding a control without a consumer creates a button that looks functional but does nothing.

### A practical local regression fixture

Use a local page with one known valid link, one 404 link, one missing image, an intentional `console.error`, a clipped text element, and an unnamed button. Capture a reference, then deliberately change color/text. Expected outcomes:

1. Broken-link report flags the 404 destination.
2. Image report flags the missing image.
3. Console report contains the deliberate error, not automation-tool errors.
4. Layout report identifies clipping.
5. Lighthouse flags missing accessible naming/image text as applicable.
6. Test-only catches the screenshot change.
7. The dashboard says “Issues Found” and shows appropriate reports.

Also test a clean page, each engine alone, different-site comparison, cancellation, preset cancel/confirm/load, and mobile dashboard layout. Previous fixture evidence established several core paths; it did not verify every authentication/browser/device combination.

## 25. What to say in an interview

### A 30-second explanation

“QualityLens is a local website QA orchestration tool. A browser dashboard collects URLs and check settings; a Node server generates configurations and launches automated browser work. BackstopJS handles visual comparison, Playwright supports page interaction and DOM-based collection, and Lighthouse handles performance and automated accessibility audits. My application ties those tools together with stabilization, configurable gates, local reports, and live progress.”

### A two-minute explanation

“The dashboard is a plain HTML/CSS/JavaScript page. It sends JSON to a native Node HTTP server. The server permits one active run because the generated runtime files are shared. It creates a run ID, resolves configuration, and launches BackstopJS in chunks. Before navigation we apply viewport/session setup and console listeners. After navigation we stabilize fonts, animations, lazy content, and gates, then gather link, image, console, and layout evidence. The tools write per-run artifacts and reports. SSE streams logs and report readiness back to the dashboard. We distinguish an execution failure from a completed run with quality findings.”

Use “I” only for work you actually understand and contributed to. The architecture is yours to explain; you should not claim to have authored the underlying libraries or every algorithm.

### Questions and strong answers

**Why combine tools instead of building every engine?** Specialist libraries already implement difficult browser and audit behavior. The value is coordinated workflows, consistent configuration, stabilization, contextual reports, and a lower setup burden. The tradeoff is version/API coupling.

**Why use child processes?** Isolation, streamed logs, controlled environment, and cleanup after a run. Costs include startup time, shared-file contracts, and cancellation complexity.

**Why two configs?** Backstop needs its own schema; runtime helpers need application flags and paths. Separating them avoids stuffing custom behavior into an unrelated engine schema.

**Why not compare screenshots immediately after navigation?** DOM readiness does not imply final rendering. Fonts, lazy content, banners, and animation can create false differences.

**How do you know a link is broken?** Combine browser/session evidence with HTTP/network results and classifications. A blocked request is not automatically a broken public destination.

**How is layout inspection different from visual regression?** Visual regression needs a reference and finds changes. Geometry heuristics look for suspicious layout on the current page without a reference. Both can report false positives and require contextual review.

**What is a false positive?** A report flags something as a likely problem when it is acceptable or unrelated to the target. Examples: intentional visual updates, bot-wall responses, automation-generated exceptions, and intentional clipping.

**Does a successful run prove quality?** No. It proves certain work completed; the reports contain findings. Missing evidence, skipped/fail-open setup, and uncovered workflows still matter.

**How would you scale this?** Per-job configs and state, isolated working directories, a queue, explicit cancellation tokens, a well-defined result schema, retention policy, and resource limits. First remove mutable-global assumptions rather than simply allowing multiple Run requests.

**What are the important limitations?** Emulation is approximate; network profiles mainly add latency; touch-target checking is not implemented; authentication paths need verification; some helpers fail open. State these clearly instead of claiming production certainty.

**What did testing reveal?** Layout-only initially skipped capture; preset saving fired before confirmation; failed visual checks appeared as success; browser initialization added a console exception; profile defaults ignored explicit phone selection. End-to-end fixtures exposed those integration defects and supported targeted fixes.

## 26. Exercises and answer checks

### Exercise 1: explain a URL parser

For the `parseUrls` source excerpt, predict the result of:

```js
parseUrls(' https://example.com/ \ninvalid\nhttp://localhost:8000/ ');
```

**Answer check:** two trimmed HTTP(S) strings remain; `invalid` is removed. The function has not contacted either server.

### Exercise 2: defaults

Predict `false !== false`, `undefined !== false`, `0 || 1500`, and `0 ?? 1500`.

**Answer check:** `false`, `true`, `1500`, and `0`. Explain why this matters for optional collector flags and delay controls.

### Exercise 3: page execution

Write a Playwright snippet that counts target-page images and returns the count to Node.

```js
// Learning answer
const count = await page.evaluate(() => document.querySelectorAll('img').length);
console.log(count);
```

**Answer check:** DOM query runs in the tested page; `console.log` runs in Node. This assumes `page` is already created and navigated.

### Exercise 4: prove a visual regression

Capture a local-page reference. Change its heading. Run Test Only. Inspect the failed case. Then explain why reference-and-test may not detect the earlier change against an older baseline.

**Answer check:** Test Only preserves the comparison target; rebuilding reference replaces it with the current appearance.

### Exercise 5: trace a broken image

Follow a missing `<img>` URL through `collector.js`, runtime enrichment, image-data JSON, `cli.js images`, and the HTML report. Explain the difference between HTTP failure and zero natural dimensions.

**Answer check:** the report is a later presentation step; raw browser evidence originates in collection. HTTP status alone cannot describe decoded/rendered dimensions.

### Exercise 6: add a field properly

In a copy, add a simple report label input. Make it appear in the payload, saved preset, loaded form, generated runtime config, and one report subtitle.

**Answer check:** show the value at every boundary. Changing only HTML is incomplete.

### Exercise 7: concurrency and promises

Explain why `urls.forEach(async url => await check(url))` does not wait for all checks. Rewrite as a sequential loop, then a bounded worker design.

**Answer check:** `forEach` discards returned promises; a loop awaits each, while workers each await one task at a time and `Promise.all(workers)` awaits the worker set.

### Exercise 8: evidence-driven claims

Find the network function. Point to the line that applies latency. Then look for code that enforces `downloadThroughput`. Find the touch-target counter. State what is implemented and what is only metadata/comment text.

**Answer check:** latency routing is implemented; bandwidth enforcement is absent; `totalTouchViolations` is zero in current layout summary.

### Exercise 9: explain a failure without guessing

Run against an unreachable local port in a disposable configuration. Locate the first actionable error, API state, raw capture/report evidence, and dashboard result. Distinguish navigation failure from visual mismatch.

**Answer check:** give observed messages and their layer. Do not invent a CSS root cause for a page that never loaded.

### Exercise 10: interview rehearsal

Without opening the guide, draw all three JavaScript environments. Explain `await`, `page.evaluate`, the two JSON files, a collector, a reporter, and why `done` is not equivalent to “no bugs.”

**Answer check:** if you can trace a value through these layers and name a limitation, you understand the architecture better than someone who only memorizes dependency names.

## 27. Current limitations and accurate claims

These notes are based on the reviewed code; they distinguish recent tested corrections from additional source-supported caveats. They are not a claim that every caveat has been reproduced in a live browser.

**Verified corrections:** layout-only capture/report generation, confirmation-only preset writes, issue-aware completed status, explicit Phone viewport at 390×844 under Minimal profile, corrected console exit/result wording, and removal of the reproduced `webdriver` exception from visual console results.

**Source-supported caveats to understand:**

- Reference-and-test rebuilds references; its “only if missing” description does not match the server.
- Presets do not save every field; the dashboard delay fallback replaces zero with 1500.
- Network profile bandwidth numbers are not enforced and interception starts after initial navigation.
- Device labels and flags do not prove WebKit or all physical-device conditions are used.
- No repository benchmark substantiates the “97%” emulation claim.
- Layout touch-target detection is absent; issue/candidate caps and visibility filters limit coverage.
- Stability uses encoded-byte sampling in a small region; DOM-quiet returns true after its cap.
- Some font/lazy settings appear configurable in server metadata without equivalent helper consumption.
- Basic Auth and session-context behavior need dedicated tests; credentials can be read from a fallback file, and session cookies are persisted.
- Lighthouse arrays are not consistently represented in summary aggregation, and per-page audit errors do not automatically become a strong release-failure signal.
- Baseline status can be affected by hyphen/underscore slug mismatches.
- Two sitemap fetch implementations complicate which code is active.
- The dashboard sitemap fetch passes extension exclusions to a local function that does not consume them; upload parsing follows a different path.
- Cancellation and staging do not guarantee transaction-like rollback.
- The localhost URL printed by the server does not itself prove the HTTP listener is restricted to loopback; `server.listen(PORT)` does not specify a host.
- The app is intended for trusted local use, not an authenticated multi-user hosting service. Preset HTML, path validation, request bounds, and secret handling need separate hardening before any such deployment.

A strong interview answer is: “I know what this version verifies, what it approximates, and which improvements I would implement next.”

## 28. Glossary and further reading

- **API:** a contract for calling a function/library/service.
- **Argument / parameter:** supplied call value / named input in a definition.
- **Artifact:** generated evidence such as JSON, screenshot, or report.
- **Baseline:** stored reference used for comparison.
- **Callback:** function supplied to run later or for each item.
- **CDP:** Chrome DevTools Protocol, used to control/connect to Chromium debugging.
- **Child process:** separate program started by another process.
- **Closure:** function retaining access to its enclosing scope.
- **Collector:** gathers raw evidence; **reporter:** presents processed evidence.
- **Context:** browser session boundary for cookies/settings.
- **DOM:** browser element tree.
- **Environment variable:** process setting such as `STUDIO_PORT`.
- **Event:** notification that something happened.
- **Fail-open:** continue despite a setup/helper failure; inspect the evidence implications.
- **Fixture:** controlled test input/page with known expected behavior.
- **HTTP:** protocol for requests and responses.
- **Idempotent:** repeating an operation has the same intended effect as performing it once.
- **JSON:** text format for structured data.
- **Latency / throughput:** delay before/around transfer / transfer rate.
- **Module:** file/unit with exported functionality.
- **Origin:** scheme + hostname + port; **hostname:** domain portion; **path:** resource location.
- **Promise:** asynchronous result that can fulfill or reject.
- **Regression:** behavior that becomes incorrect after a change.
- **Scenario:** configured page/capture case.
- **Selector:** expression identifying DOM elements.
- **Session cookie:** browser state that may represent authenticated access.
- **Slug:** normalized identifier used in filenames/paths.
- **SSE:** one-way server event stream to a browser.
- **Stabilization:** reduce timing-driven changes before evidence capture.
- **Viewport:** browser content-area dimensions.

For general learning, use the documentation alongside the source rather than replacing source reading with documentation:

- [MDN JavaScript Guide](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide): language foundations.
- [MDN: Using promises](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises): async composition and error handling.
- [Node.js API documentation](https://nodejs.org/api/): filesystem, paths, HTTP, and child processes.
- [Playwright: Evaluating JavaScript](https://playwright.dev/docs/evaluating): Node/page execution boundaries.
- [Playwright: Browser contexts](https://playwright.dev/docs/browser-contexts): session isolation.
- [Playwright: Emulation](https://playwright.dev/docs/emulation): device and browser settings.
- [BackstopJS repository/documentation](https://github.com/garris/BackstopJS): scenario configuration, hooks, references, tests, approval.
- [Lighthouse overview](https://developer.chrome.com/docs/lighthouse/overview): categories and execution approaches.
- [dotenv repository](https://github.com/motdotla/dotenv): `.env` loading.
- [Chalk repository](https://github.com/chalk/chalk): terminal coloring.

Your final study milestone: choose any reported issue and trace it backward from the HTML report to JSON, collector, tested page, run config, server branch, and dashboard selection. Then trace the same path forward. That is end-to-end understanding of QualityLens.
