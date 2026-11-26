"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const selected = new Set();
  const reviews = new Map();
  const reviewKey = (p) =>
    `${p.fileName}:${p.review?.testHash}:${p.review?.referenceHash}`;
  const decision = (p) =>
    reviews.get(reviewKey(p)) || { state: "unreviewed", notes: "" };
  const storageKey = () => `qualitylens-review:${data.id}:${data.runId}`;
  const viewFields = [
    "search",
    "status",
    "browser",
    "review-filter",
    "mode",
    "zoom",
    "blend",
  ];
  let restoringView = false;
  function rememberView(push = false) {
    if (!data || restoringView) return;
    const view = {
      snapshot: data.tests[active]?.pair.fileName,
      imageKey: active >= 0 ? reviewKey(data.tests[active].pair) : null,
      listScroll: $("snapshots").scrollTop,
      mainScroll: $("workspace").scrollTop,
    };
    for (const id of viewFields) view[id] = $(id).value;
    try {
      localStorage.setItem(storageKey() + ":view", JSON.stringify(view));
    } catch {
      /* URL retains navigation. */
    }
    const url = new URL(location.href);
    for (const id of [...viewFields, "snapshot"])
      if (view[id] !== undefined) url.searchParams.set("ql-" + id, view[id]);
    if (url.href !== location.href)
      history[push ? "pushState" : "replaceState"](null, "", url);
  }
  function restoreView() {
    let view = {};
    try {
      view = JSON.parse(localStorage.getItem(storageKey() + ":view") || "{}");
    } catch {
      /* No saved context. */
    }
    const params = new URL(location.href).searchParams;
    for (const id of [...viewFields, "snapshot"])
      if (params.has("ql-" + id)) view[id] = params.get("ql-" + id);
    for (const id of viewFields) {
      if (view[id] === undefined) continue;
      const input = $(id);
      if (
        input.tagName === "SELECT" &&
        ![...input.options].some((option) => option.value === view[id])
      )
        continue;
      input.value = String(view[id]);
    }
    const index = data.tests.findIndex(
      (t) => t.pair.fileName === view.snapshot,
    );
    if (
      index >= 0 &&
      (!view.imageKey ||
        view.imageKey === reviewKey(data.tests[index].pair) ||
        params.has("ql-snapshot"))
    )
      active = index;
    return view;
  }
  function saveReview(state) {
    const p = data.tests[active].pair;
    reviews.set(reviewKey(p), { state, notes: $("review-notes").value });
    selected.clear();
    data.tests.forEach(({ pair }) => {
      if (decision(pair).state === "approved") selected.add(pair.fileName);
    });
    text("selected-count", selected.size);
    $("export").disabled = !selected.size;
    try {
      localStorage.setItem(storageKey(), JSON.stringify([...reviews]));
    } catch {
      text(
        "notice",
        "Browser storage unavailable. Keep this report open until you export your review.",
      );
    }
  }
  let data,
    visible = [],
    active = 0;
  const text = (id, value) => {
    $(id).textContent = value;
  };
  const imageURL = (value) =>
    typeof value === "string" &&
    /^assets\/[a-f0-9]{64}\.(png|jpe?g)$/i.test(value)
      ? value
      : null;
  const format = (value, suffix = "") =>
    Number.isFinite(Number(value)) ? Number(value).toFixed(3) + suffix : "—";
  window.report = (payload) => {
    data = payload;
    try {
      for (const [key, value] of JSON.parse(
        localStorage.getItem(storageKey()) || "[]",
      )) {
        if (["approved", "bug", "unreviewed"].includes(value?.state))
          reviews.set(key, value);
      }
    } catch {
      /* Review remains usable when browser storage is unavailable. */
    }
    data.tests.forEach(({ pair }) => {
      if (decision(pair).state === "approved") selected.add(pair.fileName);
    });
    text("selected-count", selected.size);
    $("export").disabled = !selected.size;
    text(
      "run-title",
      `${data.id || "Visual tests"} · ${new Date(data.createdAt).toLocaleString()}`,
    );
    text("total", data.tests.length);
    text("passed", data.tests.filter((t) => t.status === "pass").length);
    text("failed", data.tests.filter((t) => t.status !== "pass").length);
    [...new Set(data.tests.map((t) => t.pair.browser || "chromium"))].forEach(
      (b) => $("browser").add(new Option(b, b)),
    );
    for (const h of data.history || []) {
      const a = document.createElement("a");
      if (/^[.\/a-zA-Z0-9_%-]+\/index\.html$/.test(h.url)) {
        a.href = h.url;
        a.textContent = `${new Date(h.createdAt).toLocaleString()} · ${h.failed} need review / ${h.passed + h.failed}`;
        $("history").append(a);
      }
    }
    if (!$("history").children.length)
      $("history").textContent = "This is the first recorded run.";
    restoringView = true;
    const savedView = restoreView();
    filter();
    $("snapshots").scrollTop = Number(savedView.listScroll) || 0;
    $("workspace").scrollTop = Number(savedView.mainScroll) || 0;
    restoringView = false;
    rememberView();
    if (
      location.protocol !== "file:" &&
      location.pathname.startsWith("/backstop_data/")
    ) {
      $("back-results").hidden = false;
      $("back-results").href = "/#visual-results";
    }
  };
  function filter(remember = true) {
    const listScroll = $("snapshots").scrollTop;
    const query = $("search").value.toLowerCase();
    visible = data.tests
      .map((t, i) => ({ ...t, index: i }))
      .filter(
        (t) =>
          ($("status").value === "all" || t.status === $("status").value) &&
          ($("review-filter").value === "all" ||
            decision(t.pair).state === $("review-filter").value) &&
          ($("browser").value === "all" ||
            (t.pair.browser || "chromium") === $("browser").value) &&
          `${t.pair.label} ${t.pair.viewportLabel} ${t.pair.browser} ${t.pair.selector}`
            .toLowerCase()
            .includes(query),
      );
    if (!visible.some((t) => t.index === active))
      active = visible[0]?.index ?? -1;
    text("count", `${visible.length} of ${data.tests.length} snapshots`);
    $("snapshots").replaceChildren();
    visible.forEach((t) => {
      const b = document.createElement("button");
      b.className = "snapshot" + (t.index === active ? " active" : "");
      b.setAttribute("aria-pressed", String(t.index === active));
      const title = document.createElement("strong");
      title.textContent = t.pair.label;
      const sub = document.createElement("small");
      sub.textContent = `${t.pair.viewportLabel} · ${t.pair.browser || "chromium"}`;
      const badge = document.createElement("span");
      badge.className = "badge review-" + decision(t.pair).state;
      badge.textContent = t.pair.error
        ? "Capture / comparison error"
        : t.status === "pass"
          ? "Passed"
          : "Needs review";
      badge.textContent =
        decision(t.pair).state === "bug"
          ? "Bug"
          : decision(t.pair).state === "approved"
            ? "Approved"
            : "Not reviewed";
      sub.textContent += t.pair.error
        ? " · Capture error"
        : t.status === "pass"
          ? " · Within tolerance"
          : " · Outside tolerance";
      b.append(title, sub, badge);
      b.onclick = () => {
        active = t.index;
        filter(false);
        $("workspace").scrollTop = 0;
        rememberView(true);
      };
      b.onkeydown = (e) => {
        if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
        e.preventDefault();
        const next =
          visible[
            (visible.indexOf(t) +
              (e.key === "ArrowDown" ? 1 : visible.length - 1)) %
              visible.length
          ];
        active = next.index;
        filter(false);
        $("snapshots").querySelector(".active")?.focus();
        rememberView(true);
      };
      $("snapshots").append(b);
    });
    $("snapshots").scrollTop = listScroll;
    render();
    if (remember) rememberView();
  }
  function render() {
    $("empty").hidden = active >= 0;
    $("detail").hidden = active < 0;
    if (active < 0) {
      $("empty").innerHTML =
        "<h1>No matching snapshots</h1><p>Change the search or filters to see more evidence.</p>";
      return;
    }
    const test = data.tests[active],
      p = test.pair,
      d = p.diff || {};
    const position = visible.findIndex((t) => t.index === active);
    text("snapshot-position", `${position + 1} / ${visible.length}`);
    $("previous-snapshot").disabled = position === 0;
    $("next-snapshot").disabled = position === visible.length - 1;
    text(
      "identity",
      `${p.browser || "chromium"} ${p.browserVersion || ""} · ${p.viewportLabel}`,
    );
    text("label", p.label);
    text("selector", p.selector || "Full page");
    text("error", p.error || p.engineErrorMsg || "");
    $("error").hidden = !$("error").textContent;
    $("approve").disabled =
      !!(p.engineErrorMsg || (!p.baselineMissing && p.error)) ||
      !imageURL(p.test);
    $("approve").checked = selected.has(p.fileName);
    $("review-notes").value = decision(p).notes;
    text(
      "review-state",
      {
        approved: "Approved by reviewer",
        bug: "Marked as bug",
        unreviewed: "Not reviewed",
      }[decision(p).state],
    );
    $("metrics").replaceChildren();
    for (const [name, value] of [
      ["Changed pixels", format(d.misMatchPercentage, "%")],
      ["SSIM", format(d.ssim)],
      ["Lowest local SSIM", format(d.worstTileSSIM)],
      ["Perceptual change", format(d.perceptualMismatchPercentage, "%")],
      ["Ignored pixels", d.ignoredPixels ?? 0],
    ]) {
      const box = document.createElement("div");
      box.className = "metric";
      const label = document.createElement("span");
      label.textContent = name;
      const n = document.createElement("strong");
      n.textContent = value;
      box.append(label, n);
      $("metrics").append(box);
    }
    text(
      "evidence",
      JSON.stringify(
        {
          dimensionsMatch: d.isSameDimensions,
          changedBounds: d.bounds,
          worstTileSSIM: d.worstTileSSIM,
          thresholds: d.thresholds,
          localStructurePassed: d.localStructurePassed,
          algorithm: d.algorithm || "resemble",
          capture: p.capture,
          browser: p.browser,
          browserVersion: p.browserVersion,
          analysisMs: d.analysisTime,
        },
        null,
        2,
      ),
    );
    viewer();
  }
  function viewer() {
    if (active < 0) return;
    const p = data.tests[active].pair,
      mode = $("mode").value;
    $("viewer").replaceChildren();
    $("viewer").classList.toggle("single", mode !== "split");
    $("blend-label").hidden = !["slider", "overlay"].includes(mode);
    function pane(title, url, layer) {
      const panel = document.createElement("section");
      panel.className = "pane";
      const label = document.createElement("div");
      label.className = "pane-title";
      label.textContent = title;
      const scroll = document.createElement("div");
      scroll.className = "scroll";
      scroll.tabIndex = 0;
      scroll.setAttribute("aria-label", title + " image");
      const stage = document.createElement("div");
      stage.className = "stage";
      const src = imageURL(url);
      if (src) {
        const img = new Image();
        img.alt = title;
        img.src = src;
        stage.append(img);
        img.onload = () => zoom();
        img.tabIndex = 0;
        img.setAttribute("role", "button");
        img.setAttribute("aria-label", `Open ${title} full size`);
        const open = () => {
          $("full-image").src = src;
          $("full-image").alt = title;
          $("full-image").classList.remove("fit-image");
          $("image-dialog").showModal();
        };
        img.onclick = open;
        img.onkeydown = (event) => {
          if (["Enter", " "].includes(event.key)) {
            event.preventDefault();
            open();
          }
        };
      } else {
        const note = document.createElement("p");
        note.textContent =
          title === "Baseline"
            ? "No approved baseline yet. Review the current capture."
            : "No image available. Review the execution error.";
        stage.append(note);
      }
      if (imageURL(layer)) {
        const img = new Image();
        img.alt = "Current screenshot";
        img.src = layer;
        img.className = "layer";
        stage.append(img);
        if (mode === "slider") {
          const handle = document.createElement("div");
          handle.className = "slider-handle";
          handle.setAttribute("aria-hidden", "true");
          handle.textContent = "↔";
          handle.onpointerdown = (event) => {
            event.preventDefault();
            handle.setPointerCapture(event.pointerId);
          };
          handle.onpointermove = (event) => {
            if (!handle.hasPointerCapture(event.pointerId)) return;
            const bounds = stage.getBoundingClientRect();
            $("blend").value = Math.max(
              0,
              Math.min(
                100,
                (100 * (event.clientX - bounds.left)) / bounds.width,
              ),
            );
            blend();
          };
          stage.append(handle);
        }
      }
      scroll.append(stage);
      panel.append(label, scroll);
      $("viewer").append(panel);
      return scroll;
    }
    if (mode === "split") {
      const a = pane("Baseline", p.reference),
        b = pane(
          p.engineErrorMsg ? "Capture error artifact" : "Current",
          p.test,
        );
      let syncing = false;
      for (const [from, to] of [
        [a, b],
        [b, a],
      ])
        from.onscroll = () => {
          if (syncing) return;
          syncing = true;
          to.scrollLeft = from.scrollLeft;
          to.scrollTop = from.scrollTop;
          requestAnimationFrame(() => {
            syncing = false;
          });
        };
    } else if (mode === "heatmap")
      pane("Difference intensity · grey regions are ignored", p.diffImage);
    else pane("Baseline / current", p.reference, p.test);
    zoom();
    blend();
  }
  function zoom() {
    const value = $("zoom").value;
    document.querySelectorAll(".stage").forEach((stage) => {
      const img = stage.querySelector("img");
      stage.style.width =
        value === "fit"
          ? "100%"
          : (img?.naturalWidth || 0) * Number(value) + "px";
    });
  }
  function blend() {
    const layer = document.querySelector(".layer");
    if (!layer) return;
    const amount = Number($("blend").value);
    const handle = document.querySelector(".slider-handle");
    if (handle) handle.style.left = amount + "%";
    layer.style.opacity = $("mode").value === "overlay" ? amount / 100 : 1;
    layer.style.clipPath =
      $("mode").value === "slider" ? `inset(0 ${100 - amount}% 0 0)` : "none";
  }
  for (const id of ["search", "status", "browser", "review-filter"])
    $(id).addEventListener("input", filter);
  $("mode").onchange = () => {
    viewer();
    rememberView();
  };
  for (const [id, delta] of [
    ["previous-snapshot", -1],
    ["next-snapshot", 1],
  ])
    $(id).onclick = () => {
      const next =
        visible[visible.findIndex((t) => t.index === active) + delta];
      if (next) {
        active = next.index;
        filter(false);
        $("workspace").scrollTop = 0;
        $("snapshots")
          .querySelector(".active")
          ?.scrollIntoView({ block: "nearest" });
        rememberView(true);
      }
    };
  $("zoom").onchange = () => {
    zoom();
    rememberView();
  };
  $("blend").oninput = () => {
    blend();
    rememberView();
  };
  $("snapshots").addEventListener("scroll", () => rememberView(), {
    passive: true,
  });
  $("workspace").addEventListener("scroll", () => rememberView(), {
    passive: true,
  });
  window.addEventListener("pagehide", () => rememberView());
  window.addEventListener("popstate", () => {
    restoringView = true;
    restoreView();
    filter();
    restoringView = false;
  });
  $("approve").onchange = () => {
    saveReview($("approve").checked ? "approved" : "unreviewed");
    filter();
  };
  $("mark-issue").onclick = () => {
    saveReview("bug");
    filter();
  };
  $("reset-review").onclick = () => {
    saveReview("unreviewed");
    filter();
  };
  $("review-notes").oninput = () =>
    saveReview(decision(data.tests[active].pair).state);
  $("next-review").onclick = () => {
    const ordered = [
      ...visible.filter((t) => t.index > active),
      ...visible.filter((t) => t.index <= active),
    ];
    const next = ordered.find((t) => decision(t.pair).state === "unreviewed");
    if (next) {
      active = next.index;
      filter();
      $("workspace").scrollTop = 0;
      $("snapshots")
        .querySelector(".active")
        ?.scrollIntoView({ block: "nearest" });
      rememberView(true);
    } else text("notice", "All snapshots in this filter have been reviewed.");
  };
  $("fullscreen").onclick = () => {
    $("expanded-content").append($("comparison-tools"));
    $("fullscreen-dialog").showModal();
    zoom();
  };
  $("close-fullscreen").onclick = () => $("fullscreen-dialog").close();
  $("fullscreen-dialog").onclose = () => {
    $("detail").insertBefore($("comparison-tools"), $("metrics"));
    zoom();
  };
  $("close-image").onclick = () => $("image-dialog").close();
  $("image-fit").onclick = () => $("full-image").classList.toggle("fit-image");
  $("export-report").onclick = () => {
    const bugs = data.tests.filter(
      (t) => decision(t.pair).state === "bug",
    ).length;
    text(
      "review-summary",
      `${selected.size} approved · ${bugs} bugs · ${data.tests.length - selected.size - bugs} unreviewed. Unreviewed items remain explicitly marked in the execution report.`,
    );
    $("report-dialog").showModal();
  };
  $("close-report").onclick = () => $("report-dialog").close();
  $("print-report").onclick = async () => {
    $("print-report").disabled = true;
    try {
      if (!window.qualityLensPDF)
        await new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = "pdf-export.js";
          s.onload = resolve;
          s.onerror = () =>
            reject(
              new Error(
                "PDF exporter is missing. Regenerate or refresh this report.",
              ),
            );
          document.head.append(s);
        });
      await window.qualityLensPDF({
        data,
        decision,
        bugsOnly: $("report-scope").value === "bugs",
        fullSize: $("pdf-detail").checked,
        onProgress: (value) => text("review-summary", value),
      });
      text(
        "review-summary",
        "PDF downloaded. Review decisions and screenshots are included.",
      );
    } catch (error) {
      text("review-summary", "Export failed: " + error.message);
    } finally {
      $("print-report").disabled = false;
    }
  };
  $("export").onclick = () => {
    const payload = {
      schemaVersion: 1,
      runId: data.runId,
      files: [...selected],
      images: data.tests
        .filter((t) => selected.has(t.pair.fileName))
        .map((t) => ({ fileName: t.pair.fileName, ...t.pair.review })),
      note: "Reviewed in Quality Lens visual report",
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(payload, null, 2)], {
        type: "application/json",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "qualitylens-approval.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $("approval-dialog").showModal();
  };
})();
