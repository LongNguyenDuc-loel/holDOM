const DEFAULT_SETTINGS = HolDOMUI.defaults;
const S = HolDOMStrings.COPY;
HolDOMStrings.apply(document);
const LOCAL_SETTINGS_KEY = "holdom.settings.v1";

function readLocalSettings() {
  try {
    const raw = localStorage.getItem(LOCAL_SETTINGS_KEY);
    if (raw) return HolDOMUI.normalize(JSON.parse(raw));
  } catch {}
  return { ...DEFAULT_SETTINGS };
}

let settings = readLocalSettings();
let activeTabStatus = null;
let launching = false;

const errorBox = document.getElementById("errorBox");
const tabBtns = Array.from(document.querySelectorAll(".tab-btn"));
const tabPanels = {
  play: document.getElementById("tab-play"),
  display: document.getElementById("tab-display"),
  settings: document.getElementById("tab-settings"),
  history: document.getElementById("tab-history"),
};

function switchTab(name) {
  if (!tabPanels[name]) return;
  for (const btn of tabBtns) {
    btn.classList.toggle("active", btn.dataset.tab === name);
    btn.setAttribute("aria-selected", String(btn.dataset.tab === name));
    btn.tabIndex = btn.dataset.tab === name ? 0 : -1;
  }
  for (const [k, panel] of Object.entries(tabPanels)) {
    panel.classList.toggle("active", k === name);
  }
  if (name === "display") drawDisplayPreview();
  if (name === "history") HolDOMHistory.render(document.getElementById("historyList"), item => launchPicker(item.engine, item.id));
}

for (const btn of tabBtns) {
  const name = btn.dataset.tab;
  btn.id = `tab-button-${name}`;
  btn.setAttribute("role", "tab");
  btn.setAttribute("aria-controls", `tab-${name}`);
  tabPanels[name].setAttribute("role", "tabpanel");
  tabPanels[name].setAttribute("aria-labelledby", btn.id);
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  btn.addEventListener("keydown", (event) => {
    let index = tabBtns.indexOf(btn);
    if (event.key === "ArrowRight") index = (index + 1) % tabBtns.length;
    else if (event.key === "ArrowLeft") index = (index + tabBtns.length - 1) % tabBtns.length;
    else if (event.key === "Home") index = 0;
    else if (event.key === "End") index = tabBtns.length - 1;
    else return;
    event.preventDefault();
    switchTab(tabBtns[index].dataset.tab);
    tabBtns[index].focus();
  });
}
switchTab("play");
document.getElementById("gearBtn").addEventListener("click", () => switchTab("settings"));
document.getElementById("resetSettingsBtn")?.addEventListener("click", () => {
  settings = HolDOMUI.normalize({
    ...HolDOMUI.defaults,
    selectedMedia: settings.selectedMedia,
    selectedSub: settings.selectedSub,
  });
  saveSettings();
  renderSettingsUi();
});

function showError(msg) {
  errorBox.textContent = msg;
  errorBox.style.display = "block";
}

