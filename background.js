// Service worker: fetches PDFs sent as external links.
// Cross-origin fetch must run here (not in the content script) so host_permissions
// can bypass CORS. Returns the bytes as base64 because chrome.runtime messaging
// does not preserve ArrayBuffers.
function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// Add a "Lihat PDF" item to the browser's NATIVE right-click menu for .pdf
// links on Telegram Web — this augments the native menu, it doesn't replace it.
function createMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "tpv-view-link",
      title: "👁️ Lihat PDF (inline)",
      contexts: ["link"],
      targetUrlPatterns: ["*://*/*.pdf", "*://*/*.pdf?*", "*://*/*.pdf#*"],
      documentUrlPatterns: ["https://web.telegram.org/*"],
    });
  });
}
chrome.runtime.onInstalled.addListener(createMenu);
chrome.runtime.onStartup.addListener(createMenu);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "tpv-view-link" && tab && tab.id) {
    chrome.tabs.sendMessage(tab.id, { type: "TPV_VIEW_LINK", url: info.linkUrl });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== "TPV_FETCH_PDF") return;
  fetch(msg.url, { credentials: "omit" })
    .then((r) => {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.arrayBuffer();
    })
    .then((buf) => {
      sendResponse({ ok: true, b64: bytesToBase64(new Uint8Array(buf)) });
    })
    .catch((err) => {
      sendResponse({ ok: false, error: String(err) });
    });
  return true; // keep the message channel open for the async response
});
