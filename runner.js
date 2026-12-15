HolDOMUI.installStyles();
const params = new URLSearchParams(window.location.search);
const modeParam = params.get("mode");
const engine = modeParam === "video" ? "video" : modeParam === "retro" ? "retro" : "doom";
globalThis.HolDOMStrings?.apply(document);

const DOOM_SAMPLE_W = 160;
const DOOM_SAMPLE_H = 100;

const VID_WIDTH = 96;
const VID_HEIGHT = 72;

const GB_WIDTH = 160;
const GB_HEIGHT = 144;
const GB_CPU_TICKS_PER_SEC = 4194304;
const GB_EVENT_NEW_FRAME = 1;
const GB_EVENT_UNTIL_TICKS = 4;

const NES_WIDTH = 256;
const NES_HEIGHT = 240;

const GBA_WIDTH = 240;
const GBA_HEIGHT = 160;
const GBA_SAVE_SIZE = 0x20000;

let activeDoomModule = null;
let currentWadKey = "";
let lastDoomSaveSig = "";
let currentRomKey = "";
let autoSaveTimer = null;

function flashBtn(btn, msg, ms = 1400) {
  if (!btn) return;
  const orig = btn.dataset.origLabel || btn.textContent;
  btn.dataset.origLabel = orig;
  btn.textContent = msg;
  clearTimeout(btn._flashTimer);
  btn._flashTimer = setTimeout(() => {
    btn.textContent = orig;
  }, ms);
}

function readDoomSaveFiles(doomMod) {
  if (!doomMod || !doomMod.FS) return null;
  try {
    const names = doomMod.FS.readdir("/savegames").filter((n) => n.toLowerCase().endsWith(".dsg"));
    if (!names.length) return null;
    const files = {};
    let sig = "";
    for (const n of names.sort()) {
      const data = doomMod.FS.readFile(`/savegames/${n}`);
      files[n] = new Uint8Array(data);
      const stat = doomMod.FS.stat(`/savegames/${n}`);
      sig += `${n}:${data.byteLength}:${stat.mtime?.getTime?.() || 0};`;
    }
    return { files, sig };
  } catch {
    return null;
  }
}

async function flushBatterySave(force = false) {
  try {
    if (engine === "doom" && activeDoomModule && currentWadKey) {
      const snap = readDoomSaveFiles(activeDoomModule);
      if (snap && (force || snap.sig !== lastDoomSaveSig)) {
        lastDoomSaveSig = snap.sig;
        await HolDOMHistory.saveData(`sram:${currentWadKey}`, snap.files);
        return true;
      }
      return false;
    }
    if (engine === "retro" && currentRomKey) {
      if (retroSystem === "gb" && gbModule && gbEmuPtr) {
        if (force || gbModule._emulator_was_ext_ram_updated(gbEmuPtr)) {
          const fd = gbModule._ext_ram_file_data_new();
          try {
            gbModule._emulator_write_ext_ram(gbEmuPtr, fd);
            const ptr = gbModule._get_file_data_ptr(fd);
            const size = gbModule._get_file_data_size(fd);
            if (size > 0) {
              const copy = new Uint8Array(size);
              copy.set(new Uint8Array(gbModule.HEAPU8.buffer, ptr, size));
              await HolDOMHistory.saveData(`sram:${currentRomKey}`, copy);
              return true;
            }
          } finally {
            gbModule._file_data_delete(fd);
          }
        }
      } else if (retroSystem === "gba" && window.Module && window.Module._getBuffer) {
        const dirty = typeof window.Module._updateSaveBufState === "function" ? window.Module._updateSaveBufState() : 0;
        if (force || dirty === 1) {
          const savePtr = window.Module._getBuffer(0);
          const copy = new Uint8Array(GBA_SAVE_SIZE);
          copy.set(window.Module.HEAPU8.subarray(savePtr, savePtr + GBA_SAVE_SIZE));
          await HolDOMHistory.saveData(`sram:${currentRomKey}`, copy);
          return true;
        }
      }
    }
  } catch {}
  return false;
}

function startAutoSaveLoop() {
  stopAutoSaveLoop();
  autoSaveTimer = setInterval(() => {
    if (running && !paused) flushBatterySave(false);
  }, 2500);
}

function stopAutoSaveLoop() {
  if (autoSaveTimer !== null) {
    clearInterval(autoSaveTimer);
    autoSaveTimer = null;
  }
}

async function quickSaveState(btn) {
  const R = globalThis.HolDOMStrings?.COPY?.runner;
  if (!running || !currentRomKey) {
    sendToParent({ type: "saveResult", ok: false, message: "Not running" });
    return;
  }
  try {
    if (retroSystem === "gb" && gbModule && gbEmuPtr) {
      const fd = gbModule._state_file_data_new();
      try {
        gbModule._emulator_write_state(gbEmuPtr, fd);
        const ptr = gbModule._get_file_data_ptr(fd);
        const size = gbModule._get_file_data_size(fd);
        const copy = new Uint8Array(size);
        copy.set(new Uint8Array(gbModule.HEAPU8.buffer, ptr, size));
        await HolDOMHistory.saveData(`state:${currentRomKey}`, copy);
      } finally {
        gbModule._file_data_delete(fd);
      }
      await flushBatterySave(true);
      const msg = R?.savedToast || "Saved ✓";
      flashBtn(btn, msg);
      sendToParent({ type: "saveResult", ok: true, message: msg });
    } else if (retroSystem === "nes" && nesEmu) {
      await HolDOMHistory.saveData(`state:${currentRomKey}`, nesEmu.toJSON());
      const msg = R?.savedToast || "Saved ✓";
      flashBtn(btn, msg);
      sendToParent({ type: "saveResult", ok: true, message: msg });
    } else if (retroSystem === "gba") {
      await flushBatterySave(true);
      const msg = R?.savedToast || "Saved ✓";
      flashBtn(btn, msg);
      sendToParent({ type: "saveResult", ok: true, message: msg });
    }
  } catch {
    flashBtn(btn, "Save failed");
    sendToParent({ type: "saveResult", ok: false, message: "Save failed" });
  }
}

async function quickLoadState(btn) {
  const R = globalThis.HolDOMStrings?.COPY?.runner;
  if (!running || !currentRomKey) return;
  try {
    const saved = await HolDOMHistory.loadData(`state:${currentRomKey}`);
    if (!saved) {
      flashBtn(btn, R?.noSaveToast || "No save yet");
      return;
    }
    if (retroSystem === "gb" && gbModule && gbEmuPtr && saved instanceof Uint8Array) {
      const fd = gbModule._state_file_data_new();
      try {
        const ptr = gbModule._get_file_data_ptr(fd);
        const size = gbModule._get_file_data_size(fd);
        if (saved.byteLength <= size) {
          new Uint8Array(gbModule.HEAPU8.buffer, ptr, saved.byteLength).set(saved);
          gbModule._emulator_read_state(gbEmuPtr, fd);
          gbLastSec = 0;
          flashBtn(btn, R?.loadedToast || "Loaded ✓");
        }
      } finally {
        gbModule._file_data_delete(fd);
      }
    } else if (retroSystem === "nes" && nesEmu) {
      nesEmu.fromJSON(saved);
      flashBtn(btn, R?.loadedToast || "Loaded ✓");
    }
  } catch {
    flashBtn(btn, "Load failed");
  }
}