async function saveSettings() {
  try {
    localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
  try {
    if (chrome.storage?.local) {
      await chrome.storage.local.set(settings);
    }
  } catch (err) {
    console.error("[holDOM] Failed to save settings:", err);
  }
}

function renderMediaSelection() {
  document.querySelectorAll(".media-card, .retro-tile").forEach((el) => {
    const isMatch =
      el.dataset.media === settings.selectedMedia &&
      (!el.dataset.sub || el.dataset.sub === settings.selectedSub);
    el.classList.toggle("selected", isMatch);
    el.setAttribute("aria-pressed", String(isMatch));
  });
  const media = settings.selectedMedia;
  document.getElementById("mediaHint").textContent = media === "retro"
    ? S.play.hintRetro
    : media === "wad"
    ? S.play.hintWad
    : media === "video"
    ? S.play.hintVideo
    : S.play.hintDoom;
  const hasActiveScreen = activeTabStatus?.mode === "running";
  document.getElementById("startLabel").textContent = hasActiveScreen
    ? (media === "doom" ? S.play.ctaReusePlay : S.play.ctaReuseFile)
    : (media === "doom" ? S.play.ctaPickPlay : S.play.ctaPickFile);
}

document.querySelectorAll(".media-card").forEach((card) => {
  card.addEventListener("click", () => {
    settings.selectedMedia = card.dataset.media;
    settings.selectedSub = null;
    renderMediaSelection();
    saveSettings();
  });
});

document.querySelectorAll(".retro-tile").forEach((tile) => {
  tile.addEventListener("click", () => {
    settings.selectedMedia = tile.dataset.media || "retro";
    settings.selectedSub = tile.dataset.sub;
    renderMediaSelection();
    saveSettings();
  });
});

// The popup and player use the same settings component and definitions.
HolDOMUI.installStyles();
function updateSettings(patch) {
  settings = HolDOMUI.normalize({ ...settings, ...patch });
  saveSettings();
  renderSettingsUi();
}
const syncDisplaySettings = HolDOMUI.mountSettings(document.getElementById("displaySettings"), ["display"], () => settings, updateSettings);
const syncSessionSettings = HolDOMUI.mountSettings(document.getElementById("sessionSettings"), ["session"], () => settings, updateSettings);
function renderSettingsUi() {
  syncDisplaySettings();
  syncSessionSettings();
  document.getElementById("previewBadge").textContent =
    settings.colorMode === "rgb"
      ? S.display.badgeRgb
      : settings.colorMode === "grayscale"
      ? S.display.badgeGrayscale
      : S.display.badgeNative;
  const overlayEl = document.getElementById("previewTextOverlay");
  overlayEl.style.display = settings.preserveContent ? "block" : "none";
  if (settings.preserveContent && settings.adaptiveContrast && settings.displayOpacity >= 40) {
    const isLightBg = settings.colorMode === "grayscale" && settings.displayOpacity >= 70;
    overlayEl.style.color = isLightBg ? "#09090b" : "#ffffff";
    overlayEl.style.textShadow = isLightBg
      ? "0 1px 2px rgba(255, 255, 255, 0.85)"
      : "0 1px 3px rgba(0, 0, 0, 0.95), 0 0 6px rgba(0, 0, 0, 0.8)";
  } else {
    overlayEl.style.color = "";
    overlayEl.style.textShadow = "";
  }
  drawDisplayPreview();
}

function drawDisplayPreview() {
  const canvas = document.getElementById("displayPreviewCanvas");
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.fillStyle = "#111114";
  ctx.fillRect(0, 0, w, h);
  ctx.save();
  ctx.globalAlpha = Math.max(0.15, Math.min(1, (settings.displayOpacity ?? 100) / 100));

  const cols = settings.hdMode ? 12 + settings.hdDensity * 6 : 12;
  const rows = settings.hdMode ? 6 + settings.hdDensity * 3 : 6;
  const gap = settings.preserveGaps ? 2 : 0;
  const cellW = w / cols;
  const cellH = h / rows;

  const cx = cols / 2;
  const cy = rows / 2;
  const radius = Math.min(cols, rows) * 0.42;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const dx = settings.maintainAspect ? (c + 0.5 - cx) * (cellW / cellH) : c + 0.5 - cx;
      const dy = r + 0.5 - cy;
      const dist = Math.hypot(dx, dy);
      const inCircle = dist <= radius;
      const diag = (c + r) % 7 === 0;

      let color = "#1b1b20";
      if (settings.colorMode === "rgb") {
        if (inCircle) color = `hsl(${Math.round((c / cols) * 180 + 20)}, 85%, 52%)`;
        else if (diag) color = "#2e1f14";
      } else if (settings.colorMode === "grayscale") {
        if (inCircle) color = "#e4e4e7";
        else if (diag) color = "#3f3f46";
      } else {
        if (inCircle) color = "#26c44b";
        else if (diag) color = "#14532d";
      }

      ctx.fillStyle = color;
      ctx.fillRect(
        Math.floor(c * cellW),
        Math.floor(r * cellH),
        Math.max(1, Math.ceil(cellW) - gap),
        Math.max(1, Math.ceil(cellH) - gap)
      );
    }
  }
  ctx.restore();
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function ensureInjected(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["strings.js", "ui.js", "content.js"],
  });
}

