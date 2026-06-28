// Runs in the page's MAIN world (document_start).
//
// Left-clicks are left untouched (normal Telegram behaviour). Viewing is opt-in
// via the right-click "Lihat PDF" menu built by content.js. When the user picks
// "Lihat" on a file that is not cached yet, content.js puts us in VIEW MODE and
// triggers Telegram's own download; we then:
//   - capture the PDF Blob at URL.createObjectURL time (so we keep the bytes even
//     after Telegram calls URL.revokeObjectURL), and
//   - suppress that one download-to-disk anchor click,
// then post the bytes to content.js for inline rendering.
(function () {
  "use strict";

  // blob: URL -> Blob, populated by the createObjectURL hook below.
  const pdfBlobs = new Map();

  // One-shot flag set by content.js right before it triggers a view download.
  let viewMode = false;
  let viewModeTimer = 0;

  const isPdf = (name, href) => {
    if (name && /\.pdf$/i.test(name.trim())) return true;
    if (href && /\.pdf(\?|#|$)/i.test(href)) return true;
    return false;
  };

  const postBuffer = (buf, name) => {
    window.postMessage(
      { source: "TPV", type: "OPEN_PDF", name: name || "document.pdf", buffer: buf },
      window.location.origin,
      [buf]
    );
  };

  const sendBlobToViewer = (blob, name) => {
    blob
      .arrayBuffer()
      .then((buf) => postBuffer(buf, name))
      .catch((err) => console.warn("[TPV] gagal membaca blob PDF:", err));
  };

  const sendUrlToViewer = (href, name) => {
    fetch(href)
      .then((r) => r.arrayBuffer())
      .then((buf) => postBuffer(buf, name))
      .catch((err) => {
        console.warn("[TPV] gagal membaca PDF:", err);
        window.postMessage(
          { source: "TPV", type: "VIEW_FAILED", name },
          window.location.origin
        );
      });
  };

  const handleBlobPdf = (href, name) => {
    const blob = pdfBlobs.get(href);
    if (blob) sendBlobToViewer(blob, name);
    else sendUrlToViewer(href, name);
  };

  // ---- Hook 1: capture blobs at creation (Option A) ----
  // Store every Blob by url (Web Z / version A doesn't always tag the blob with
  // type "application/pdf"). We only ever consume the ones whose download anchor
  // is a .pdf, and entries are dropped on revoke, so this stays cheap.
  const origCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function (obj) {
    const url = origCreate(obj);
    try {
      if (obj instanceof Blob) pdfBlobs.set(url, obj);
    } catch (e) {}
    return url;
  };

  const origRevoke = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = function (url) {
    pdfBlobs.delete(url); // any in-flight read already holds the Blob ref
    return origRevoke(url);
  };

  // ---- Hook 2: suppress the download-to-disc anchor, but ONLY in view mode ----
  const originalClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    try {
      const name = this.getAttribute("download");
      const href = this.href;
      if (viewMode && this.hasAttribute("download") && href && isPdf(name, href)) {
        viewMode = false;
        clearTimeout(viewModeTimer);
        handleBlobPdf(href, name);
        return; // suppress on-disk download for this view
      }
    } catch (e) {}
    return originalClick.apply(this, arguments);
  };

  // ---- Control channel from content.js (ISOLATED world) ----
  window.addEventListener("message", function (e) {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.source !== "TPV") return;
    if (d.type === "VIEW_MODE_ON") {
      viewMode = true;
      clearTimeout(viewModeTimer);
      // Auto-clear so a failed/cancelled download never leaves us hijacking.
      viewModeTimer = setTimeout(() => {
        viewMode = false;
      }, 90000);
    }
  });
})();