window.addEventListener("pagehide", () => { flushBatterySave(false); });
window.addEventListener("beforeunload", () => { flushBatterySave(false); });

const DEFAULT_MAIN_CONFIG = [
  "fullscreen 0",
  "window_width 320",
  "window_height 200",
  "grabmouse 0",
  "use_mouse 0",
].join("\n");

const DEFAULT_EXTRA_CONFIG = [
  "smooth_pixel_scaling 0",
  "force_software_renderer 1",
].join("\n");

const DOOM_ACTIONS = [
  { id: "forward",     label: "Move Forward",  defaultCode: "KeyW",       target: { code: "ArrowUp",     key: "ArrowUp",    keyCode: 38 } },
  { id: "backward",    label: "Move Backward", defaultCode: "KeyS",       target: { code: "ArrowDown",   key: "ArrowDown",  keyCode: 40 } },
  { id: "strafeLeft",  label: "Strafe Left",   defaultCode: "KeyA",       target: { code: "Comma",       key: ",",          keyCode: 188 } },
  { id: "strafeRight", label: "Strafe Right",  defaultCode: "KeyD",       target: { code: "Period",      key: ".",          keyCode: 190 } },
  { id: "turnLeft",    label: "Turn Left",     defaultCode: "ArrowLeft",  target: { code: "ArrowLeft",   key: "ArrowLeft",  keyCode: 37 } },
  { id: "turnRight",   label: "Turn Right",    defaultCode: "ArrowRight", target: { code: "ArrowRight",  key: "ArrowRight", keyCode: 39 } },
  { id: "fire",        label: "Fire / Shoot",  defaultCode: "KeyF",       target: { code: "ControlLeft", key: "Control",    keyCode: 17 } },
  { id: "use",         label: "Use / Open",    defaultCode: "Space",      target: { code: "Space",       key: " ",          keyCode: 32 } },
  { id: "run",         label: "Run (Hold)",    defaultCode: "ShiftLeft",  target: { code: "ShiftLeft",   key: "Shift",      keyCode: 16 } },
];

const RETRO_ACTIONS = [
  { id: "up",     label: "D-Pad Up",    defaultCode: "ArrowUp" },
  { id: "down",   label: "D-Pad Down",  defaultCode: "ArrowDown" },
  { id: "left",   label: "D-Pad Left",  defaultCode: "ArrowLeft" },
  { id: "right",  label: "D-Pad Right", defaultCode: "ArrowRight" },
  { id: "a",      label: "Button A",    defaultCode: "KeyZ" },
  { id: "b",      label: "Button B",    defaultCode: "KeyX" },
  { id: "l",      label: "L Shoulder",  defaultCode: "KeyQ" },
  { id: "r",      label: "R Shoulder",  defaultCode: "KeyE" },
  { id: "start",  label: "Start",       defaultCode: "Enter" },
  { id: "select", label: "Select",      defaultCode: "ShiftRight" },
];

const DOOM_BIND_KEY = "doomEverywhere.keybinds.v1";
const RETRO_BIND_KEY = "doomEverywhere.retroBinds.v1";

let doomBindings = loadBindings(DOOM_ACTIONS, DOOM_BIND_KEY);
let retroBindings = loadBindings(RETRO_ACTIONS, RETRO_BIND_KEY);
let listeningActionId = null;

let running = false;
let paused = false;

// Doom state
let doomCanvas = null;
let doomSampleCanvas = null;
let doomSampleCtx = null;
let doomTimer = null;
let doomBooting = false;

// Retro state (GB/GBC via binjgb, GBA via vba-gba, NES via jsnes)
let retroSystem = null; // "gb" | "gba" | "nes"
let retroCanvas = null;
let retroCtx = null;
let retroImageData = null;
let retroRafId = null;
let gbModule = null;
let gbEmuPtr = 0;
let gbRomPtr = 0;
let gbFbPtr = 0;
let gbLastSec = 0;
let gbaReadyPromise = null;
let gbaKeyMask = 0;
let gbaLastTime = 0;
let gbaAccum = 0;
let nesEmu = null;
let nesLastTime = 0;
let nesAccum = 0;

// Video & Image state
let videoEl = null;
let imageEl = null;
let videoCanvas = null;
let videoCtx = null;
let videoRafId = null;
let currentObjectUrl = null;
let mediaKind = "video"; // "video" | "image"
let gifDecoder = null;
let gifTimer = null;
let lastStaticFrame = null; // { width, height, rgba }

function sendToParent(msg, transfer = []) {
  if (window.parent && window.parent !== window) {
    window.parent.postMessage({ source: "doom-everywhere-runner", ...msg }, "*", transfer);
  }
}

function loadBindings(actions, storageKey) {
  const base = {};
  for (const act of actions) base[act.id] = act.defaultCode;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (saved && typeof saved === "object") {
      for (const act of actions) {
        if (typeof saved[act.id] === "string" && saved[act.id]) {
          base[act.id] = saved[act.id];
        }
      }
    }
  } catch {}
  return base;
}

function saveBindings(bindings, storageKey) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(bindings));
  } catch {}
  syncBoundKeysToHost();
}

function syncBoundKeysToHost() {
  const codes = new Set();
  if (engine === "retro") {
    for (const c of Object.values(retroBindings)) codes.add(c);
    for (const c of ["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "Enter"]) {
      codes.add(c);
    }
  } else if (engine === "doom") {
    for (const c of Object.values(doomBindings)) codes.add(c);
    for (const c of [
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight",
      "Space", "Enter", "NumpadEnter", "Escape", "Tab", "Backspace",
      "Comma", "Period", "KeyY", "KeyN",
      "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7",
    ]) {
      codes.add(c);
    }
  }
  sendToParent({ type: "boundKeys", codes: Array.from(codes) });
}

function formatKeyCode(code) {
  if (!code) return "—";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  const map = {
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    ControlLeft: "LCtrl",
    ControlRight: "RCtrl",
    ShiftLeft: "LShift",
    ShiftRight: "RShift",
    AltLeft: "LAlt",
    AltRight: "RAlt",
    Space: "Space",
    Comma: ",",
    Period: ".",
  };
  return map[code] || code;
}

function renderKeyList(containerId, actions, bindings) {
  const listEl = document.getElementById(containerId);
  if (!listEl) return;
  listEl.innerHTML = "";

  for (const act of actions) {
    const row = document.createElement("div");
    row.className = "key-row";

    const label = document.createElement("span");
    label.textContent = act.label;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "key-bind-btn" + (listeningActionId === act.id ? " listening" : "");
    btn.textContent = listeningActionId === act.id ? "Press key..." : formatKeyCode(bindings[act.id]);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      listeningActionId = listeningActionId === act.id ? null : act.id;
      renderKeyList(containerId, actions, bindings);
    });

    row.appendChild(label);
    row.appendChild(btn);
    listEl.appendChild(row);
  }
}

// ========================= DOOM (Chocolate Doom + Freedoom) =========================

function resolveDoomTarget(code) {
  for (const act of DOOM_ACTIONS) {
    if (doomBindings[act.id] === code) return act.target;
  }
  return null;
}

