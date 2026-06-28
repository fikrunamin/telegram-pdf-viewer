// Runs in the ISOLATED world.
// - Adds a right-click "Lihat PDF" / "Unduh" menu on PDF links and on Telegram
//   Web K document bubbles (.document.ext-pdf).
// - "Lihat" reads an already-downloaded file straight from Cache Storage, or
//   (if not cached) triggers Telegram's download once while injected.js
//   suppresses the save-to-disk and hands the bytes back here.
// - Renders the PDF in a full-screen overlay using PDF.js.
(function () {
  "use strict";

  if (!window.pdfjsLib) {
    console.error("[TPV] pdfjsLib tidak termuat.");
    return;
  }
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("pdfjs/pdf.worker.js");

  let overlay = null;
  let renderTask = null;
  let pdfDoc = null;
  let currentScale = 1.2;

  function buildOverlay(name) {
    const root = document.createElement("div");
    root.className = "tpv-overlay";
    root.innerHTML = `
      <div class="tpv-bar">
        <span class="tpv-title" title="${escapeHtml(name)}">📄 ${escapeHtml(name)}</span>
        <div class="tpv-actions">
          <button class="tpv-btn" data-act="zoom-out" title="Perkecil">−</button>
          <span class="tpv-zoom">120%</span>
          <button class="tpv-btn" data-act="zoom-in" title="Perbesar">+</button>
          <button class="tpv-btn" data-act="download" title="Unduh ke perangkat">⤓</button>
          <button class="tpv-btn tpv-close" data-act="close" title="Tutup (Esc)">✕</button>
        </div>
      </div>
      <div class="tpv-pages"></div>
    `;
    document.body.appendChild(root);

    root.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn && e.target === root) return close();
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === "close") close();
      else if (act === "zoom-in") setScale(currentScale + 0.2);
      else if (act === "zoom-out") setScale(Math.max(0.4, currentScale - 0.2));
      else if (act === "download") downloadCurrent();
    });

    return root;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  let lastBytes = null;
  let lastName = "document.pdf";

  function downloadCurrent() {
    if (!lastBytes) return;
    const blob = new Blob([lastBytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = lastName;
    // Use the original native click so injected.js's patch is bypassed.
    HTMLAnchorElement.prototype.click.call(a);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function setScale(scale) {
    currentScale = scale;
    if (overlay) overlay.querySelector(".tpv-zoom").textContent = Math.round(scale * 100) + "%";
    if (pdfDoc) renderAllPages();
  }

  async function renderAllPages() {
    const container = overlay.querySelector(".tpv-pages");
    container.innerHTML = "";
    const dpr = window.devicePixelRatio || 1;
    for (let n = 1; n <= pdfDoc.numPages; n++) {
      const page = await pdfDoc.getPage(n);
      const viewport = page.getViewport({ scale: currentScale });
      const canvas = document.createElement("canvas");
      canvas.className = "tpv-page";
      canvas.width = Math.floor(viewport.width * dpr);
      canvas.height = Math.floor(viewport.height * dpr);
      canvas.style.width = viewport.width + "px";
      canvas.style.height = viewport.height + "px";
      container.appendChild(canvas);
      const ctx = canvas.getContext("2d");
      ctx.scale(dpr, dpr);
      await page.render({ canvasContext: ctx, viewport }).promise;
    }
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function openLoading(name) {
    if (overlay) close();
    overlay = buildOverlay(name);
    currentScale = 1.2;
    overlay.querySelector(".tpv-pages").innerHTML =
      '<div class="tpv-loading">Mengunduh PDF…</div>';
  }

  function openFromUrl(url, name) {
    openLoading(name);
    chrome.runtime.sendMessage({ type: "TPV_FETCH_PDF", url }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        const reason =
          (chrome.runtime.lastError && chrome.runtime.lastError.message) ||
          (resp && resp.error) ||
          "tidak diketahui";
        console.warn("[TPV] gagal fetch link PDF (" + reason + "), buka tab baru.");
        if (overlay) close();
        window.open(url, "_blank", "noopener");
        return;
      }
      const bytes = b64ToBytes(resp.b64);
      renderBytes(bytes.buffer, name);
    });
  }

  async function renderBytes(buffer, name) {
    lastBytes = new Uint8Array(buffer.slice(0));
    lastName = name;
    if (!overlay) overlay = buildOverlay(name);
    try {
      pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
      await renderAllPages();
    } catch (err) {
      console.error("[TPV] gagal render PDF:", err);
      if (overlay)
        overlay.querySelector(".tpv-pages").innerHTML =
          '<div class="tpv-loading">Gagal menampilkan PDF.</div>';
    }
  }

  function open(buffer, name) {
    openLoading(name);
    overlay.querySelector(".tpv-pages").innerHTML =
      '<div class="tpv-loading">Memuat PDF…</div>';
    return renderBytes(buffer, name);
  }

  function close() {
    if (renderTask) try { renderTask.cancel(); } catch (e) {}
    if (pdfDoc) try { pdfDoc.destroy(); } catch (e) {}
    pdfDoc = null;
    if (overlay) overlay.remove();
    overlay = null;
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && overlay) {
      e.stopPropagation();
      close();
    }
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.source !== "TPV") return;
    if (d.type === "OPEN_PDF") {
      clearTimeout(viewTimer);
      open(d.buffer, d.name);
    } else if (d.type === "VIEW_FAILED") {
      clearTimeout(viewTimer);
      showError("Gagal memuat PDF.");
    }
  });

  // ---------------------------------------------------------------------------
  // Right-click "Lihat PDF" context menu
  // ---------------------------------------------------------------------------
  let menuEl = null;
  let viewTimer = 0;

  function showError(msg) {
    if (overlay)
      overlay.querySelector(".tpv-pages").innerHTML =
        '<div class="tpv-loading">' + escapeHtml(msg) + "</div>";
  }

  // Find the PDF the user right-clicked: an external .pdf link, or a Telegram
  // Web K document bubble (.document.ext-pdf).
  function findPdfTarget(el) {
    if (!el || !el.closest) return null;

    const link = el.closest("a[href]");
    if (link) {
      try {
        const u = new URL(link.href, location.href);
        if (/^https?:$/.test(u.protocol) && /\.pdf$/i.test(u.pathname)) {
          const name =
            decodeURIComponent(u.pathname.split("/").pop() || "") || "document.pdf";
          return { kind: "link", url: link.href, name };
        }
      } catch (e) {}
    }

    const doc = el.closest(".document.ext-pdf");
    if (doc) {
      const nameEl = doc.querySelector(".document-name");
      const name = (nameEl && nameEl.textContent.trim()) || "document.pdf";
      return { kind: "doc", el: doc, docId: doc.dataset.docId, name };
    }
    return null;
  }

  async function readFromCache(docId) {
    if (!docId || !("caches" in window)) return null;
    try {
      const cache = await caches.open("cachedFiles");
      const resp = await cache.match("https://web.telegram.org/document_" + docId);
      if (resp) return await resp.arrayBuffer();
    } catch (e) {
      console.warn("[TPV] gagal baca cache:", e);
    }
    return null;
  }

  async function viewTarget(t) {
    if (t.kind === "link") {
      openFromUrl(t.url, t.name);
      return;
    }
    // Telegram document: try the local cache first (no re-download).
    openLoading(t.name);
    const cached = await readFromCache(t.docId);
    if (cached) {
      renderBytes(cached, t.name);
      return;
    }
    // Not cached yet: ask injected.js to suppress the next save, then trigger
    // Telegram's own download so the bytes flow back to us via OPEN_PDF.
    window.postMessage(
      { source: "TPV", type: "VIEW_MODE_ON", name: t.name },
      location.origin
    );
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      if (overlay && overlay.querySelector(".tpv-loading"))
        showError("Gagal memuat PDF (timeout).");
    }, 90000);
    triggerTelegramDownload(t.el);
  }

  function triggerTelegramDownload(docEl) {
    // Click the inner clickable area to start Telegram's download flow.
    const clickable =
      docEl.querySelector(".document-ico, .document-download, .preloader-container") ||
      docEl;
    clickable.click();
  }

  function downloadTarget(t) {
    if (t.kind === "link") {
      const a = document.createElement("a");
      a.href = t.url;
      a.download = t.name || "";
      a.click(); // isolated-world anchor: unpatched, normal save
    } else {
      triggerTelegramDownload(t.el); // normal Telegram save (not in view mode)
    }
  }

  function closeMenu() {
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
      document.removeEventListener("click", closeMenu, true);
      document.removeEventListener("scroll", closeMenu, true);
    }
  }

  function showMenu(x, y, target) {
    closeMenu();
    menuEl = document.createElement("div");
    menuEl.className = "tpv-menu";
    menuEl.innerHTML =
      '<button class="tpv-menu-item" data-act="view">👁️ Lihat PDF</button>' +
      '<button class="tpv-menu-item" data-act="download">⤓ Unduh</button>';
    document.body.appendChild(menuEl);

    const rect = menuEl.getBoundingClientRect();
    menuEl.style.left = Math.min(x, window.innerWidth - rect.width - 8) + "px";
    menuEl.style.top = Math.min(y, window.innerHeight - rect.height - 8) + "px";

    menuEl.addEventListener("click", (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const act = b.dataset.act;
      closeMenu();
      if (act === "view") viewTarget(target);
      else downloadTarget(target);
    });

    setTimeout(() => {
      document.addEventListener("click", closeMenu, true);
      document.addEventListener("scroll", closeMenu, true);
    }, 0);
  }

  document.addEventListener(
    "contextmenu",
    (e) => {
      const target = findPdfTarget(e.target);
      if (!target) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      showMenu(e.clientX, e.clientY, target);
    },
    true
  );

  console.log("[TPV] Telegram Inline PDF Viewer aktif.");
})();
