const DEFAULT_ICON = {
  16: "icons/icon16.png",
  48: "icons/icon48.png",
  128: "icons/icon128.png",
};

function updateIcon(engine, tabId) {
  const details = tabId != null ? { path: DEFAULT_ICON, tabId } : { path: DEFAULT_ICON };
  chrome.action.setIcon(details).catch(() => {});

  const title =
    engine === "video"
      ? "holDOM — Video Player"
      : engine === "retro"
      ? "holDOM — Retro ROM"
      : "holDOM — Every website is a screen.";
  const titleDetails = tabId != null ? { title, tabId } : { title };
  chrome.action.setTitle(titleDetails).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.action !== "setIcon") return;
  const tabId = msg.tabId ?? sender.tab?.id;
  updateIcon(msg.engine, tabId);
  sendResponse({ ok: true });
});