function dispatchToDoom(eventType, code, key, keyCode) {
  const mapped = resolveDoomTarget(code);
  const finalCode = mapped ? mapped.code : code;
  const finalKey = mapped ? mapped.key : key;
  const finalKeyCode = mapped ? mapped.keyCode : keyCode;

  const evt = new KeyboardEvent(eventType, {
    code: finalCode,
    key: finalKey,
    keyCode: finalKeyCode,
    which: finalKeyCode,
    bubbles: true,
    cancelable: true,
  });
  try {
    Object.defineProperty(evt, "keyCode", { get: () => finalKeyCode });
    Object.defineProperty(evt, "which", { get: () => finalKeyCode });
  } catch {}

  window.dispatchEvent(evt);
}

function ensureDir(fs, path) {
  const segments = path.split("/").filter(Boolean);
  let cursor = "";
  for (const seg of segments) {
    cursor += `/${seg}`;
    try {
      fs.mkdir(cursor);
    } catch (err) {
      if (!String(err?.message ?? "").includes("File exists")) throw err;
    }
  }
}

function sendDoomFrame() {
  if (!running || paused || !doomCanvas || !doomSampleCtx) return;
  try {
    doomSampleCtx.drawImage(doomCanvas, 0, 0, DOOM_SAMPLE_W, DOOM_SAMPLE_H);
    const imgData = doomSampleCtx.getImageData(0, 0, DOOM_SAMPLE_W, DOOM_SAMPLE_H);
    const copy = new Uint8ClampedArray(imgData.data.length);
    copy.set(imgData.data);
    sendToParent(
      { type: "frame", width: DOOM_SAMPLE_W, height: DOOM_SAMPLE_H, buffer: copy.buffer },
      [copy.buffer]
    );
  } catch {}
}

