"use strict";
(() => {
  const script = (src) =>
    new Promise((resolve, reject) => {
      const element = document.createElement("script");
      element.src = src;
      element.onload = () => {
        element.remove();
        resolve();
      };
      element.onerror = () => {
        element.remove();
        reject(new Error("Could not load " + src));
      };
      document.head.append(element);
    });
  async function loadImage(src) {
    if (!/^assets\/[a-f0-9]{64}\.(png|jpe?g)$/i.test(src))
      throw new Error("Invalid screenshot path");
    let url, bytes;
    if (location.protocol === "file:") {
      delete window.qualityLensAssetData;
      await script(src + ".js");
      url = window.qualityLensAssetData;
      delete window.qualityLensAssetData;
      if (typeof url !== "string" || !url.startsWith("data:image/"))
        throw new Error("Screenshot data unavailable: " + src);
      bytes = Uint8Array.from(atob(url.split(",")[1]), (character) =>
        character.charCodeAt(0),
      );
    } else {
      const response = await fetch(src);
      if (!response.ok) throw new Error("Screenshot unavailable: " + src);
      bytes = new Uint8Array(await response.arrayBuffer());
      url = URL.createObjectURL(new Blob([bytes]));
    }
    const expected = src.split("/").pop().split(".")[0];
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    if (
      [...new Uint8Array(digest)]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("") !== expected
    )
      throw new Error("Screenshot integrity check failed: " + src);
    const img = new Image();
    img.src = url;
    try {
      await img.decode();
      return { img, bytes, format: /\.png$/i.test(src) ? "PNG" : "JPEG" };
    } finally {
      if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
    }
  }
  window.qualityLensPDF = async ({
    data,
    decision,
    bugsOnly,
    fullSize,
    onProgress,
  }) => {
    // Freeze the review so a long export cannot mix decisions from different moments.
    const snapshot = JSON.parse(JSON.stringify(data));
    const decisions = new Map(
      snapshot.tests.map((t) => [t.pair.fileName, { ...decision(t.pair) }]),
    );
    data = snapshot;
    decision = (p) => decisions.get(p.fileName);
    const tests = data.tests.filter(
      (t) => !bugsOnly || decision(t.pair).state === "bug",
    );
    if (!tests.length)
      throw new Error("Mark at least one snapshot as a bug first.");
    if (!window.jspdf) await script("jspdf.umd.min.js");
    const pdf = new window.jspdf.jsPDF({
      unit: "mm",
      format: "a4",
      compress: true,
    });
    let y = 18;
    const line = (value, size = 10) => {
      pdf.setFontSize(size);
      for (const row of pdf.splitTextToSize(String(value), 180)) {
        if (y > 275) {
          pdf.addPage();
          y = 18;
        }
        pdf.text(row, 15, y);
        y += size * 0.45 + 2;
      }
    };
    const page = () => {
      pdf.addPage();
      y = 18;
    };
    const counts = { approved: 0, bug: 0, unreviewed: 0 };
    const errors = data.tests.filter(
      (t) => t.pair.engineErrorMsg || (t.pair.error && !t.pair.baselineMissing),
    ).length;
    for (const t of data.tests) counts[decision(t.pair).state]++;
    line(
      "Quality Lens | " + (bugsOnly ? "Bug report" : "Execution report"),
      20,
    );
    line(data.id || "Visual tests", 14);
    line("Run: " + data.runId);
    line("Captured: " + data.createdAt);
    line("Exported: " + new Date().toISOString());
    line(
      errors
        ? "Outcome: capture/comparison errors require attention"
        : counts.bug
          ? "Outcome: bugs identified"
          : counts.unreviewed
            ? "Outcome: review incomplete"
            : "Outcome: all snapshots approved",
      14,
    );
    line(
      `${counts.approved} approved | ${counts.bug} bugs | ${counts.unreviewed} not reviewed`,
    );
    line(
      `Automated: ${data.tests.filter((t) => t.status === "pass").length} passed | ${data.tests.filter((t) => t.status !== "pass").length} differences/errors | ${errors} capture/comparison errors`,
    );
    line(
      `Scope: ${tests.length} of ${data.tests.length} snapshots. Automated results and human decisions are recorded separately. Baselines are unchanged by this export.`,
    );
    for (let index = 0; index < tests.length; index++) {
      const { pair: p, status } = tests[index],
        review = decision(p);
      onProgress(
        `Embedding screenshots: ${index + 1} / ${tests.length}. Keep this report open.`,
      );
      page();
      line(p.label, 16);
      line(
        `${p.browser || "chromium"} ${p.browserVersion || ""} | ${p.viewportLabel} | ${p.selector || "Full page"}`,
      );
      line('Source: '+(p.referenceUrl||'not recorded'),8);
      line('Compared: '+(p.url||'not recorded'),8);
      line(
        `Review: ${review.state} | Automated: ${p.error ? "capture/comparison error" : status}`,
        12,
      );
      line(review.notes || "No reviewer notes supplied.");
      if (p.error || p.engineErrorMsg)
        line("Error: " + (p.error || p.engineErrorMsg));
      if (p.engineErrorMsg)
        line(
          "The current image is an engine error artifact, not a website screenshot.",
        );
      line(
        `Changed pixels: ${p.diff?.misMatchPercentage ?? "unavailable"}% | SSIM: ${p.diff?.ssim ?? "unavailable"}`,
      );
      line("Thresholds: " + JSON.stringify(p.diff?.thresholds || {}), 8);
      line("File: " + p.fileName, 8);
      line("Baseline SHA256: " + (p.review?.referenceHash || "none"), 8);
      line("Capture SHA256: " + (p.review?.testHash || "unavailable"), 8);
      if (!p.test && !p.error && !p.engineErrorMsg)
        throw new Error(
          "Current screenshot is missing for " +
            p.fileName +
            ". Export is incomplete.",
        );
      if (!fullSize) {
        if (y > 140) {
          page();
          line(
            `${p.label} | ${p.viewportLabel} | ${p.browser || "chromium"}`,
            10,
          );
        }
        const top = y + 5;
        const rowHeight = Math.min(85, (277 - top - 28) * 0.56);
        const diffTop = top + rowHeight + 14;
        const diffHeight = Math.min(65, 277 - diffTop - 7);
        for (const [label, field, x, width, imageTop, maxHeight] of [
          ["Baseline", "reference", 15, 87, top, rowHeight],
          ["Current", "test", 108, 87, top, rowHeight],
          ["Difference", "diffImage", 15, 180, diffTop, diffHeight],
        ]) {
          pdf.setFontSize(10);
          pdf.text(
            field === "test" && p.engineErrorMsg
              ? "Capture error artifact"
              : label + " - overview",
            x,
            imageTop,
          );
          if (!p[field]) {
            if (
              field === "reference" &&
              !p.baselineMissing &&
              !p.error &&
              !p.engineErrorMsg
            )
              throw new Error(
                "Baseline screenshot is missing for " +
                  p.fileName +
                  ". Export is incomplete.",
              );
            pdf.setFontSize(8);
            pdf.text(
              field === "reference" && p.baselineMissing
                ? "Baseline not established; requires review."
                : "No image recorded; see capture details.",
              x,
              imageTop + 6,
            );
            continue;
          }
          const { img, bytes, format } = await loadImage(p[field]);
          const scale = Math.min(
            width / img.naturalWidth,
            maxHeight / img.naturalHeight,
          );
          pdf.addImage(
            bytes,
            format,
            x,
            imageTop + 6,
            img.naturalWidth * scale,
            img.naturalHeight * scale,
            undefined,
            "FAST",
          );
          img.src = "";
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        continue;
      }
      for (const [label, field] of [
        ["Baseline", "reference"],
        ["Current", "test"],
        ["Difference", "diffImage"],
      ]) {
        if (!p[field]) {
          if (
            field === "reference" &&
            !p.baselineMissing &&
            !p.error &&
            !p.engineErrorMsg
          )
            throw new Error(
              "Baseline screenshot is missing for " +
                p.fileName +
                ". Export is incomplete.",
            );
          line(
            label +
              (field === "reference" && p.baselineMissing
                ? ": baseline not established; requires review."
                : ": no image recorded; review capture details."),
          );
          continue;
        }
        const { img, bytes, format } = await loadImage(p[field]);
        {
          const sliceHeight = Math.max(
            1,
            Math.floor((img.naturalWidth * 200) / 180),
          );
          for (let top = 0; top < img.naturalHeight; top += sliceHeight) {
            page();
            line(
              `${p.label} | ${p.viewportLabel} | ${p.browser || "chromium"} | ${label}`,
              12,
            );
            line(p.fileName, 7);
            line(
              `Pixels ${top}-${Math.min(top + sliceHeight, img.naturalHeight)} of ${img.naturalHeight}`,
              8,
            );
            const canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth;
            canvas.height = Math.min(sliceHeight, img.naturalHeight - top);
            canvas
              .getContext("2d")
              .drawImage(
                img,
                0,
                top,
                canvas.width,
                canvas.height,
                0,
                0,
                canvas.width,
                canvas.height,
              );
            pdf.addImage(
              canvas.toDataURL("image/png"),
              "PNG",
              15,
              y,
              180,
              (canvas.height * 180) / canvas.width,
              undefined,
              "FAST",
            );
            canvas.width = canvas.height = 0;
          }
        }
        img.src = "";
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    const total = pdf.getNumberOfPages();
    for (let i = 1; i <= total; i++) {
      pdf.setPage(i);
      pdf.setFontSize(8);
      pdf.text(`Quality Lens | ${i} / ${total}`, 15, 289);
    }
    pdf.save(
      `qualitylens-${bugsOnly ? "bugs" : "execution"}-${data.runId}.pdf`,
    );
  };
})();