async function launchPicker(engine, historyId = null, forcePick = false) {
  if (launching) return;
  launching = true;
  const reuseScreen = !forcePick && activeTabStatus?.mode === "running";
  const startBtn = document.getElementById("startBtn");
  const pickBtn = document.getElementById("selectDisplayBtn");
  startBtn.disabled = pickBtn.disabled = true;
  startBtn.setAttribute("aria-busy", "true");
  document.getElementById("startLabel").textContent = reuseScreen ? S.play.ctaStarting : S.play.ctaOpeningPicker;
  errorBox.style.display = "none";
  try {
    const tab = await getActiveTab();
    if (!tab || !tab.id) {
      showError("No active tab found.");
      return;
    }
    if (
      tab.url &&
      (tab.url.startsWith("chrome://") ||
        tab.url.startsWith("edge://") ||
        tab.url.startsWith("chrome-extension://"))
    ) {
      showError("Browser internal pages cannot be injected. Open any website (or demo.html) and try again.");
      return;
    }

    await saveSettings();
    await ensureInjected(tab.id);
    chrome.runtime.sendMessage({ action: "setIcon", engine, tabId: tab.id }).catch(() => {});
    const action = reuseScreen ? "runOnCurrent" : "startPicker";
    const response = await chrome.tabs.sendMessage(tab.id, { action, engine, historyId, settings });
    if (!response?.ok) throw new Error("The page did not confirm the action. Try reloading the webpage.");
    window.close();
  } catch (err) {
    showError("Could not inject into this page: " + (err?.message || err));
  } finally {
    launching = false;
    startBtn.disabled = pickBtn.disabled = false;
    startBtn.setAttribute("aria-busy", "false");
    renderMediaSelection();
  }
}

document.getElementById("selectDisplayBtn").addEventListener("click", () => {
  launchPicker(settings.selectedMedia, null, true);
});

document.getElementById("startBtn").addEventListener("click", () => {
  launchPicker(settings.selectedMedia, null, false);
});

document.getElementById("stopBtn").addEventListener("click", async () => {
  errorBox.style.display = "none";
  try {
    const tab = await getActiveTab();
    if (!tab || !tab.id) return;
    const result = await chrome.tabs.sendMessage(tab.id, { action: "stop" });
    if (!result?.ok) throw new Error("The page did not confirm the session stopped.");
    chrome.runtime.sendMessage({ action: "setIcon", engine: "doom", tabId: tab.id }).catch(() => {});
    await refreshStatus();
  } catch (err) {
    showError("Could not stop this session. Refresh the webpage to restore it. " + (err?.message || err));
  }
});

async function refreshStatus() {
  const targetLabel = document.getElementById("targetLabel");
  const targetCount = document.getElementById("targetCount");
  const targetStatus = document.getElementById("targetStatus");
  const stopBtn = document.getElementById("stopBtn");
  stopBtn.disabled = true;
  try {
    const tab = await getActiveTab();
    if (!tab || !tab.id) return;
    const res = await chrome.tabs.sendMessage(tab.id, { action: "getStatus" });
    activeTabStatus = res;
    renderMediaSelection();
    stopBtn.disabled = !res || !["running", "picking"].includes(res.mode);
    if (res && res.mode === "running") {
      targetLabel.textContent = `${S.play.targetRunningPrefix}${res.label || "Active grid"}`;
      targetCount.textContent = `${res.pixels || 0}${S.play.targetPixelsSuffix}`;
      targetStatus.textContent = S.play.targetRunningBadge;
    } else if (res && res.mode === "picking") {
      targetLabel.textContent = S.play.targetPickingLabel;
      targetCount.textContent = S.play.targetPickingCount;
      targetStatus.textContent = S.play.targetPickingBadge;
    } else {
      targetLabel.textContent = S.play.targetDefault;
      targetCount.textContent = S.play.targetEmpty;
      targetStatus.textContent = "";
    }
  } catch {
    targetLabel.textContent = S.play.targetDefault;
    targetCount.textContent = S.play.targetReady;
    targetStatus.textContent = "";
  }
}

async function loadSettings() {
  try {
    if (chrome.storage?.local) {
      const stored = await chrome.storage.local.get(null);
      if (stored && Object.keys(stored).length > 0) {
        settings = HolDOMUI.normalize({ ...settings, ...stored });
        try {
          localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(settings));
        } catch {}
      }
    }
  } catch (err) {
    console.error("[holDOM] Failed to load settings:", err);
  }
  renderMediaSelection();
  renderSettingsUi();
}

renderMediaSelection();
renderSettingsUi();
loadSettings();
refreshStatus();

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area !== "local") return;
  const patch = {};
  let hasChange = false;
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (changes[key] && changes[key].newValue !== undefined) {
      patch[key] = changes[key].newValue;
      hasChange = true;
    }
  }
  if (!hasChange) return;
  settings = HolDOMUI.normalize({ ...settings, ...patch });
  try {
    localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(settings));
  } catch {}
  renderMediaSelection();
  renderSettingsUi();
});