async function bootChocolateDoom(wadName, wadBytes) {
  if (doomBooting) return;
  doomBooting = true;

  const wadDropZone = document.getElementById("wadDropZone");
  const doomPlayerWrap = document.getElementById("doomPlayerWrap");
  if (wadDropZone) wadDropZone.style.display = "none";
  if (doomPlayerWrap) doomPlayerWrap.style.display = "flex";

  const wadNameEl = document.getElementById("wadName");
  wadNameEl.textContent = `Booting ${wadName}...`;

  try {
    const origGetContext = doomCanvas.getContext.bind(doomCanvas);
    doomCanvas.getContext = (type, attrs) => {
      if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") {
        return origGetContext(type, { ...(attrs || {}), preserveDrawingBuffer: true });
      }
      return origGetContext(type, attrs);
    };

    const engineBase = chrome.runtime.getURL("engine/");
    const mod = await import(`${engineBase}chocolate-doom.js`);
    const createDoomModule = mod.default;

    const runtimeWadPath = `/iwads/${wadName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    currentWadKey = `doom:${wadName.toLowerCase()}:${wadBytes.byteLength}`;
    lastDoomSaveSig = "";
    const savedDoomFiles = await Promise.race([
      HolDOMHistory.loadData(`sram:${currentWadKey}`).catch(() => null),
      new Promise((r) => setTimeout(() => r(null), 1200)),
    ]);

    const doomModule = await createDoomModule({
      canvas: doomCanvas,
      keyboardListeningElement: window,
      locateFile: (path) => `${engineBase}${path}`,
      noInitialRun: true,
      preRun: [
        (rt) => {
          ensureDir(rt.FS, "/iwads");
          ensureDir(rt.FS, "/config");
          ensureDir(rt.FS, "/savegames");
          rt.FS.writeFile("/config/default.cfg", `${DEFAULT_MAIN_CONFIG}\n`);
          rt.FS.writeFile("/config/chocolate-doom.cfg", `${DEFAULT_EXTRA_CONFIG}\n`);
          rt.FS.writeFile(runtimeWadPath, wadBytes);
          if (savedDoomFiles && typeof savedDoomFiles === "object") {
            for (const [fname, bytes] of Object.entries(savedDoomFiles)) {
              if (bytes instanceof Uint8Array) {
                try { rt.FS.writeFile(`/savegames/${fname}`, bytes); } catch {}
              }
            }
          }
        },
      ],
      print: () => {},
      printErr: () => {},
    });
    activeDoomModule = doomModule;

    try {
      doomModule.callMain([
        "-window",
        "-iwad",
        runtimeWadPath,
        "-savedir",
        "/savegames",
        "-config",
        "/config/default.cfg",
        "-extraconfig",
        "/config/chocolate-doom.cfg",
      ]);
    } catch (err) {
      const msg = String(err ?? "");
      if (!msg.includes("unwind") && !msg.includes("SimulateInfiniteLoop")) {
        throw err;
      }
    }

    running = true;
    paused = false;
    wadNameEl.textContent = wadName;
    syncBoundKeysToHost();
    doomCanvas.focus();
    sendToParent({ type: "ready", width: DOOM_SAMPLE_W, height: DOOM_SAMPLE_H, booted: true });

    if (doomTimer !== null) clearInterval(doomTimer);
    doomTimer = setInterval(sendDoomFrame, 33);
    const initialSnap = readDoomSaveFiles(doomModule);
    if (initialSnap) lastDoomSaveSig = initialSnap.sig;
    startAutoSaveLoop();
    return true;
  } catch (err) {
    wadNameEl.textContent = `Error: ${err?.message || err}`;
    sendToParent({ type: "error", message: String(err) });
    return false;
  } finally {
    doomBooting = false;
  }
}

async function initDoomApp() {
  const doomApp = document.getElementById("doomApp");
  const wadInput = document.getElementById("wadInput");
  const wadBtn = document.getElementById("wadBtn");
  const doomSyncSaveBtn = document.getElementById("doomSyncSaveBtn");
  const wadDropZone = document.getElementById("wadDropZone");
  const chooseWadBtn = document.getElementById("chooseWadBtn");
  const doomPlayerWrap = document.getElementById("doomPlayerWrap");
  const keysBtn = document.getElementById("keysBtn");
  const keysPanel = document.getElementById("keysPanel");
  const resetKeysBtn = document.getElementById("resetKeysBtn");
  doomCanvas = document.getElementById("doomCanvas");

  doomApp.style.display = "flex";
  renderKeyList("keysList", DOOM_ACTIONS, doomBindings);

  doomSampleCanvas = document.createElement("canvas");
  doomSampleCanvas.width = DOOM_SAMPLE_W;
  doomSampleCanvas.height = DOOM_SAMPLE_H;
  doomSampleCtx = doomSampleCanvas.getContext("2d", { willReadFrequently: true });

  doomCanvas.addEventListener("click", () => doomCanvas.focus());

  keysBtn.addEventListener("click", () => {
    const isOpen = keysPanel.classList.toggle("open");
    listeningActionId = null;
    renderKeyList("keysList", DOOM_ACTIONS, doomBindings);
    sendToParent({ type: "resizeHud", height: isOpen ? 385 : 228 });
  });

  resetKeysBtn.addEventListener("click", () => {
    for (const act of DOOM_ACTIONS) doomBindings[act.id] = act.defaultCode;
    listeningActionId = null;
    saveBindings(doomBindings, DOOM_BIND_KEY);
    renderKeyList("keysList", DOOM_ACTIONS, doomBindings);
  });

  const handleIframeKey = (e) => {
    if (!e.isTrusted) return;
    if (document.body.dataset.panel !== "player" && !listeningActionId) return;
    if (listeningActionId && e.type === "keydown") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code !== "Escape") {
        doomBindings[listeningActionId] = e.code;
        saveBindings(doomBindings, DOOM_BIND_KEY);
      }
      listeningActionId = null;
      renderKeyList("keysList", DOOM_ACTIONS, doomBindings);
      return;
    }

    if (!running || paused) return;
    const mapped = resolveDoomTarget(e.code);
    if (mapped && mapped.code !== e.code) {
      e.preventDefault();
      e.stopImmediatePropagation();
      dispatchToDoom(e.type, e.code, e.key, e.keyCode);
    }
  };
  window.addEventListener("keydown", handleIframeKey, true);
  window.addEventListener("keyup", handleIframeKey, true);

  wadBtn.addEventListener("click", () => wadInput.click());
  doomSyncSaveBtn?.addEventListener("click", async () => {
    const R = globalThis.HolDOMStrings?.COPY?.runner;
    const synced = await flushBatterySave(true);
    flashBtn(doomSyncSaveBtn, synced ? (R?.savedToast || "Saved ✓") : (R?.doomSaveHint || "Esc → Save Game"), 1800);
  });
  chooseWadBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    wadInput.click();
  });
  wadDropZone?.addEventListener("click", () => wadInput.click());
  wadDropZone?.addEventListener("dragover", (e) => {
    e.preventDefault();
    wadDropZone.classList.add("dragover");
  });
  wadDropZone?.addEventListener("dragleave", () => wadDropZone.classList.remove("dragover"));
  wadDropZone?.addEventListener("drop", async (e) => {
    e.preventDefault();
    wadDropZone.classList.remove("dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) await openImportedFile(file);
  });
  wadInput.addEventListener("change", async () => {
    const file = wadInput.files && wadInput.files[0];
    if (!file) return;
    await openImportedFile(file);
    wadInput.value = "";
  });

  if (params.has("history")) return;

  if (params.get("pickWad") === "1") {
    if (wadDropZone) wadDropZone.style.display = "flex";
    if (doomPlayerWrap) doomPlayerWrap.style.display = "none";
    syncBoundKeysToHost();
    sendToParent({ type: "ready", width: DOOM_SAMPLE_W, height: DOOM_SAMPLE_H, waitingForWad: true });
    return;
  }

  if (params.get("customWad") === "1") {
    document.getElementById("wadName").textContent = "Loading custom WAD...";
    sendToParent({ type: "requestCustomWad" });
    return;
  }

  try {
    const res = await fetch(chrome.runtime.getURL("engine/freedoom1.wad"));
    if (!res.ok) throw new Error(`HTTP ${res.status} loading freedoom1.wad`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    await bootChocolateDoom("freedoom1.wad", bytes);
  } catch (err) {
    document.getElementById("wadName").textContent = "Failed to load Freedoom";
    sendToParent({ type: "error", message: String(err) });
  }
}

// ========================= RETRO ROM (GB/GBC via binjgb + NES via jsnes) =========================

function stopRetroCore() {
  if (retroRafId !== null) {
    cancelAnimationFrame(retroRafId);
    retroRafId = null;
  }
  if (gbModule && gbEmuPtr) {
    try {
      gbModule._emulator_delete(gbEmuPtr);
      gbModule._free(gbRomPtr);
    } catch {}
  }
  gbEmuPtr = 0;
  gbRomPtr = 0;
  gbFbPtr = 0;
  gbaKeyMask = 0;
  nesEmu = null;
  retroSystem = null;
}

function ensureGbaCore() {
  if (gbaReadyPromise) return gbaReadyPromise;
  gbaReadyPromise = new Promise((resolve, reject) => {
    window.writeAudio = () => {};
    window.drawFrame = (ptr) => {
      if (!running || retroSystem !== "gba" || !window.Module || !retroCtx || !retroImageData) return;
      const size = GBA_WIDTH * GBA_HEIGHT * 4;
      const view = new Uint8ClampedArray(window.Module.HEAPU8.buffer, ptr, size);
      retroImageData.data.set(view);
      retroCtx.putImageData(retroImageData, 0, 0);

      const copy = new Uint8ClampedArray(size);
      copy.set(view);
      sendToParent(
        { type: "frame", width: GBA_WIDTH, height: GBA_HEIGHT, buffer: copy.buffer },
        [copy.buffer]
      );
    };
    window.wasmReady = () => {
      resolve(window.Module);
    };
    window.Module = {
      locateFile: () => chrome.runtime.getURL("engine/vba-gba.wasm"),
      print: () => {},
      printErr: () => {},
    };
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("engine/vba-gba.js");
    script.onerror = () => reject(new Error("Failed to load vba-gba.js"));
    document.head.appendChild(script);
  });
  return gbaReadyPromise;
}

function gbaTick(nowMs) {
  if (!running || retroSystem !== "gba") return;
  retroRafId = requestAnimationFrame(gbaTick);
  if (paused || !window.Module) return;

  const dt = Math.min(nowMs - (gbaLastTime || nowMs), 50);
  gbaLastTime = nowMs;
  gbaAccum += dt;

  const frameMs = 1000 / 60;
  if (gbaAccum >= frameMs) {
    gbaAccum -= frameMs;
    if (gbaAccum > frameMs * 2) gbaAccum = 0;
    window.Module._runFrame(gbaKeyMask);
  }
}

function resolveRetroAction(code) {
  for (const act of RETRO_ACTIONS) {
    if (retroBindings[act.id] === code) return act.id;
  }
  // Convenience WASD fallback if user hasn't bound WASD to something else
  if (code === "KeyW") return "up";
  if (code === "KeyS") return "down";
  if (code === "KeyA") return "left";
  if (code === "KeyD") return "right";
  return null;
}

function setRetroButton(actionId, isDown) {
  if (!actionId || !running) return;
  if (retroSystem === "gb" && gbModule && gbEmuPtr) {
    const v = isDown ? 1 : 0;
    switch (actionId) {
      case "up":     gbModule._set_joyp_up(gbEmuPtr, v); break;
      case "down":   gbModule._set_joyp_down(gbEmuPtr, v); break;
      case "left":   gbModule._set_joyp_left(gbEmuPtr, v); break;
      case "right":  gbModule._set_joyp_right(gbEmuPtr, v); break;
      case "a":      gbModule._set_joyp_A(gbEmuPtr, v); break;
      case "b":      gbModule._set_joyp_B(gbEmuPtr, v); break;
      case "start":  gbModule._set_joyp_start(gbEmuPtr, v); break;
      case "select": gbModule._set_joyp_select(gbEmuPtr, v); break;
    }
  } else if (retroSystem === "gba") {
    const bitMap = {
      a: 0,
      b: 1,
      select: 2,
      start: 3,
      right: 4,
      left: 5,
      up: 6,
      down: 7,
      r: 8,
      l: 9,
    };
    const bit = bitMap[actionId];
    if (bit !== undefined) {
      if (isDown) gbaKeyMask |= 1 << bit;
      else gbaKeyMask &= ~(1 << bit);
    }
  } else if (retroSystem === "nes" && nesEmu && window.jsnes) {
    const C = window.jsnes.Controller;
    const btnMap = {
      up: C.BUTTON_UP,
      down: C.BUTTON_DOWN,
      left: C.BUTTON_LEFT,
      right: C.BUTTON_RIGHT,
      a: C.BUTTON_A,
      b: C.BUTTON_B,
      start: C.BUTTON_START,
      select: C.BUTTON_SELECT,
    };
    const btn = btnMap[actionId];
    if (btn !== undefined) {
      if (isDown) nesEmu.buttonDown(1, btn);
      else nesEmu.buttonUp(1, btn);
    }
  }
}

function gbTick(nowMs) {
  if (!running || retroSystem !== "gb") return;
  retroRafId = requestAnimationFrame(gbTick);
  if (paused || !gbModule || !gbEmuPtr) return;

  const nowSec = nowMs / 1000;
  const dt = Math.min(Math.max(nowSec - (gbLastSec || nowSec), 0), 5 / 60);
  gbLastSec = nowSec;

  const targetTicks = gbModule._emulator_get_ticks_f64(gbEmuPtr) + dt * GB_CPU_TICKS_PER_SEC;
  let drewFrame = false;

  while (true) {
    const ev = gbModule._emulator_run_until_f64(gbEmuPtr, targetTicks);
    if (ev & GB_EVENT_NEW_FRAME) drewFrame = true;
    if (ev & GB_EVENT_UNTIL_TICKS) break;
  }

  if (drewFrame) {
    const size = GB_WIDTH * GB_HEIGHT * 4;
    const view = new Uint8ClampedArray(gbModule.HEAPU8.buffer, gbFbPtr, size);
    retroImageData.data.set(view);
    retroCtx.putImageData(retroImageData, 0, 0);

    const copy = new Uint8ClampedArray(size);
    copy.set(view);
    sendToParent(
      { type: "frame", width: GB_WIDTH, height: GB_HEIGHT, buffer: copy.buffer },
      [copy.buffer]
    );
  }
}

function nesTick(nowMs) {
  if (!running || retroSystem !== "nes") return;
  retroRafId = requestAnimationFrame(nesTick);
  if (paused || !nesEmu) return;

  const dt = Math.min(nowMs - (nesLastTime || nowMs), 50);
  nesLastTime = nowMs;
  nesAccum += dt;

  const frameMs = 1000 / 60;
  if (nesAccum >= frameMs) {
    nesAccum -= frameMs;
    if (nesAccum > frameMs * 2) nesAccum = 0;
    nesEmu.frame();
  }
}

async function loadRetroRomFile(file) {
  if (!file) return;
  const name = file.name || "rom";
  const lower = name.toLowerCase();
  const retroNameEl = document.getElementById("retroName");
  const retroDropZone = document.getElementById("retroDropZone");
  const retroPlayerWrap = document.getElementById("retroPlayerWrap");
  const retroErrorEl = document.getElementById("retroError");
  if (retroErrorEl) {
    retroErrorEl.style.display = "none";
    retroErrorEl.textContent = "";
  }

  stopRetroCore();

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());

    if (lower.endsWith(".gb") || lower.endsWith(".gbc")) {
      if (typeof window.Binjgb !== "function") {
        throw new Error("binjgb core not loaded");
      }
      if (!gbModule) {
        const engineBase = chrome.runtime.getURL("engine/");
        gbModule = await window.Binjgb({ locateFile: (p) => `${engineBase}${p}` });
      }

      const alignedSize = (bytes.byteLength + 0x7fff) & ~0x7fff;
      gbRomPtr = gbModule._malloc(alignedSize);
      new Uint8Array(gbModule.HEAPU8.buffer, gbRomPtr, alignedSize).fill(0);
      new Uint8Array(gbModule.HEAPU8.buffer, gbRomPtr, bytes.byteLength).set(bytes);

      gbEmuPtr = gbModule._emulator_new_simple(gbRomPtr, alignedSize, 44100, 4096, 2);
      if (!gbEmuPtr) throw new Error("Invalid GB/GBC ROM");

      currentRomKey = `gb:${name.toLowerCase()}:${bytes.byteLength}`;
      const savedSram = await HolDOMHistory.loadData(`sram:${currentRomKey}`).catch(() => null);
      if (savedSram instanceof Uint8Array && savedSram.byteLength > 0) {
        const fd = gbModule._ext_ram_file_data_new();
        try {
          const ptr = gbModule._get_file_data_ptr(fd);
          const size = gbModule._get_file_data_size(fd);
          if (size > 0) {
            const len = Math.min(savedSram.byteLength, size);
            new Uint8Array(gbModule.HEAPU8.buffer, ptr, len).set(savedSram.subarray(0, len));
            gbModule._emulator_read_ext_ram(gbEmuPtr, fd);
          }
        } finally {
          gbModule._file_data_delete(fd);
        }
      }

      gbFbPtr = gbModule._get_frame_buffer_ptr(gbEmuPtr);
      retroSystem = "gb";

      const loadStateBtn = document.getElementById("loadStateBtn");
      if (loadStateBtn) loadStateBtn.style.display = "";

      retroCanvas.width = GB_WIDTH;
      retroCanvas.height = GB_HEIGHT;
      retroCtx = retroCanvas.getContext("2d");
      retroImageData = retroCtx.createImageData(GB_WIDTH, GB_HEIGHT);

      retroDropZone.style.display = "none";
      retroPlayerWrap.style.display = "flex";
      retroNameEl.textContent = `${name} (GB/GBC)`;
      running = true;
      paused = false;
      gbLastSec = 0;
      startAutoSaveLoop();
      syncBoundKeysToHost();
      sendToParent({ type: "romLoaded", name, width: GB_WIDTH, height: GB_HEIGHT });
      retroCanvas.focus();
      retroRafId = requestAnimationFrame(gbTick);
    } else if (lower.endsWith(".gba")) {
      const mod = await ensureGbaCore();
      const romPtr = mod._getBuffer(1);
      if (bytes.byteLength > 32 * 1024 * 1024) {
        throw new Error("GBA ROM too large (max 32 MB)");
      }
      mod.HEAPU8.set(bytes, romPtr);
      mod._loadRom(bytes.byteLength);

      currentRomKey = `gba:${name.toLowerCase()}:${bytes.byteLength}`;
      const savedGbaSram = await HolDOMHistory.loadData(`sram:${currentRomKey}`).catch(() => null);
      if (savedGbaSram instanceof Uint8Array && savedGbaSram.byteLength > 0) {
        const savePtr = mod._getBuffer(0);
        const len = Math.min(savedGbaSram.byteLength, GBA_SAVE_SIZE);
        mod.HEAPU8.set(savedGbaSram.subarray(0, len), savePtr);
      }

      if (typeof mod._resetCpu === "function") {
        mod._resetCpu();
      }
      if (typeof mod._updateSaveBufState === "function") {
        mod._updateSaveBufState();
      }

      const loadStateBtn = document.getElementById("loadStateBtn");
      if (loadStateBtn) loadStateBtn.style.display = "none";

      retroCanvas.width = GBA_WIDTH;
      retroCanvas.height = GBA_HEIGHT;
      retroCtx = retroCanvas.getContext("2d");
      retroImageData = retroCtx.createImageData(GBA_WIDTH, GBA_HEIGHT);

      retroSystem = "gba";
      gbaKeyMask = 0;
      gbaLastTime = performance.now();
      gbaAccum = 0;

      retroDropZone.style.display = "none";
      retroPlayerWrap.style.display = "flex";
      retroNameEl.textContent = `${name} (GBA)`;
      running = true;
      paused = false;
      startAutoSaveLoop();
      syncBoundKeysToHost();
      sendToParent({ type: "romLoaded", name, width: GBA_WIDTH, height: GBA_HEIGHT });
      retroCanvas.focus();
      retroRafId = requestAnimationFrame(gbaTick);
    } else if (lower.endsWith(".nes")) {
      if (!window.jsnes) {
        throw new Error("jsnes core not loaded");
      }

      retroCanvas.width = NES_WIDTH;
      retroCanvas.height = NES_HEIGHT;
      retroCtx = retroCanvas.getContext("2d");
      retroImageData = retroCtx.createImageData(NES_WIDTH, NES_HEIGHT);

      nesEmu = new window.jsnes.NES({
        onFrame: (frameBuffer) => {
          const data = retroImageData.data;
          const len = NES_WIDTH * NES_HEIGHT;
          for (let i = 0; i < len; i++) {
            const px = frameBuffer[i];
            const o = i * 4;
            data[o] = px & 0xff;
            data[o + 1] = (px >> 8) & 0xff;
            data[o + 2] = (px >> 16) & 0xff;
            data[o + 3] = 255;
          }
          retroCtx.putImageData(retroImageData, 0, 0);

          const copy = new Uint8ClampedArray(data.length);
          copy.set(data);
          sendToParent(
            { type: "frame", width: NES_WIDTH, height: NES_HEIGHT, buffer: copy.buffer },
            [copy.buffer]
          );
        },
        onAudioSample: () => {},
      });

      // Convert Uint8Array to binary string for jsnes
      let romStr = "";
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        romStr += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
      }
      nesEmu.loadROM(romStr);
      retroSystem = "nes";
      currentRomKey = `nes:${name.toLowerCase()}:${bytes.byteLength}`;
      const loadStateBtn = document.getElementById("loadStateBtn");
      if (loadStateBtn) loadStateBtn.style.display = "";

      retroDropZone.style.display = "none";
      retroPlayerWrap.style.display = "flex";
      retroNameEl.textContent = `${name} (NES)`;
      running = true;
      paused = false;
      nesLastTime = performance.now();
      nesAccum = 0;
      syncBoundKeysToHost();
      sendToParent({ type: "romLoaded", name, width: NES_WIDTH, height: NES_HEIGHT });
      retroCanvas.focus();
      retroRafId = requestAnimationFrame(nesTick);
    } else {
      throw new Error("Unsupported ROM format. Use .gb, .gbc, .gba, or .nes");
    }
    rememberFile(file);
    return true;
  } catch (err) {
    const msg = err?.message || String(err);
    retroNameEl.textContent = `Error: ${msg}`;
    if (retroErrorEl) {
      retroErrorEl.textContent = msg;
      retroErrorEl.style.display = "block";
    }
    sendToParent({ type: "error", message: msg });
  }
}

function initRetroApp() {
  const retroApp = document.getElementById("retroApp");
  const romInput = document.getElementById("romInput");
  const retroDropZone = document.getElementById("retroDropZone");
  const chooseRomBtn = document.getElementById("chooseRomBtn");
  const changeRomBtn = document.getElementById("changeRomBtn");
  const saveStateBtn = document.getElementById("saveStateBtn");
  const loadStateBtn = document.getElementById("loadStateBtn");
  const retroKeysBtn = document.getElementById("retroKeysBtn");
  const retroKeysPanel = document.getElementById("retroKeysPanel");
  const resetRetroKeysBtn = document.getElementById("resetRetroKeysBtn");
  retroCanvas = document.getElementById("retroCanvas");

  retroApp.style.display = "flex";
  renderKeyList("retroKeysList", RETRO_ACTIONS, retroBindings);
  syncBoundKeysToHost();

  chooseRomBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    romInput.click();
  });
  retroDropZone.addEventListener("click", () => romInput.click());
  changeRomBtn.addEventListener("click", () => romInput.click());
  saveStateBtn?.addEventListener("click", () => quickSaveState(saveStateBtn));
  loadStateBtn?.addEventListener("click", () => quickLoadState(loadStateBtn));

  romInput.addEventListener("change", () => {
    if (romInput.files && romInput.files[0]) {
      openImportedFile(romInput.files[0]);
      romInput.value = "";
    }
  });

  retroDropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    retroDropZone.classList.add("dragover");
  });
  retroDropZone.addEventListener("dragleave", () => {
    retroDropZone.classList.remove("dragover");
  });
  retroDropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    retroDropZone.classList.remove("dragover");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      openImportedFile(e.dataTransfer.files[0]);
    }
  });

  retroKeysBtn.addEventListener("click", () => {
    const isOpen = retroKeysPanel.classList.toggle("open");
    listeningActionId = null;
    renderKeyList("retroKeysList", RETRO_ACTIONS, retroBindings);
    sendToParent({ type: "resizeHud", height: isOpen ? 385 : 228 });
  });

  resetRetroKeysBtn.addEventListener("click", () => {
    for (const act of RETRO_ACTIONS) retroBindings[act.id] = act.defaultCode;
    listeningActionId = null;
    saveBindings(retroBindings, RETRO_BIND_KEY);
    renderKeyList("retroKeysList", RETRO_ACTIONS, retroBindings);
  });

  const handleRetroKey = (e) => {
    if (document.body.dataset.panel !== "player" && !listeningActionId) return;
    if (listeningActionId && e.type === "keydown") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.code !== "Escape") {
        retroBindings[listeningActionId] = e.code;
        saveBindings(retroBindings, RETRO_BIND_KEY);
      }
      listeningActionId = null;
      renderKeyList("retroKeysList", RETRO_ACTIONS, retroBindings);
      return;
    }

    const act = resolveRetroAction(e.code);
    if (act) {
      e.preventDefault();
      setRetroButton(act, e.type === "keydown");
    }
  };
  window.addEventListener("keydown", handleRetroKey, true);
  window.addEventListener("keyup", handleRetroKey, true);

  sendToParent({ type: "ready", width: GB_WIDTH, height: GB_HEIGHT });
}

// ========================= LOCAL VIDEO (.mp4 / .webm / .mov) =========================

function stopImageMedia() {
  if (gifTimer !== null) {
    clearTimeout(gifTimer);
    gifTimer = null;
  }
  if (gifDecoder) {
    try { gifDecoder.close(); } catch {}
    gifDecoder = null;
  }
  lastStaticFrame = null;
}

function fitMediaSize(natW, natH, maxW = 160, maxH = 120) {
  const w = Math.max(1, natW || maxW);
  const h = Math.max(1, natH || maxH);
  const scale = Math.min(1, maxW / w, maxH / h);
  return {
    width: Math.max(2, Math.round(w * scale)),
    height: Math.max(2, Math.round(h * scale)),
  };
}

function sendCanvasFrame(width, height, cacheStatic = false) {
  const imgData = videoCtx.getImageData(0, 0, width, height);
  if (cacheStatic) {
    const cached = new Uint8ClampedArray(imgData.data.length);
    cached.set(imgData.data);
    lastStaticFrame = { width, height, rgba: cached };
  }
  const copy = new Uint8ClampedArray(imgData.data.length);
  copy.set(imgData.data);
  sendToParent({ type: "frame", width, height, buffer: copy.buffer }, [copy.buffer]);
}

function sendVideoFrame() {
  if (!running || mediaKind !== "video" || !videoEl || videoEl.readyState < 2) return;
  if (videoCanvas.width !== VID_WIDTH || videoCanvas.height !== VID_HEIGHT) {
    videoCanvas.width = VID_WIDTH;
    videoCanvas.height = VID_HEIGHT;
  }
  videoCtx.drawImage(videoEl, 0, 0, VID_WIDTH, VID_HEIGHT);
  const imgData = videoCtx.getImageData(0, 0, VID_WIDTH, VID_HEIGHT);
  const copy = new Uint8ClampedArray(imgData.data.length);
  copy.set(imgData.data);
  sendToParent(
    {
      type: "frame",
      width: VID_WIDTH,
      height: VID_HEIGHT,
      currentTime: videoEl.currentTime || 0,
      duration: isFinite(videoEl.duration) ? videoEl.duration : 0,
      paused: videoEl.paused,
      muted: videoEl.muted,
      buffer: copy.buffer,
    },
    [copy.buffer]
  );
}

function videoLoop() {
  if (!running) return;
  if (mediaKind === "video" && videoEl && !videoEl.paused && !videoEl.ended) {
    sendVideoFrame();
  }
  videoRafId = requestAnimationFrame(videoLoop);
}

function initVideoPlayer() {
  const videoApp = document.getElementById("videoApp");
  const fileInput = document.getElementById("fileInput");
  const dropZone = document.getElementById("dropZone");
  const chooseBtn = document.getElementById("chooseBtn");
  const playerWrap = document.getElementById("playerWrap");
  const fileNameEl = document.getElementById("fileName");
  const changeBtn = document.getElementById("changeBtn");
  videoEl = document.getElementById("videoEl");
  imageEl = document.getElementById("imageEl");

  videoApp.style.display = "flex";

  videoCanvas = document.createElement("canvas");
  videoCanvas.width = VID_WIDTH;
  videoCanvas.height = VID_HEIGHT;
  videoCtx = videoCanvas.getContext("2d", { willReadFrequently: true });

  chooseBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    fileInput.click();
  });
  dropZone.addEventListener("click", () => fileInput.click());
  changeBtn.addEventListener("click", () => fileInput.click());

  fileInput.addEventListener("change", () => {
    if (fileInput.files && fileInput.files[0]) {
      openImportedFile(fileInput.files[0]);
      fileInput.value = "";
    }
  });

  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("dragover");
  });
  dropZone.addEventListener("dragleave", () => {
    dropZone.classList.remove("dragover");
  });
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("dragover");
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
      openImportedFile(e.dataTransfer.files[0]);
    }
  });

  videoEl.addEventListener("seeked", sendVideoFrame);
  videoEl.addEventListener("loadeddata", sendVideoFrame);
  videoEl.addEventListener("play", () => sendToParent({ type: "videoState", paused: false, muted: videoEl.muted }));
  videoEl.addEventListener("pause", () => sendToParent({ type: "videoState", paused: true, muted: videoEl.muted }));
  videoEl.addEventListener("volumechange", () =>
    sendToParent({ type: "videoState", paused: videoEl.paused, muted: videoEl.muted })
  );

  running = true;
  sendToParent({ type: "ready", width: VID_WIDTH, height: VID_HEIGHT });
  videoRafId = requestAnimationFrame(videoLoop);
}

function stopAll() {
  flushBatterySave(false);
  stopAutoSaveLoop();
  running = false;
  if (doomTimer !== null) {
    clearInterval(doomTimer);
    doomTimer = null;
  }
  stopRetroCore();
  stopImageMedia();
  if (videoRafId !== null) {
    cancelAnimationFrame(videoRafId);
    videoRafId = null;
  }
  if (videoEl) {
    videoEl.pause();
    videoEl.removeAttribute("src");
    videoEl.load();
  }
  if (currentObjectUrl) {
    URL.revokeObjectURL(currentObjectUrl);
    currentObjectUrl = null;
  }
}

window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.source !== "doom-everywhere-host" || event.source !== window.parent) return;

  switch (data.type) {
    case "showPanel":
      showPanel(data.panel);
      break;
    case "loadHistory":
      openHistoryFile(data.id);
      break;
    case "domKey":
      if (engine === "doom" && running && !paused) {
        if (listeningActionId && data.eventType === "keydown") {
          if (data.code !== "Escape") {
            doomBindings[listeningActionId] = data.code;
            saveBindings(doomBindings, DOOM_BIND_KEY);
          }
          listeningActionId = null;
          renderKeyList("keysList", DOOM_ACTIONS, doomBindings);
          return;
        }
        dispatchToDoom(data.eventType, data.code, data.key, data.keyCode);
      } else if (engine === "retro" && running && !paused) {
        if (listeningActionId && data.eventType === "keydown") {
          if (data.code !== "Escape") {
            retroBindings[listeningActionId] = data.code;
            saveBindings(retroBindings, RETRO_BIND_KEY);
          }
          listeningActionId = null;
          renderKeyList("retroKeysList", RETRO_ACTIONS, retroBindings);
          return;
        }
        const act = resolveRetroAction(data.code);
        if (act) setRetroButton(act, data.eventType === "keydown");
      }
      break;
    case "customWadData":
      if (engine === "doom" && data.buffer) {
        openImportedFile(new File([data.buffer], data.name || "custom.wad", { lastModified: data.lastModified || Date.now() }));
      }
      break;
    case "openFile":
      if (data.buffer) {
        openImportedFile(
          new File([data.buffer], data.name || "file", {
            type: data.mime || "",
            lastModified: data.lastModified || Date.now(),
          })
        );
      }
      break;
    case "pause":
      paused = Boolean(data.paused);
      if (engine === "video" && videoEl) {
        if (paused) videoEl.pause();
        else videoEl.play().catch(() => {});
      }
      break;
    case "videoSeek":
      if (engine === "video" && videoEl && isFinite(videoEl.duration)) {
        videoEl.currentTime = Math.max(0, Math.min(videoEl.duration, Number(data.timeSec) || 0));
      }
      break;
    case "videoMute":
      if (engine === "video" && videoEl) {
        videoEl.muted = Boolean(data.muted);
      }
      break;
    case "quickSave":
      if (engine === "retro") {
        quickSaveState(document.getElementById("saveStateBtn"));
      } else if (engine === "doom") {
        const R = globalThis.HolDOMStrings?.COPY?.runner;
        flushBatterySave(true).then((synced) => {
          const msg = synced ? (R?.savedToast || "Saved ✓") : (R?.doomSaveHint || "Esc → Save Game");
          flashBtn(document.getElementById("doomSyncSaveBtn"), msg, 1800);
          sendToParent({ type: "saveResult", ok: synced, message: msg });
        });
      }
      break;
    case "resendFrame":
      if (engine === "video" && mediaKind === "image" && lastStaticFrame) {
        const copy = new Uint8ClampedArray(lastStaticFrame.rgba.length);
        copy.set(lastStaticFrame.rgba);
        sendToParent(
          { type: "frame", width: lastStaticFrame.width, height: lastStaticFrame.height, buffer: copy.buffer },
          [copy.buffer]
        );
      }
      break;
    case "stop":
      stopAll();
      break;
  }
});

function notify(message) {
  const notice = document.getElementById("runnerNotice");
  notice.textContent = message;
  notice.style.display = message ? "block" : "none";
}

async function rememberFile(file) {
  try {
    await HolDOMHistory.remember(file, engine);
  } catch (error) {
    const message = `Playing, but this file could not be saved to history: ${error.message}`;
    notify(message);
    sendToParent({ type: "historyWarning", message });
  }
}

let importing = false;
async function openImportedFile(file) {
  if (!file || importing) return;
  importing = true;
  notify("");
  try {
    if (engine === "retro") {
      await loadRetroRomFile(file);
    } else if (engine === "video") {
      if (currentObjectUrl) URL.revokeObjectURL(currentObjectUrl);
      stopImageMedia();
      currentObjectUrl = URL.createObjectURL(file);
      const isImage =
        (file.type && file.type.startsWith("image/")) ||
        /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || "");

      document.getElementById("dropZone").style.display = "none";
      document.getElementById("playerWrap").style.display = "flex";

      if (isImage) {
        mediaKind = "image";
        if (videoEl) {
          videoEl.pause();
          videoEl.removeAttribute("src");
          videoEl.style.display = "none";
        }
        if (imageEl) {
          imageEl.style.display = "block";
          imageEl.src = currentObjectUrl;
        }

        let animated = false;
        const mime = file.type || (file.name?.toLowerCase().endsWith(".gif") ? "image/gif" : "");
        if (typeof ImageDecoder === "function" && mime) {
          try {
            const supported = await ImageDecoder.isTypeSupported(mime);
            if (supported) {
              const bytes = await file.arrayBuffer();
              const dec = new ImageDecoder({ data: bytes, type: mime });
              await dec.tracks.ready;
              const track = dec.tracks.selectedTrack;
              const frameCount = track ? track.frameCount : 1;
              if (frameCount > 1) {
                animated = true;
                gifDecoder = dec;
                let frameIdx = 0;
                const stepGif = async () => {
                  if (!running || mediaKind !== "image" || gifDecoder !== dec) return;
                  if (paused) {
                    gifTimer = setTimeout(stepGif, 120);
                    return;
                  }
                  try {
                    const res = await dec.decode({ frameIndex: frameIdx });
                    const vf = res.image;
                    const { width, height } = fitMediaSize(vf.displayWidth || vf.codedWidth, vf.displayHeight || vf.codedHeight);
                    if (videoCanvas.width !== width || videoCanvas.height !== height) {
                      videoCanvas.width = width;
                      videoCanvas.height = height;
                    }
                    videoCtx.clearRect(0, 0, width, height);
                    videoCtx.drawImage(vf, 0, 0, width, height);
                    const delayMs = Math.max(20, Math.min(2000, Math.round((vf.duration || 100000) / 1000)));
                    vf.close();
                    sendCanvasFrame(width, height, true);
                    frameIdx = (frameIdx + 1) % frameCount;
                    gifTimer = setTimeout(stepGif, delayMs);
                  } catch {
                    frameIdx = (frameIdx + 1) % frameCount;
                    gifTimer = setTimeout(stepGif, 100);
                  }
                };
                stepGif();
              } else {
                dec.close();
              }
            }
          } catch {}
        }

        if (!animated) {
          await new Promise((resolve, reject) => {
            if (imageEl.complete && imageEl.naturalWidth > 0) { resolve(); return; }
            const cleanup = () => {
              imageEl.removeEventListener("load", loaded);
              imageEl.removeEventListener("error", failed);
            };
            const loaded = () => { cleanup(); resolve(); };
            const failed = () => { cleanup(); reject(new Error("This image could not be decoded. Try PNG, JPG, WebP, or GIF.")); };
            imageEl.addEventListener("load", loaded);
            imageEl.addEventListener("error", failed);
          });
          const { width, height } = fitMediaSize(imageEl.naturalWidth, imageEl.naturalHeight);
          videoCanvas.width = width;
          videoCanvas.height = height;
          videoCtx.clearRect(0, 0, width, height);
          videoCtx.drawImage(imageEl, 0, 0, width, height);
          sendCanvasFrame(width, height, true);
        }

        document.getElementById("fileName").textContent = file.name;
        document.getElementById("fileName").title = file.name;
        sendToParent({ type: "imageLoaded", name: file.name, animated });
        rememberFile(file);
      } else {
        mediaKind = "video";
        if (imageEl) {
          imageEl.style.display = "none";
          imageEl.removeAttribute("src");
        }
        if (videoEl) videoEl.style.display = "block";
        await new Promise((resolve, reject) => {
          const cleanup = () => {
            videoEl.removeEventListener("loadeddata", loaded);
            videoEl.removeEventListener("error", failed);
          };
          const loaded = () => { cleanup(); resolve(); };
          const failed = () => { cleanup(); reject(new Error("This video could not be decoded. Try an MP4 or WebM file.")); };
          videoEl.addEventListener("loadeddata", loaded);
          videoEl.addEventListener("error", failed);
          videoEl.preload = "auto";
          videoEl.src = currentObjectUrl;
          // Start decoding before waiting for loadeddata, including in an iframe.
          videoEl.play().catch(() => {});
        });
        document.getElementById("fileName").textContent = file.name;
        document.getElementById("fileName").title = file.name;
        document.getElementById("dropZone").style.display = "none";
        document.getElementById("playerWrap").style.display = "flex";
        sendToParent({ type: "videoLoaded", name: file.name });
        rememberFile(file);
      }
    } else {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (running) {
        sendToParent({ type: "reloadWad", name: file.name, lastModified: file.lastModified, buffer: bytes.buffer }, [bytes.buffer]);
      } else if (await bootChocolateDoom(file.name, bytes)) {
        rememberFile(file);
      }
    }
  } catch (error) {
    notify(error.message);
    sendToParent({ type: "error", message: error.message });
  } finally {
    importing = false;
  }
}

async function openHistoryFile(id) {
  try {
    const entry = await HolDOMHistory.get(id);
    if (!entry) throw new Error("This file is no longer in history. Choose it from your device again.");
    if (entry.engine !== engine) {
      sendToParent({ type: "playHistory", id: entry.id, engine: entry.engine });
      return;
    }
    await openImportedFile(entry.file);
  } catch (error) {
    notify(error.message);
    sendToParent({ type: "error", message: error.message });
  }
}

function showPanel(panel) {
  const next = ["player", "controls", "history"].includes(panel) ? panel : "player";
  document.body.dataset.panel = next;
  listeningActionId = null;
  if (next === "history") HolDOMHistory.render(document.getElementById("runnerHistory"), item => openHistoryFile(item.id));
  if (next === "controls") {
    if (engine === "retro") renderKeyList("retroKeysList", RETRO_ACTIONS, retroBindings);
    else renderKeyList("keysList", DOOM_ACTIONS, doomBindings);
  }
  sendToParent({ type: "resizeHud", height: next === "controls" ? 330 : next === "history" ? 320 : 228 });
}

async function initialize() {
  if (engine === "video") initVideoPlayer();
  else if (engine === "retro") initRetroApp();
  else await initDoomApp();
  if (params.has("history")) await openHistoryFile(params.get("history"));
}
initialize().catch(error => {
  notify(error.message);
  sendToParent({ type: "error", message: error.message });
});
