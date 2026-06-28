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
  // Telegram's page CSP (script-src 'self' 'wasm-unsafe-eval') blocks creating
  // ANY Web Worker from the page context — both blob: workers and extension-URL
  // workers throw. So we run PDF.js entirely on the main thread: pdf.worker.js
  // is loaded as a content script (see manifest), which registers
  // globalThis.pdfjsWorker.WorkerMessageHandler. PDF.js detects that and skips
  // worker creation altogether — no CSP violation.
  if (
    !(globalThis.pdfjsWorker && globalThis.pdfjsWorker.WorkerMessageHandler)
  ) {
    console.warn("[TPV] pdfjsWorker (main-thread handler) tidak termuat.");
  }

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
    return String(s).replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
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
    if (overlay)
      overlay.querySelector(".tpv-zoom").textContent =
        Math.round(scale * 100) + "%";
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
        console.warn(
          "[TPV] gagal fetch link PDF (" + reason + "), buka tab baru.",
        );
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
      pdfDoc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) })
        .promise;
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
    if (renderTask)
      try {
        renderTask.cancel();
      } catch (e) {}
    if (pdfDoc)
      try {
        pdfDoc.destroy();
      } catch (e) {}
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
  // "Lihat PDF" — added WITHOUT overriding Telegram's native right-click menu.
  //  - Attachments (Web K): inject an item into Telegram's own .btn-menu.
  //  - Links: a browser context-menu item registered by background.js, which
  //    forwards the clicked URL here (TPV_VIEW_LINK).
  // ---------------------------------------------------------------------------
  let viewTimer = 0;

  function showError(msg) {
    if (overlay)
      overlay.querySelector(".tpv-pages").innerHTML =
        '<div class="tpv-loading">' + escapeHtml(msg) + "</div>";
  }

  // The PDF document bubble that was right-clicked, if any. Supports both
  // Web K (.document.ext-pdf) and Web A / Z (.File with a .pdf title).
  function findPdfDoc(el) {
    if (!el || !el.closest) return null;

    // --- Web K ---
    const k = el.closest(".document.ext-pdf");
    if (k) {
      const nameEl = k.querySelector(".document-name");
      const name = (nameEl && nameEl.textContent.trim()) || "document.pdf";
      const clickEl =
        k.querySelector(
          ".document-ico, .document-download, .preloader-container",
        ) || k;
      return { kind: "doc", el: k, docId: k.dataset.docId, name, clickEl };
    }

    // --- Web A / Z ---
    const a = el.closest(".File");
    if (a) {
      const titleEl = a.querySelector(".file-title, .file-name");
      const name = (titleEl && titleEl.textContent.trim()) || "";
      if (/\.pdf$/i.test(name)) {
        const clickEl =
          a.querySelector(".file-icon, .action-button, [role='button']") || a;
        return { kind: "doc", el: a, docId: null, name, clickEl };
      }
    }
    return null;
  }

  async function readFromCache(docId) {
    if (!docId || !("caches" in window)) return null;
    try {
      const cache = await caches.open("cachedFiles");
      const resp = await cache.match(
        "https://web.telegram.org/document_" + docId,
      );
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
      location.origin,
    );
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      if (overlay && overlay.querySelector(".tpv-loading"))
        showError("Gagal memuat PDF (timeout).");
    }, 90000);
    (t.clickEl || t.el).click();
  }

  // ---- Inject into Telegram's own context menu (no override) ----
  let pendingDoc = null;
  let pendingAt = 0;

  document.addEventListener(
    "contextmenu",
    (e) => {
      // Just remember the target; do NOT preventDefault — let Telegram's
      // native menu open as usual.
      pendingDoc = findPdfDoc(e.target);
      pendingAt = performance.now();
    },
    true,
  );

  function closeTelegramMenu(menu) {
    try {
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          keyCode: 27,
          bubbles: true,
        }),
      );
    } catch (e) {}
    // Only force-remove Web K's plain .btn-menu. Web A/Z manages its menu node
    // through its own virtual DOM — removing it ourselves crashes its renderer.
    if (menu && menu.classList && menu.classList.contains("btn-menu")) {
      setTimeout(() => {
        if (menu.isConnected) menu.remove();
      }, 0);
    }
  }

  function injectViewItem(menu, kind) {
    if (!pendingDoc || performance.now() - pendingAt > 1500) return;
    if (menu.querySelector(".tpv-injected")) return;
    const target = pendingDoc;

    let item, container;
    if (kind === "a") {
      // Web A / Z: insert a .MenuItem into the menu's list (role=menu).
      container =
        menu.querySelector(
          "[role='menu'], .bubble.menu-container .MessageContextMenu_items.scrollable-content.custom-scroll, ul",
        ) || menu;
      item = document.createElement("div");
      item.className = "MenuItem compact tpv-injected";
      item.setAttribute("role", "menuitem");
      item.innerHTML =
        '<span class="tpv-injected-icon">👁️</span><span>Lihat PDF</span>';
    } else {
      // Web K: insert a .btn-menu-item.
      container = menu;
      item = document.createElement("div");
      item.className = "btn-menu-item rp-overflow tpv-injected";
      item.innerHTML =
        '<span class="tpv-injected-icon">👁️</span>' +
        '<span class="btn-menu-item-text">Lihat PDF</span>';
    }

    pendingDoc = null;
    item.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeTelegramMenu(menu);
        viewTarget(target);
      },
      true,
    );
    container.insertBefore(item, container.firstChild);
  }

  const menuObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== 1) continue;
        const find = (sel) =>
          node.matches && node.matches(sel)
            ? node
            : node.querySelector && node.querySelector(sel);
        const kMenu = find(".btn-menu");
        if (kMenu) {
          injectViewItem(kMenu, "k");
          continue;
        }
        const aMenu = find(".Menu");
        if (aMenu) injectViewItem(aMenu, "a");
      }
    }
  });
  menuObserver.observe(document.body, { childList: true, subtree: true });

  // ---- Links: item comes from background.js via the browser context menu ----
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "TPV_VIEW_LINK" && msg.url) {
      let name = "document.pdf";
      try {
        name =
          decodeURIComponent(
            new URL(msg.url).pathname.split("/").pop() || "",
          ) || name;
      } catch (e) {}
      viewTarget({ kind: "link", url: msg.url, name });
    }
  });

  console.log("[TPV] Telegram Inline PDF Viewer aktif.");
})();
