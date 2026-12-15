(() => {
  if (window.__DOOM_EVERYWHERE_LOADED__) return;
  window.__DOOM_EVERYWHERE_LOADED__ = true;

  const DOOM_WIDTH = 160;
  const DOOM_HEIGHT = 100;

  const RETRO_DEFAULT_W = 160;
  const RETRO_DEFAULT_H = 144;

  const VID_WIDTH = 96;
  const VID_HEIGHT = 72;

  const TRANSPARENT_GIF =
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

  let mode = "idle"; // "idle" | "picking" | "running"
  let activeEngine = "doom"; // "doom" | "retro" | "video"
  let paused = false;
  let colorMode = "palette"; // "rgb" | "grayscale" | "palette"
  let hdMode = true; // Controls HD subdivision on both GitHub/GitLab and normal tables/divs
  let hdDensity = 2; // 1..5 slider level when HD is enabled
  let displayOpacity = 100; // 15..100 display opacity percentage
  let preserveContent = true;
  let adaptiveContrast = false;
  let preserveGaps = false;
  let maintainAspect = false;
  let pauseInactiveTabs = true;
  let muteInactiveTabs = true;
  let autoPausedByTab = false;
  let autoMutedByTab = false;
  let lowFpsStreak = 0;
  let fpsWarningEl = null;
  let showPreview = false;
  let pendingCustomWad = null; // { name, buffer, lastModified }
  let pendingPickWad = false;
  let pendingHistoryId = null;
  let retargeting = false;
  let retargetWasPaused = false;
  let runnerPanel = null;
  let panelButtons = {};
  let syncHudSettings = () => {};

  function currentSettings() {
    return { colorMode, hdMode, hdDensity, displayOpacity, preserveContent, adaptiveContrast, preserveGaps, maintainAspect, pauseInactiveTabs, muteInactiveTabs };
  }

  function clearAdaptiveContrast() {
    for (const ov of subGridOverlays) {
      if (ov.container && ov.contrastMode) {
        ov.container.removeAttribute("data-holdom-contrast");
        ov.contrastMode = null;
      }
    }
  }

  function syncOverlayOpacity() {
    const op = String(Math.max(0.15, Math.min(1, displayOpacity / 100)));
    for (const ov of subGridOverlays) {
      if (ov.overlay) ov.overlay.style.opacity = op;
    }
  }

  function applySettings(patch, persist = true) {
    const before = currentSettings();
    const next = HolDOMUI.normalize({ ...before, ...patch });
    ({ colorMode, hdMode, hdDensity, displayOpacity, preserveContent, adaptiveContrast, preserveGaps, maintainAspect, pauseInactiveTabs, muteInactiveTabs } = next);
    const rebuild = ["hdMode", "hdDensity", "preserveContent", "preserveGaps", "maintainAspect"].some(key => before[key] !== next[key]);
    if (rebuild && mode === "running") {
      rebuildGridForDensity();
      if (activeEngine === "video") postToRunner({ type: "resendFrame" });
    } else if (mode === "running") {
      if (before.displayOpacity !== next.displayOpacity) syncOverlayOpacity();
      if (!adaptiveContrast || !preserveContent) clearAdaptiveContrast();
      else if (before.adaptiveContrast !== next.adaptiveContrast) lastContrastTime = 0;
      if (activeEngine === "video" && (before.colorMode !== next.colorMode || before.displayOpacity !== next.displayOpacity || before.adaptiveContrast !== next.adaptiveContrast)) {
        postToRunner({ type: "resendFrame" });
      }
    }
    syncHudSettings();
    if (persist) {
      try {
        chrome.storage?.local?.set(currentSettings())?.catch?.(() => {});
      } catch {}
    }
  }

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    const patch = {};
    let hasChange = false;
    for (const key of Object.keys(currentSettings())) {
      if (changes[key] && changes[key].newValue !== undefined) {
        patch[key] = changes[key].newValue;
        hasChange = true;
      }
    }
    if (hasChange) applySettings(patch, false);
  });

  // Defaults are copied only when a new session starts. HUD changes stay in
  // this content-script instance; storage events never mutate a running tab.
  async function sessionDefaults(provided) {
    if (provided) return HolDOMUI.normalize(provided);
    try {
      return HolDOMUI.normalize(await chrome.storage?.local?.get(HolDOMUI.defaults));
    } catch { return { ...HolDOMUI.defaults }; }
  }

  // Picker state
  let hoveredEl = null;
  let previewMatches = [];
  let pickerMode = "single"; // "single" | "group" | "box"
  const customSelectedEls = new Set();
  let pickerUndoStack = [];
  let pickerRedoStack = [];
  let stagedSelector = null;
  let stagedLabel = "";
  let boxDragging = false;
  let boxStartX = 0;
  let boxStartY = 0;
  let boxOverlayEl = null;
  let pickerBanner = null;
  let styleEl = null;

  // Runner state
  let runnerIframe = null;
  let hudEl = null;
  let savedHudPos = null;
  let previewBtnEl = null;
  let videoPlayBtnEl = null;
  let videoMuteBtnEl = null;
  let videoSliderEl = null;
  let videoTimeEl = null;
  let videoSeeking = false;
  let isStaticImage = false;
  let videoMuted = false;
  let pixels = []; // { el, isSvg, x0, y0, x1, y1, origBg, origFill, origTransition, imgRestore, hiddenImgs }
  let pixelElSet = new Set();
  let subGridOverlays = []; // { overlay, container, origPosition, origOverflow, hiddenEls }
  let nativePalette = []; // sorted dark -> light rgb strings captured from the grid
  let themeObserver = null;
  let themeMediaQuery = null;
  let themeMediaHandler = null;
  let activeMatchLabel = "";
  let activeSelector = null;
  let activeSrcWidth = DOOM_WIDTH;
  let activeSrcHeight = DOOM_HEIGHT;
  let detachedSince = 0;
  let frameCount = 0;
  let lastFpsTime = 0;

  function ensureStyles() {
    HolDOMUI.installStyles();
    if (styleEl && document.head.contains(styleEl)) return;
    styleEl = document.createElement("style");
    styleEl.setAttribute("data-doom-everywhere-ui", "true");
    styleEl.textContent = `
      @keyframes holdom-surface-in {
        from { opacity: 0; translate: 0 8px; }
        to { opacity: 1; translate: 0 0; }
      }
      [data-holdom-surface] {
        animation: holdom-surface-in 360ms cubic-bezier(.22, 1.5, .45, 1);
      }
      [data-holdom-surface] button {
        transition: transform 240ms cubic-bezier(.22, 1.5, .45, 1), background 160ms;
        min-width: 0 !important;
        min-height: 0 !important;
        box-sizing: border-box !important;
        white-space: nowrap !important;
        text-transform: none !important;
        letter-spacing: normal !important;
      }
      [data-holdom-surface] button:active { transform: scale(.94); }
      [data-holdom-surface] button:focus-visible {
        outline: 2px solid #ffc05a;
        outline-offset: 3px;
      }
      @media (prefers-reduced-motion: reduce) {
        [data-holdom-surface], [data-holdom-surface] * {
          animation: none !important;
          transition: none !important;
        }
        [data-holdom-surface] button:active { transform: none; }
      }
      [data-doom-picker-primary="true"] {
        outline: 2px solid #ff3b30 !important;
        outline-offset: 0px !important;
        cursor: crosshair !important;
      }
      [data-doom-picker-match="true"] {
        outline: 1px solid rgba(255, 149, 0, 0.75) !important;
        outline-offset: 0px !important;
        cursor: crosshair !important;
      }
      [data-doom-picker-selected="true"] {
        outline: 2px solid #22c55e !important;
        outline-offset: 0px !important;
        box-shadow: inset 0 0 0 2px rgba(34, 197, 94, 0.35) !important;
        cursor: pointer !important;
      }
      svg [data-doom-picker-primary="true"] {
        stroke: #ff3b30 !important;
        stroke-width: 2px !important;
      }
      svg [data-doom-picker-match="true"] {
        stroke: #ff9500 !important;
        stroke-width: 1px !important;
      }
      svg [data-doom-picker-selected="true"] {
        stroke: #22c55e !important;
        stroke-width: 2px !important;
      }
      [data-doom-everywhere-ui] svg,
      [data-doom-everywhere-ui] svg * {
        fill: none !important;
      }
      [data-doom-everywhere-ui] svg [data-fill="current"] {
        fill: currentColor !important;
      }
      [data-holdom-contrast="light"],
      [data-holdom-contrast="light"] :is(a, p, span, h1, h2, h3, h4, h5, h6, li, td, th, label, strong, em, small, code) {
        color: #f4f4f5 !important;
        text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85) !important;
      }
      [data-holdom-contrast="dark"],
      [data-holdom-contrast="dark"] :is(a, p, span, h1, h2, h3, h4, h5, h6, li, td, th, label, strong, em, small, code) {
        color: #09090b !important;
        text-shadow: 0 1px 2px rgba(255, 255, 255, 0.8) !important;
      }
    `;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  function isOwnUi(el) {
    return el && el.closest && Boolean(el.closest("[data-doom-everywhere-ui]"));
  }

  function getCleanClasses(el) {
    if (!el || !el.classList) return [];
    return Array.from(el.classList).filter((c) => c && !c.startsWith("doom-everywhere-"));
  }

  function isVisible(el) {
    const rect = el.getBoundingClientRect();
    return rect.width > 0.5 && rect.height > 0.5;
  }

  function querySameClassElements(pickedEl) {
    const tag = pickedEl.tagName.toLowerCase();
    const classes = getCleanClasses(pickedEl);
    const scopeContainer = pickedEl.closest('svg, table, [role="table"], [role="grid"]');
    const searchRoots = scopeContainer ? [scopeContainer, document] : [document];

    if (classes.length === 0) return null;

    // 1. Exact class-set match with same tag
    const exactSel = `${tag}.${classes.map((c) => CSS.escape(c)).join(".")}`;
    for (const root of searchRoots) {
      const candidates = Array.from(root.querySelectorAll(exactSel)).filter(isVisible);
      if (candidates.length >= 2) {
        return { matched: candidates, label: `.${classes.join(".")}`, selector: exactSel };
      }
    }

    // 2. Single shared class with same tag (handles modifier classes like .active / .today / .level-2)
    let best = [];
    let bestClass = classes[0];
    let bestSel = "";
    for (const root of searchRoots) {
      for (const cls of classes) {
        const sel = `${tag}.${CSS.escape(cls)}`;
        const candidates = Array.from(root.querySelectorAll(sel)).filter(isVisible);
        if (candidates.length > best.length) {
          best = candidates;
          bestClass = cls;
          bestSel = sel;
        }
      }
      if (best.length >= 2) break;
    }
    if (best.length >= 2) {
      return { matched: best, label: `.${bestClass}`, selector: bestSel };
    }

    // 3. Any element sharing the class name regardless of tag
    for (const cls of classes) {
      const sel = `.${CSS.escape(cls)}`;
      const candidates = Array.from(document.querySelectorAll(sel)).filter(isVisible);
      if (candidates.length > best.length) {
        best = candidates;
        bestClass = cls;
        bestSel = sel;
      }
    }
    if (best.length >= 1) {
      return { matched: best, label: `.${bestClass}`, selector: bestSel };
    }

    return null;
  }

  function findPixelElements(target) {
    if (!target || target === document.body || target === document.documentElement || isOwnUi(target)) {
      return null;
    }

    // Case 1: The hovered element itself has a class (e.g. GitLab <rect class="user-contrib-cell">,
    // GitHub <td class="ContributionCalendar-day">, or CSS grid cell <div class="cell">).
    const directMatch = querySameClassElements(target);
    if (directMatch && directMatch.matched.length >= 2) {
      return {
        matched: directMatch.matched,
        label: `${directMatch.label} (${directMatch.matched.length} cells)`,
        selector: directMatch.selector,
      };
    }

    // Case 2: User hovered an SVG shape without a class (e.g. plain <rect> inside contribution <svg>)
    if (target instanceof SVGElement) {
      const svg = target.closest("svg");
      if (svg) {
        const sameTag = Array.from(svg.querySelectorAll(target.tagName.toLowerCase())).filter(isVisible);
        if (sameTag.length >= 2) {
          return {
            matched: sameTag,
            label: `svg ${target.tagName.toLowerCase()} (${sameTag.length} cells)`,
          };
        }
      }
    }

    // Case 2b: User hovered an <img> without a shared class — match all visible <img> thumbnails on the page
    if (target.tagName === "IMG") {
      const imgs = Array.from(document.querySelectorAll("img")).filter((img) => {
        if (isOwnUi(img)) return false;
        const r = img.getBoundingClientRect();
        return r.width >= 32 && r.height >= 32;
      });
      if (imgs.length >= 2) {
        return {
          matched: imgs,
          label: `img (${imgs.length} images)`,
        };
      }
    }

    // Case 3: User hovered a cell inside a <tr> (or the <tr> itself) — find all matching <tr> rows
    // sharing the same class name (or same tbody) and collect all their cells as pixels!
    const tr = target.closest("tr");
    if (tr) {
      const rowMatch = querySameClassElements(tr);
      let rows = rowMatch ? rowMatch.matched : null;
      let rowLabel = rowMatch ? rowMatch.label : "";

      if (!rows || rows.length < 2) {
        const tbody = tr.closest("tbody");
        const table = tr.closest("table");
        const scope = tbody || table || tr.parentElement;
        rows = scope
          ? Array.from(scope.querySelectorAll("tr")).filter((r) => isVisible(r) && (tbody || !r.closest("thead")))
          : [tr];
        rowLabel = tbody ? "tbody > tr" : "table > tr";
      }

      const cells = [];
      for (const r of rows) {
        for (const child of r.children) {
          if ((child.tagName === "TD" || child.tagName === "TH") && isVisible(child)) {
            cells.push(child);
          }
        }
      }

      if (cells.length > 0) {
        return {
          matched: cells,
          label: `${rowLabel} (${rows.length} rows, ${cells.length} cells)`,
          selector: rowMatch?.selector ? `${rowMatch.selector} > td, ${rowMatch.selector} > th` : null,
        };
      }
    }

    // Case 4: Fallback — direct match (even if 1) or same-tag siblings
    if (directMatch && directMatch.matched.length > 0) {
      return {
        matched: directMatch.matched,
        label: `${directMatch.label} (${directMatch.matched.length} cells)`,
      };
    }

    const parent = target.parentElement;
    if (parent) {
      const siblings = Array.from(parent.children).filter(
        (ch) => ch.tagName === target.tagName && isVisible(ch)
      );
      if (siblings.length > 0) {
        return {
          matched: siblings,
          label: `${target.tagName.toLowerCase()} (${siblings.length} cells)`,
        };
      }
    }

    return { matched: [target], label: `${target.tagName.toLowerCase()} (1 cell)` };
  }

  function clearPickerHighlights() {
    if (hoveredEl) {
      hoveredEl.removeAttribute("data-doom-picker-primary");
      hoveredEl = null;
    }
    for (const el of previewMatches) {
      el.removeAttribute("data-doom-picker-match");
      el.removeAttribute("data-doom-picker-primary");
    }
    previewMatches = [];
  }

  function clearCustomSelection() {
    for (const el of customSelectedEls) {
      el.removeAttribute("data-doom-picker-selected");
    }
    customSelectedEls.clear();
    stagedSelector = null;
    stagedLabel = "";
  }

  function applyPickerSnapshot(snap) {
    clearCustomSelection();
    for (const el of snap.els) {
      if (el && el.isConnected) {
        customSelectedEls.add(el);
        el.setAttribute("data-doom-picker-selected", "true");
      }
    }
    stagedSelector = snap.selector || null;
    stagedLabel = snap.label || "";
    updatePickerActionBtns();
  }

  function pushPickerUndo() {
    pickerUndoStack.push({
      els: Array.from(customSelectedEls),
      selector: stagedSelector,
      label: stagedLabel,
    });
    if (pickerUndoStack.length > 50) pickerUndoStack.shift();
    pickerRedoStack = [];
  }

  function undoPicker() {
    if (pickerUndoStack.length === 0) return;
    pickerRedoStack.push({
      els: Array.from(customSelectedEls),
      selector: stagedSelector,
      label: stagedLabel,
    });
    const prev = pickerUndoStack.pop();
    applyPickerSnapshot(prev);
    const engineTitle =
      activeEngine === "video" ? "MEDIA PICKER" : activeEngine === "retro" ? "RETRO ROM PICKER" : "DOOM PICKER";
    updatePickerBanner(`${engineTitle} — Undid (${customSelectedEls.size} selected)`);
  }

  function redoPicker() {
    if (pickerRedoStack.length === 0) return;
    pickerUndoStack.push({
      els: Array.from(customSelectedEls),
      selector: stagedSelector,
      label: stagedLabel,
    });
    const next = pickerRedoStack.pop();
    applyPickerSnapshot(next);
    const engineTitle =
      activeEngine === "video" ? "MEDIA PICKER" : activeEngine === "retro" ? "RETRO ROM PICKER" : "DOOM PICKER";
    updatePickerBanner(`${engineTitle} — Redid (${customSelectedEls.size} selected)`);
  }

  function updatePickerActionBtns() {
    if (!pickerBanner) return;
    const goBtn = pickerBanner.querySelector("#doom-picker-go");
    const clearBtn = pickerBanner.querySelector("#doom-picker-clear");
    const undoBtn = pickerBanner.querySelector("#doom-picker-undo");
    const redoBtn = pickerBanner.querySelector("#doom-picker-redo");
    const count = customSelectedEls.size;
    if (goBtn) {
      goBtn.disabled = count === 0;
      goBtn.style.opacity = count === 0 ? "0.45" : "1";
      goBtn.style.cursor = count === 0 ? "default" : "pointer";
      goBtn.textContent = count > 0 ? `Play (${count})` : "Play";
    }
    if (clearBtn) {
      clearBtn.style.display = count > 0 ? "inline-flex" : "none";
    }
    if (undoBtn) {
      const canUndo = pickerUndoStack.length > 0;
      undoBtn.disabled = !canUndo;
      undoBtn.style.opacity = canUndo ? "1" : "0.35";
      undoBtn.style.cursor = canUndo ? "pointer" : "default";
    }
    if (redoBtn) {
      const canRedo = pickerRedoStack.length > 0;
      redoBtn.disabled = !canRedo;
      redoBtn.style.opacity = canRedo ? "1" : "0.35";
      redoBtn.style.cursor = canRedo ? "pointer" : "default";
    }
  }

  function launchStagedSelection() {
    if (customSelectedEls.size === 0) return;
    const list = Array.from(customSelectedEls).filter((el) => el.isConnected);
    if (list.length === 0) return;
    const label = stagedLabel || `Custom (${list.length} elements)`;
    const sel = stagedSelector;
    launchOnSelection(list, label, sel);
  }

  function createPickerBanner() {
    removePickerBanner();
    pickerBanner = document.createElement("div");
    pickerBanner.setAttribute("data-doom-everywhere-ui", "true");
    pickerBanner.setAttribute("data-holdom-surface", "picker");
    pickerBanner.setAttribute("role", "region");
    pickerBanner.setAttribute("aria-label", "holDOM display picker");
    Object.assign(pickerBanner.style, {
      position: "fixed",
      top: "14px",
      left: "50%",
      transform: "translateX(-50%)",
      zIndex: "2147483647",
      background: "#121216",
      color: "#f5f5f7",
      border: "1px solid #b08444",
      borderRadius: "14px",
      maxWidth: "calc(100vw - 28px)",
      padding: "8px 14px",
      fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      fontSize: "12px",
      fontWeight: "600",
      boxShadow: "0 10px 30px rgba(0,0,0,0.5)",
      display: "flex",
      alignItems: "center",
      flexWrap: "wrap",
      gap: "8px",
      pointerEvents: "auto",
    });

    const modeGroup = document.createElement("div");
    Object.assign(modeGroup.style, {
      display: "inline-flex",
      background: "#1c1c22",
      border: "1px solid #2e2e38",
      borderRadius: "8px",
      padding: "2px",
      gap: "2px",
    });

    const modeBtns = {};
    const modes = [
      { id: "single", label: "Single", title: "Click to add/remove 1 individual element" },
      { id: "group", label: "Group", title: "Click to add/remove a whole same-class group" },
      { id: "box", label: "Box", title: "Drag a rectangle to select elements inside (Alt+drag to remove)" },
    ];
    const refreshModeButtons = () => {
      for (const m of modes) {
        const b = modeBtns[m.id];
        const active = pickerMode === m.id;
        b.style.background = active ? "rgba(255, 192, 90, 0.18)" : "transparent";
        b.style.color = active ? "#ffc05a" : "#a1a1aa";
        b.style.borderColor = active ? "rgba(255, 192, 90, 0.5)" : "transparent";
      }
      updatePickerActionBtns();
    };

    for (const m of modes) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = m.label;
      b.title = m.title;
      Object.assign(b.style, {
        border: "1px solid transparent",
        borderRadius: "6px",
        padding: "3px 9px",
        fontSize: "11px",
        fontWeight: "700",
        cursor: "pointer",
      });
      b.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        pickerMode = m.id;
        clearPickerHighlights();
        refreshModeButtons();
        const engineTitle =
          activeEngine === "video" ? "MEDIA PICKER" : activeEngine === "retro" ? "RETRO ROM PICKER" : "DOOM PICKER";
        updatePickerBanner(
          `${engineTitle} — ${pickerMode === "box" ? "Drag a box to select (Alt+drag to remove)" : pickerMode === "single" ? "Single tool" : "Group tool"} (${customSelectedEls.size} selected)`
        );
      });
      modeBtns[m.id] = b;
      modeGroup.appendChild(b);
    }

    const textSpan = document.createElement("span");
    textSpan.id = "doom-picker-status";
    textSpan.setAttribute("aria-live", "polite");
    const H = globalThis.HolDOMStrings?.COPY?.hud;
    const engineTitle =
      activeEngine === "video" ? "MEDIA PICKER" : activeEngine === "retro" ? "RETRO ROM PICKER" : "DOOM PICKER";
    textSpan.textContent = `${engineTitle} — ${H?.pickerIdle || "Click to select elements, then press Play (ESC to cancel)"}`;

    const mkHistBtn = (id, label, title, onClick) => {
      const btn = document.createElement("button");
      btn.id = id;
      btn.type = "button";
      btn.textContent = label;
      btn.title = title;
      Object.assign(btn.style, {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: "transparent",
        color: "#d4d4d8",
        border: "1px solid #3f3f46",
        borderRadius: "6px",
        padding: "3px 7px",
        fontSize: "12px",
        fontWeight: "700",
        lineHeight: "1.1",
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        onClick();
      });
      return btn;
    };
    const undoBtn = mkHistBtn("doom-picker-undo", "↶", "Undo (Ctrl+Z)", undoPicker);
    const redoBtn = mkHistBtn("doom-picker-redo", "↷", "Redo (Ctrl+Y)", redoPicker);

    const clearBtn = document.createElement("button");
    clearBtn.id = "doom-picker-clear";
    clearBtn.type = "button";
    clearBtn.textContent = "Clear";
    Object.assign(clearBtn.style, {
      display: "none",
      alignItems: "center",
      background: "transparent",
      color: "#a1a1aa",
      border: "1px solid #3f3f46",
      borderRadius: "6px",
      padding: "4px 8px",
      cursor: "pointer",
      fontSize: "11px",
      fontWeight: "600",
    });
    clearBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (customSelectedEls.size === 0) return;
      pushPickerUndo();
      clearCustomSelection();
      updatePickerActionBtns();
      updatePickerBanner(`${engineTitle} — Selection cleared (Ctrl+Z to undo)`);
    });

    const goBtn = document.createElement("button");
    goBtn.id = "doom-picker-go";
    goBtn.type = "button";
    Object.assign(goBtn.style, {
      display: "inline-flex",
      alignItems: "center",
      background: "#ffc05a",
      color: "#1a1308",
      border: "none",
      borderRadius: "6px",
      padding: "4px 10px",
      cursor: "default",
      fontSize: "12px",
      fontWeight: "700",
    });
    goBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      launchStagedSelection();
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "Cancel";
    Object.assign(cancelBtn.style, {
      background: "#2a2a32",
      color: "#fff",
      border: "1px solid #444",
      borderRadius: "6px",
      padding: "4px 10px",
      cursor: "pointer",
      fontSize: "12px",
      fontWeight: "600",
    });
    cancelBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      stopPicker();
    });

    pickerBanner.appendChild(modeGroup);
    pickerBanner.appendChild(textSpan);
    pickerBanner.appendChild(undoBtn);
    pickerBanner.appendChild(redoBtn);
    pickerBanner.appendChild(clearBtn);
    pickerBanner.appendChild(goBtn);
    pickerBanner.appendChild(cancelBtn);
    refreshModeButtons();
    document.body.appendChild(pickerBanner);
  }

  function updatePickerBanner(text) {
    if (!pickerBanner) return;
    const span = pickerBanner.querySelector("#doom-picker-status");
    if (span) span.textContent = text;
  }

  function removePickerBanner() {
    if (pickerBanner && pickerBanner.parentNode) {
      pickerBanner.parentNode.removeChild(pickerBanner);
    }
    pickerBanner = null;
  }

  function launchOnSelection(matched, label, selector) {
    const chosenEngine = activeEngine;
    const changingDisplay = retargeting;
    stopPicker(false);
    if (changingDisplay) {
      const oldElements = Array.from(pixelElSet).filter(el => el.isConnected);
      const oldColorMode = colorMode;
      restorePixels();
      if (buildPixelGrid(matched, activeSrcWidth, activeSrcHeight)) {
        activeMatchLabel = label;
        activeSelector = selector || null;
        const target = hudEl?.querySelector(".holdom-target");
        if (target) target.textContent = `Target: ${label}`;
        startThemeWatcher();
        if (pendingHistoryId) {
          postToRunner({ type: "loadHistory", id: pendingHistoryId });
          pendingHistoryId = null;
        }
      } else {
        buildPixelGrid(oldElements, activeSrcWidth, activeSrcHeight);
      }
      colorMode = oldColorMode;
      syncHudSettings();
      if (activeEngine === "video") postToRunner({ type: "resendFrame" });
      return;
    }
    if (chosenEngine === "video") {
      startVideoOnPixels(matched, label, selector || null);
    } else if (chosenEngine === "retro") {
      startRetroOnPixels(matched, label, selector || null);
    } else {
      startDoomOnPixels(matched, label, selector || null);
    }
  }

  function onPickerMouseMove(e) {
    if (mode !== "picking") return;
    const target = e.target;
    if (target === hoveredEl || isOwnUi(target)) return;

    clearPickerHighlights();
    const H = globalThis.HolDOMStrings?.COPY?.hud;
    const engineTitle =
      activeEngine === "video" ? "MEDIA PICKER" : activeEngine === "retro" ? "RETRO ROM PICKER" : "DOOM PICKER";

    if (pickerMode === "box") return;

    if (pickerMode === "single") {
      if (!target || target === document.body || target === document.documentElement || !isVisible(target)) return;
      hoveredEl = target;
      previewMatches = [target];
      target.setAttribute("data-doom-picker-primary", "true");
      const tag = target.tagName.toLowerCase();
      const isSel = customSelectedEls.has(target);
      updatePickerBanner(`${engineTitle} — Click to ${isSel ? "remove" : "add"} <${tag}> (${customSelectedEls.size} selected)`);
      return;
    }

    const result = findPixelElements(target);
    if (!result) {
      updatePickerBanner(`${engineTitle} — ${H?.pickerIdle || "Click to select elements, then press Play (ESC to cancel)"}`);
      return;
    }

    hoveredEl = target;
    previewMatches = result.matched;

    for (const el of result.matched) {
      if (el === target) {
        el.setAttribute("data-doom-picker-primary", "true");
      } else {
        el.setAttribute("data-doom-picker-match", "true");
      }
    }

    const isSel = customSelectedEls.has(target);
    updatePickerBanner(`${engineTitle} — Click to ${isSel ? "remove" : "add"} ${result.label} (${customSelectedEls.size} selected)`);
  }

  function removeBoxOverlay() {
    if (boxOverlayEl && boxOverlayEl.parentNode) {
      boxOverlayEl.parentNode.removeChild(boxOverlayEl);
    }
    boxOverlayEl = null;
    boxDragging = false;
  }

  function findElementsInBox(left, top, right, bottom) {
    const bw = right - left;
    const bh = bottom - top;
    if (bw < 6 || bh < 6) return [];
    const candidates = [];
    const all = document.body.querySelectorAll("*");
    for (const el of all) {
      if (isOwnUi(el) || !isVisible(el)) continue;
      const tag = el.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "LINK" || tag === "META" || tag === "BR" || tag === "HR") continue;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const centerInside = cx >= left && cx <= right && cy >= top && cy <= bottom;
      if (!centerInside) continue;
      if (r.width > bw * 1.6 && r.height > bh * 1.6) continue;
      candidates.push(el);
    }
    const candSet = new Set(candidates);
    return candidates.filter((el) => {
      for (const other of candSet) {
        if (other !== el && el.contains(other)) return false;
      }
      return true;
    });
  }

  function onPickerMouseDown(e) {
    if (mode !== "picking" || pickerMode !== "box") return;
    if (e.button !== 0 || isOwnUi(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    removeBoxOverlay();
    boxDragging = true;
    boxStartX = e.clientX;
    boxStartY = e.clientY;
    boxOverlayEl = document.createElement("div");
    boxOverlayEl.setAttribute("data-doom-everywhere-ui", "true");
    Object.assign(boxOverlayEl.style, {
      position: "fixed",
      left: `${boxStartX}px`,
      top: `${boxStartY}px`,
      width: "0px",
      height: "0px",
      border: e.altKey ? "2px dashed #f87171" : "2px dashed #ffc05a",
      background: e.altKey ? "rgba(248, 113, 113, 0.14)" : "rgba(255, 192, 90, 0.14)",
      borderRadius: "4px",
      pointerEvents: "none",
      zIndex: "2147483646",
    });
    document.body.appendChild(boxOverlayEl);
  }

  function onPickerBoxMove(e) {
    if (!boxDragging || !boxOverlayEl) return;
    const x0 = Math.min(boxStartX, e.clientX);
    const y0 = Math.min(boxStartY, e.clientY);
    const x1 = Math.max(boxStartX, e.clientX);
    const y1 = Math.max(boxStartY, e.clientY);
    boxOverlayEl.style.left = `${x0}px`;
    boxOverlayEl.style.top = `${y0}px`;
    boxOverlayEl.style.width = `${x1 - x0}px`;
    boxOverlayEl.style.height = `${y1 - y0}px`;
  }

  function onPickerMouseUp(e) {
    if (!boxDragging) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const x0 = Math.min(boxStartX, e.clientX);
    const y0 = Math.min(boxStartY, e.clientY);
    const x1 = Math.max(boxStartX, e.clientX);
    const y1 = Math.max(boxStartY, e.clientY);
    removeBoxOverlay();

    const hits = findElementsInBox(x0, y0, x1, y1);
    if (hits.length === 0) return;
    pushPickerUndo();
    const removing = e.altKey;
    for (const el of hits) {
      if (removing) {
        customSelectedEls.delete(el);
        el.removeAttribute("data-doom-picker-selected");
      } else {
        customSelectedEls.add(el);
        el.setAttribute("data-doom-picker-selected", "true");
      }
    }
    stagedSelector = null;
    stagedLabel = "";
    updatePickerActionBtns();
    const engineTitle =
      activeEngine === "video" ? "MEDIA PICKER" : activeEngine === "retro" ? "RETRO ROM PICKER" : "DOOM PICKER";
    updatePickerBanner(`${engineTitle} — ${removing ? "Removed" : "Added"} ${hits.length} (${customSelectedEls.size} selected)`);
  }

  function onPickerClick(e) {
    if (mode !== "picking") return;
    if (isOwnUi(e.target)) return;
    if (pickerMode === "box") {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      return;
    }

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    const target = e.target;
    if (!target || target === document.body || target === document.documentElement) return;

    const engineTitle =
      activeEngine === "video" ? "MEDIA PICKER" : activeEngine === "retro" ? "RETRO ROM PICKER" : "DOOM PICKER";

    if (pickerMode === "single" || e.altKey) {
      pushPickerUndo();
      if (customSelectedEls.has(target)) {
        customSelectedEls.delete(target);
        target.removeAttribute("data-doom-picker-selected");
      } else {
        customSelectedEls.add(target);
        target.setAttribute("data-doom-picker-selected", "true");
      }
      stagedSelector = null;
      stagedLabel = "";
      updatePickerActionBtns();
      updatePickerBanner(`${engineTitle} — ${customSelectedEls.size} selected (press Play or Enter)`);
      return;
    }

    const result = findPixelElements(target);
    if (!result || result.matched.length === 0) return;

    pushPickerUndo();
    const removing = customSelectedEls.has(target);
    const wasEmpty = customSelectedEls.size === 0;
    for (const el of result.matched) {
      if (removing) {
        customSelectedEls.delete(el);
        el.removeAttribute("data-doom-picker-selected");
      } else {
        customSelectedEls.add(el);
        el.setAttribute("data-doom-picker-selected", "true");
      }
    }
    if (!removing && wasEmpty) {
      stagedSelector = result.selector || null;
      stagedLabel = result.label || "";
    } else {
      stagedSelector = null;
      stagedLabel = "";
    }
    updatePickerActionBtns();
    updatePickerBanner(`${engineTitle} — ${customSelectedEls.size} selected (switch to Single to tweak, or press Play / Enter)`);
  }

  function onPickerKeyDown(e) {
    if (mode !== "picking") return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      stopPicker();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) redoPicker();
      else undoPicker();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      e.stopPropagation();
      redoPicker();
    } else if (e.key === "Enter" && customSelectedEls.size > 0) {
      e.preventDefault();
      e.stopPropagation();
      launchStagedSelection();
    }
  }

  async function startPicker(engine = activeEngine, defaults = null) {
    if (mode === "picking") stopPicker();
    const preserveRunner = mode === "running" && runnerIframe && hudEl && engine === activeEngine;
    if (preserveRunner) {
      retargeting = true;
      retargetWasPaused = paused;
      for (const code of GAME_KEYS) postToRunner({ type: "domKey", eventType: "keyup", code });
      postToRunner({ type: "pause", paused: true });
    } else {
      stopDoom();
      applySettings(await sessionDefaults(defaults));
    }
    activeEngine = engine === "video" ? "video" : engine === "retro" ? "retro" : "doom";
    pendingPickWad = engine === "wad";
    ensureStyles();
    mode = "picking";
    pickerUndoStack = [];
    pickerRedoStack = [];
    clearCustomSelection();
    if (preserveRunner && pixelElSet.size > 0) {
      for (const el of pixelElSet) {
        if (el && el.isConnected) {
          customSelectedEls.add(el);
          el.setAttribute("data-doom-picker-selected", "true");
        }
      }
      stagedSelector = activeSelector;
      stagedLabel = activeMatchLabel;
    }
    createPickerBanner();
    if (customSelectedEls.size > 0) {
      const engineTitle =
        activeEngine === "video" ? "MEDIA PICKER" : activeEngine === "retro" ? "RETRO ROM PICKER" : "DOOM PICKER";
      updatePickerBanner(`${engineTitle} — ${customSelectedEls.size} active (click to add/remove, Clear, or Play)`);
    }

    document.addEventListener("mousemove", onPickerMouseMove, true);
    document.addEventListener("mousedown", onPickerMouseDown, true);
    document.addEventListener("mousemove", onPickerBoxMove, true);
    document.addEventListener("mouseup", onPickerMouseUp, true);
    document.addEventListener("click", onPickerClick, true);
    document.addEventListener("keydown", onPickerKeyDown, true);
  }

  function stopPicker(cancelled = true) {
    if (cancelled) pendingHistoryId = null;
    clearPickerHighlights();
    clearCustomSelection();
    removeBoxOverlay();
    pickerUndoStack = [];
    pickerRedoStack = [];
    removePickerBanner();
    document.removeEventListener("mousemove", onPickerMouseMove, true);
    document.removeEventListener("mousedown", onPickerMouseDown, true);
    document.removeEventListener("mousemove", onPickerBoxMove, true);
    document.removeEventListener("mouseup", onPickerMouseUp, true);
    document.removeEventListener("click", onPickerClick, true);
    document.removeEventListener("keydown", onPickerKeyDown, true);
    if (mode === "picking") {
      mode = retargeting ? "running" : "idle";
      if (retargeting) {
        paused = retargetWasPaused;
        postToRunner({ type: "pause", paused });
      }
    }
    retargeting = false;
  }

  function parseRgb(str) {
    if (!str) return null;
    if (str.startsWith("#") && str.length === 7) {
      return [
        parseInt(str.slice(1, 3), 16),
        parseInt(str.slice(3, 5), 16),
        parseInt(str.slice(5, 7), 16),
      ];
    }
    const m = str.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?/i);
    if (!m) return null;
    const alpha = m[4] !== undefined ? Number(m[4]) : 1;
    if (alpha <= 0.05) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function getPageBackgroundRgb(el) {
    let cur = el ? el.parentElement : null;
    while (cur && cur !== document.documentElement) {
      const rgb = parseRgb(window.getComputedStyle(cur).backgroundColor);
      if (rgb) return rgb;
      cur = cur.parentElement;
    }
    const bodyRgb = parseRgb(window.getComputedStyle(document.body).backgroundColor);
    if (bodyRgb) return bodyRgb;
    const htmlRgb = parseRgb(window.getComputedStyle(document.documentElement).backgroundColor);
    return htmlRgb || [255, 255, 255];
  }

  function luminance(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }

  function detectNativePalette(items, pageBg) {
    const firstEl = items[0]?.el;
    if (!firstEl) return null;
    const isDarkPage = luminance(pageBg[0], pageBg[1], pageBg[2]) < 128;

    // 1. GitHub: exact 5-level palette via untouched [data-level="0".."4"] (prefers legend cells)
    if (firstEl.hasAttribute("data-level") || firstEl.classList.contains("ContributionCalendar-day")) {
      const ghColors = [];
      for (let lvl = 0; lvl <= 4; lvl++) {
        const candidates = Array.from(document.querySelectorAll(`[data-level="${lvl}"]`));
        const sample = candidates.find((el) => !pixelElSet.has(el)) || candidates[0];
        if (sample) {
          const cs = window.getComputedStyle(sample);
          const rgb = parseRgb(sample instanceof SVGElement ? cs.fill : cs.backgroundColor);
          if (rgb) ghColors.push(`rgb(${rgb[0]},${rgb[1]},${rgb[2]})`);
        }
      }
      if (ghColors.length >= 4) return ghColors;
      return isDarkPage
        ? ["#161b22", "#0e4429", "#006d32", "#26a641", "#39d353"]
        : ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"];
    }

    // 2. GitLab: read the 5 legend <rect> squares in the contribution <svg> left-to-right
    if (firstEl.classList.contains("user-contrib-cell")) {
      const svg = firstEl.closest("svg");
      if (svg) {
        const legendRects = Array.from(svg.querySelectorAll("rect"))
          .filter((r) => !r.classList.contains("user-contrib-cell") && isVisible(r))
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        if (legendRects.length === 5) {
          const glColors = legendRects
            .map((r) => parseRgb(window.getComputedStyle(r).fill))
            .filter(Boolean)
            .map((rgb) => `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`);
          if (glColors.length === 5) return glColors;
        }
      }
      return isDarkPage
        ? ["#28272d", "#2c3e6b", "#3d5fa8", "#668ce0", "#a6bff5"]
        : ["#ededed", "#acd5f2", "#7fa8c9", "#527ba0", "#254e77"];
    }

    // Normal tables / grids: no native contribution palette (use RGB / B&W)
    return null;
  }

  function clearSubGridOverlays() {
    for (const ov of subGridOverlays) {
      if (ov.overlay && ov.overlay.parentNode) {
        ov.overlay.parentNode.removeChild(ov.overlay);
      }
      if (ov.hiddenEls) {
        for (const h of ov.hiddenEls) {
          if (h.origVis) h.el.style.setProperty("visibility", h.origVis, h.origVisPrio);
          else h.el.style.removeProperty("visibility");
        }
      }
      if (ov.container) {
        if (ov.origPosition) {
          ov.container.style.setProperty("position", ov.origPosition, ov.origPositionPrio);
        } else {
          ov.container.style.removeProperty("position");
        }
        if (ov.origOverflow) {
          ov.container.style.setProperty("overflow", ov.origOverflow, ov.origOverflowPrio);
        } else {
          ov.container.style.removeProperty("overflow");
        }
        if (ov.origIsolation !== undefined) {
          if (ov.origIsolation) {
            ov.container.style.setProperty("isolation", ov.origIsolation, ov.origIsolationPrio);
          } else {
            ov.container.style.removeProperty("isolation");
          }
        }
        ov.container.removeAttribute("data-holdom-contrast");
      }
    }
    subGridOverlays = [];
  }

  function isSubdividableContainer(el) {
    if (!el || el instanceof SVGElement) return false;
    const voidTags = new Set(["IMG", "INPUT", "BR", "HR", "CANVAS", "VIDEO", "IFRAME", "EMBED", "OBJECT"]);
    return !voidTags.has(el.tagName);
  }

  function buildPixelGrid(elements, srcWidth, srcHeight) {
    pixels = [];
    pixelElSet.clear();
    clearSubGridOverlays();
    const items = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const colorMap = new Map();

    for (const el of elements) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0.5 || rect.height <= 0.5) continue;

      if (rect.left < minX) minX = rect.left;
      if (rect.top < minY) minY = rect.top;
      if (rect.right > maxX) maxX = rect.right;
      if (rect.bottom > maxY) maxY = rect.bottom;

      const isSvg = el instanceof SVGElement;
      const computed = window.getComputedStyle(el);
      const rawColor = isSvg ? computed.fill : computed.backgroundColor;
      const rgb = parseRgb(rawColor);
      if (rgb) {
        const key = `${rgb[0]},${rgb[1]},${rgb[2]}`;
        const existing = colorMap.get(key);
        if (existing) {
          existing.count++;
        } else {
          colorMap.set(key, { rgb, lum: luminance(rgb[0], rgb[1], rgb[2]), css: `rgb(${key})`, count: 1 });
        }
      }

      items.push({ el, isSvg, rect });
    }

    if (items.length === 0) return false;

    pixelElSet = new Set(items.map((item) => item.el));

    const totalW = Math.max(1, maxX - minX);
    const totalH = Math.max(1, maxY - minY);

    const pageBg = getPageBackgroundRgb(items[0].el);
    nativePalette = detectNativePalette(items, pageBg);

    // Helper to compute aspect-ratio-aware UV mapping inside [minX..maxX, minY..maxY]
    const mapRectToSrc = (rx0, ry0, rx1, ry1) => {
      let u0 = (rx0 - minX) / totalW;
      let u1 = (rx1 - minX) / totalW;
      let v0 = (ry0 - minY) / totalH;
      let v1 = (ry1 - minY) / totalH;

      if (maintainAspect) {
        const gridAspect = totalW / totalH;
        const srcAspect = srcWidth / srcHeight;
        if (gridAspect > srcAspect) {
          const scale = srcAspect / gridAspect;
          const pad = (1 - scale) / 2;
          u0 = (u0 - pad) / scale;
          u1 = (u1 - pad) / scale;
        } else if (gridAspect < srcAspect) {
          const scale = gridAspect / srcAspect;
          const pad = (1 - scale) / 2;
          v0 = (v0 - pad) / scale;
          v1 = (v1 - pad) / scale;
        }
      }

      if (u1 <= 0 || u0 >= 1 || v1 <= 0 || v0 >= 1) {
        return { letterbox: true, x0: 0, y0: 0, x1: 1, y1: 1 };
      }

      const x0 = Math.max(0, Math.min(srcWidth - 1, Math.floor(Math.max(0, u0) * srcWidth)));
      const y0 = Math.max(0, Math.min(srcHeight - 1, Math.floor(Math.max(0, v0) * srcHeight)));
      const x1 = Math.max(x0 + 1, Math.min(srcWidth, Math.ceil(Math.min(1, u1) * srcWidth)));
      const y1 = Math.max(y0 + 1, Math.min(srcHeight, Math.ceil(Math.min(1, v1) * srcHeight)));
      return { letterbox: false, x0, y0, x1, y1 };
    };

    // On GitHub/GitLab contribution graphs, optionally replace the 53x7 squares with a crisp
    // HD grid of square contribution tiles aligned pixel-for-pixel over the graph!
    if (nativePalette && hdMode) {
      const hostGraph = items[0].el.closest("svg, table");
      const container = hostGraph && hostGraph.parentElement ? hostGraph.parentElement : items[0].el.parentElement;
      if (container) {
        const containerRect = container.getBoundingClientRect();
        const computed = window.getComputedStyle(container);
        const hiddenEls = items.map(({ el }) => {
          const rec = {
            el,
            origVis: el.style.getPropertyValue("visibility"),
            origVisPrio: el.style.getPropertyPriority("visibility"),
          };
          el.style.setProperty("visibility", "hidden", "important");
          return rec;
        });

        const ovRecord = {
          overlay: null,
          container,
          origPosition: container.style.getPropertyValue("position"),
          origPositionPrio: container.style.getPropertyPriority("position"),
          origOverflow: container.style.getPropertyValue("overflow"),
          origOverflowPrio: container.style.getPropertyPriority("overflow"),
          hiddenEls,
        };
        if (computed.position === "static") {
          container.style.setProperty("position", "relative", "important");
        }

        // Keep every HD tile a true 1:1 square; density slider (1..5) scales row count smoothly
        const HD_ROWS_BY_LEVEL = [10, 14, 20, 26, 32];
        const HD_ROWS = HD_ROWS_BY_LEVEL[Math.max(0, Math.min(4, hdDensity - 1))];
        const HD_COLS = Math.max(HD_ROWS, Math.round(HD_ROWS * (totalW / totalH)));
        const overlay = document.createElement("div");
        overlay.setAttribute("data-doom-everywhere-ui", "true");
        Object.assign(overlay.style, {
          position: "absolute",
          left: `${minX - containerRect.left}px`,
          top: `${minY - containerRect.top}px`,
          width: `${totalW}px`,
          height: `${totalH}px`,
          display: "grid",
          gridTemplateColumns: `repeat(${HD_COLS}, 1fr)`,
          gridTemplateRows: `repeat(${HD_ROWS}, 1fr)`,
          gap: preserveGaps ? "1px" : "0px",
          borderRadius: "4px",
          overflow: "hidden",
          contain: "strict",
          opacity: String(Math.max(0.15, Math.min(1, displayOpacity / 100))),
          pointerEvents: "none",
          zIndex: "2147483640",
        });

        const frag = document.createDocumentFragment();
        const tileW = totalW / HD_COLS;
        const tileH = totalH / HD_ROWS;
        for (let r = 0; r < HD_ROWS; r++) {
          const py0 = minY + r * tileH;
          const py1 = py0 + tileH;
          for (let c = 0; c < HD_COLS; c++) {
            const px0 = minX + c * tileW;
            const px1 = px0 + tileW;
            const m = mapRectToSrc(px0, py0, px1, py1);

            const tile = document.createElement("div");
            tile.style.width = "100%";
            tile.style.height = "100%";
            if (preserveGaps) tile.style.borderRadius = "1.5px";
            frag.appendChild(tile);

            pixels.push({
              el: tile,
              isSvg: false,
              letterbox: m.letterbox,
              x0: m.x0,
              y0: m.y0,
              x1: m.x1,
              y1: m.y1,
              origBg: "",
              origBgPrio: "",
              origFill: "",
              origFillPrio: "",
              origTrans: "",
              origTransPrio: "",
              imgRestore: null,
              hiddenImgs: null,
              isSubTile: true,
            });
          }
        }

        overlay.appendChild(frag);
        container.appendChild(overlay);
        ovRecord.overlay = overlay;
        subGridOverlays.push(ovRecord);
        return pixels.length > 0;
      }
    }

    // Auto-subdivide low-resolution grids (< 200 cells) on normal container elements (td, div, etc.)
    // when HD Resolution is enabled; density slider (1..5) scales the target pixel budget
    const shouldSubdivide =
      !nativePalette && hdMode && items.length < 200 && items.some((it) => isSubdividableContainer(it.el));
    const TARGET_PIXELS_BY_LEVEL = [600, 1400, 2200, 3600, 5200];
    const targetPixels = TARGET_PIXELS_BY_LEVEL[Math.max(0, Math.min(4, hdDensity - 1))];
    const squareTileSize = Math.max(5, Math.sqrt((totalW * totalH) / targetPixels));

    for (const { el, isSvg, rect } of items) {
      if (shouldSubdivide && isSubdividableContainer(el)) {
        const subCols = Math.max(1, Math.min(96, Math.round(rect.width / squareTileSize)));
        const subRows = Math.max(1, Math.min(72, Math.round(rect.height / squareTileSize)));

        if (subCols * subRows > 1) {
          const computed = window.getComputedStyle(el);
          subGridOverlays.push({
            overlay: null,
            container: el,
            origPosition: el.style.getPropertyValue("position"),
            origPositionPrio: el.style.getPropertyPriority("position"),
            origOverflow: el.style.getPropertyValue("overflow"),
            origOverflowPrio: el.style.getPropertyPriority("overflow"),
            origIsolation: el.style.getPropertyValue("isolation"),
            origIsolationPrio: el.style.getPropertyPriority("isolation"),
          });
          if (computed.position === "static") {
            el.style.setProperty("position", "relative", "important");
          }
          el.style.setProperty("overflow", "hidden", "important");
          el.style.setProperty("isolation", "isolate", "important");

          const overlay = document.createElement("div");
          overlay.setAttribute("data-doom-everywhere-ui", "true");
          Object.assign(overlay.style, {
            position: "absolute",
            inset: "0",
            display: "grid",
            gridTemplateColumns: `repeat(${subCols}, 1fr)`,
            gridTemplateRows: `repeat(${subRows}, 1fr)`,
            gap: preserveGaps ? "1px" : "0px",
            background: "#09090b",
            contain: "strict",
            opacity: String(Math.max(0.15, Math.min(1, displayOpacity / 100))),
            pointerEvents: "none",
            zIndex: preserveContent ? "-1" : "2147483640",
          });

          const cellW = rect.width / subCols;
          const cellH = rect.height / subRows;
          const frag = document.createDocumentFragment();

          const pixelStart = pixels.length;
          for (let r = 0; r < subRows; r++) {
            const py0 = rect.top + r * cellH;
            const py1 = py0 + cellH;

            for (let c = 0; c < subCols; c++) {
              const px0 = rect.left + c * cellW;
              const px1 = px0 + cellW;
              const m = mapRectToSrc(px0, py0, px1, py1);

              const tile = document.createElement("div");
              tile.style.width = "100%";
              tile.style.height = "100%";
              frag.appendChild(tile);

              pixels.push({
                el: tile,
                isSvg: false,
                letterbox: m.letterbox,
                x0: m.x0,
                y0: m.y0,
                x1: m.x1,
                y1: m.y1,
                origBg: "",
                origBgPrio: "",
                origFill: "",
                origFillPrio: "",
                origTrans: "",
                origTransPrio: "",
                imgRestore: null,
                hiddenImgs: null,
                isSubTile: true,
              });
            }
          }

          overlay.appendChild(frag);
          el.appendChild(overlay);
          const ovRec = subGridOverlays[subGridOverlays.length - 1];
          ovRec.overlay = overlay;
          ovRec.pixelStart = pixelStart;
          ovRec.pixelEnd = pixels.length;
          continue;
        }
      }

      const m = mapRectToSrc(rect.left, rect.top, rect.right, rect.bottom);
      const x0 = m.x0;
      const y0 = m.y0;
      const x1 = m.x1;
      const y1 = m.y1;

      let imgRestore = null;
      let hiddenImgs = null;

      if (el.tagName === "IMG" && !preserveContent) {
        // Lock dimensions before swapping src so auto-sized images don't collapse to 1x1
        imgRestore = {
          hasSrc: el.hasAttribute("src"),
          src: el.getAttribute("src"),
          hasSrcset: el.hasAttribute("srcset"),
          srcset: el.getAttribute("srcset"),
          origWidth: el.style.getPropertyValue("width"),
          origWidthPrio: el.style.getPropertyPriority("width"),
          origHeight: el.style.getPropertyValue("height"),
          origHeightPrio: el.style.getPropertyPriority("height"),
        };
        el.style.setProperty("width", `${rect.width}px`, "important");
        el.style.setProperty("height", `${rect.height}px`, "important");
        if (imgRestore.hasSrcset) el.removeAttribute("srcset");
        el.setAttribute("src", TRANSPARENT_GIF);
      } else if (!isSvg && !preserveContent) {
        // If this container wraps <img> children, hide them so the container's background-color is visible
        const childImgs = el.querySelectorAll("img");
        if (childImgs.length > 0) {
          hiddenImgs = [];
          for (const img of childImgs) {
            hiddenImgs.push({
              img,
              origVis: img.style.getPropertyValue("visibility"),
              origVisPrio: img.style.getPropertyPriority("visibility"),
            });
            img.style.setProperty("visibility", "hidden", "important");
          }
        }
      }

      pixels.push({
        el,
        isSvg,
        letterbox: m.letterbox,
        x0,
        y0,
        x1,
        y1,
        origBg: el.style.getPropertyValue("background-color"),
        origBgPrio: el.style.getPropertyPriority("background-color"),
        origFill: el.style.getPropertyValue("fill"),
        origFillPrio: el.style.getPropertyPriority("fill"),
        origTrans: el.style.getPropertyValue("transition"),
        origTransPrio: el.style.getPropertyPriority("transition"),
        imgRestore,
        hiddenImgs,
      });

      // Disable CSS transitions so color updates are crisp
      el.style.setProperty("transition", "none", "important");
    }

    return pixels.length > 0;
  }

  function tryReconnectPixels() {
    if (!detachedSince) {
      detachedSince = performance.now();
    }

    if (activeSelector) {
      try {
        const fresh = Array.from(document.querySelectorAll(activeSelector)).filter(isVisible);
        if (fresh.length >= 2) {
          const prevMode = colorMode;
          const ok = buildPixelGrid(fresh, activeSrcWidth, activeSrcHeight);
          if (ok) {
            // Preserve user's chosen color mode if native palette is still supported
            if (prevMode === "rgb" || nativePalette) {
              colorMode = prevMode;
            }
            detachedSince = 0;
            return true;
          }
        }
      } catch {}
    }

    // If cells don't return within 3 seconds (e.g. navigated away), stop cleanly
    if (performance.now() - detachedSince > 3000) {
      stopDoom();
    }
    return false;
  }

  let lastContrastTime = 0;
  function updateAdaptiveTextContrast(rgba, srcWidth) {
    if (!adaptiveContrast || !preserveContent || subGridOverlays.length === 0) {
      clearAdaptiveContrast();
      return;
    }
    if (displayOpacity < 40) {
      clearAdaptiveContrast();
      return;
    }
    const now = performance.now();
    if (now - lastContrastTime < 800) return;
    lastContrastTime = now;

    for (const ov of subGridOverlays) {
      if (!ov.container || ov.pixelStart === undefined || ov.pixelEnd <= ov.pixelStart) continue;
      const start = ov.pixelStart;
      const end = Math.min(ov.pixelEnd, pixels.length);
      const step = Math.max(1, Math.floor((end - start) / 24));
      let lumSum = 0;
      let count = 0;
      for (let i = start; i < end; i += step) {
        const p = pixels[i];
        if (p.letterbox) {
          lumSum += 10;
          count++;
        } else {
          const sx = (p.x0 + p.x1) >> 1;
          const sy = (p.y0 + p.y1) >> 1;
          const idx = (sy * srcWidth + sx) * 4;
          lumSum += 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          count++;
        }
      }
      if (!count) continue;
      const avgLum = lumSum / count;
      // Wide hysteresis (95..155) avoids rapid flipping on flashing frames
      let nextMode = ov.contrastMode || (avgLum < 125 ? "light" : "dark");
      if (avgLum < 95) nextMode = "light";
      else if (avgLum > 155) nextMode = "dark";
      if (nextMode !== ov.contrastMode) {
        ov.contrastMode = nextMode;
        ov.container.setAttribute("data-holdom-contrast", nextMode);
      }
    }
  }

  function renderFrameToPixels(rgba, srcWidth) {
    if (pixels.length === 0 || !pixels[0].el.isConnected) {
      if (!tryReconnectPixels()) return;
    } else if (detachedSince) {
      detachedSince = 0;
    }

    const usePalette = colorMode === "palette" && Array.isArray(nativePalette) && nativePalette.length >= 2;
    const useGrayscale = colorMode === "grayscale";
    const pal = nativePalette;
    const palLen = pal ? pal.length : 0;
    const n = pixels.length;

    if (usePalette) {
      // Pass 1: compute per-cell luminance & frame dynamic range for auto-contrast masking
      const lums = new Float32Array(n);
      let minLum = 255;
      let maxLum = 0;

      for (let i = 0; i < n; i++) {
        const p = pixels[i];
        if (p.letterbox) {
          lums[i] = -1;
          continue;
        }
        const w = p.x1 - p.x0;
        const h = p.y1 - p.y0;
        const stepX = Math.max(1, Math.floor(w / 3));
        const stepY = Math.max(1, Math.floor(h / 3));

        let lumSum = 0;
        let count = 0;
        for (let sy = p.y0; sy < p.y1; sy += stepY) {
          const rowOffset = sy * srcWidth;
          for (let sx = p.x0; sx < p.x1; sx += stepX) {
            const idx = (rowOffset + sx) * 4;
            lumSum += 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
            count++;
          }
        }
        const lum = lumSum / count;
        lums[i] = lum;
        if (lum < minLum) minLum = lum;
        if (lum > maxLum) maxLum = lum;
      }

      if (activeEngine === "video" || activeEngine === "retro") {
        const firstRgb = parseRgb(pal[0]);
        const lastRgb = parseRgb(pal[palLen - 1]);
        const isLightPalette =
          firstRgb && lastRgb
            ? luminance(firstRgb[0], firstRgb[1], firstRgb[2]) > luminance(lastRgb[0], lastRgb[1], lastRgb[2])
            : false;

        for (let i = 0; i < n; i++) {
          const p = pixels[i];
          const cssColor =
            lums[i] < 0
              ? pal[0]
              : pal[
                  Math.max(
                    0,
                    Math.min(palLen - 1, Math.round((isLightPalette ? 1 - lums[i] / 255 : lums[i] / 255) * (palLen - 1)))
                  )
                ];

          if (cssColor === p.lastColor) continue;
          p.lastColor = cssColor;
          if (p.isSvg) p.el.style.setProperty("fill", cssColor, "important");
          else p.el.style.setProperty("background-color", cssColor, "important");
        }
        return;
      }

      const span = Math.max(40, maxLum - minLum);
      const maskThreshold = 0.28;
      const activeLevels = Math.max(1, palLen - 1);

      for (let i = 0; i < n; i++) {
        const p = pixels[i];
        let cssColor;
        if (lums[i] < 0) {
          cssColor = pal[0];
        } else {
          const norm = (lums[i] - minLum) / span;
          if (norm < maskThreshold) {
            cssColor = pal[0];
          } else {
            const activeNorm = (norm - maskThreshold) / (1 - maskThreshold);
            const palIdx = 1 + Math.min(activeLevels - 1, Math.floor(activeNorm * activeLevels));
            cssColor = pal[palIdx];
          }
        }

        if (cssColor === p.lastColor) continue;
        p.lastColor = cssColor;
        if (p.isSvg) p.el.style.setProperty("fill", cssColor, "important");
        else p.el.style.setProperty("background-color", cssColor, "important");
      }
      return;
    }

    const directAlpha = displayOpacity < 100 ? (displayOpacity / 100).toFixed(2) : null;
    for (let i = 0; i < n; i++) {
      const p = pixels[i];
      let cssColor;
      if (p.letterbox) {
        cssColor = directAlpha && !p.isSubTile ? `rgba(9,9,11,${directAlpha})` : "#09090b";
      } else {
        const w = p.x1 - p.x0;
        const h = p.y1 - p.y0;
        let rSum = 0, gSum = 0, bSum = 0, count = 0;
        const stepX = Math.max(1, Math.floor(w / 3));
        const stepY = Math.max(1, Math.floor(h / 3));

        for (let sy = p.y0; sy < p.y1; sy += stepY) {
          const rowOffset = sy * srcWidth;
          for (let sx = p.x0; sx < p.x1; sx += stepX) {
            const idx = (rowOffset + sx) * 4;
            rSum += rgba[idx];
            gSum += rgba[idx + 1];
            bSum += rgba[idx + 2];
            count++;
          }
        }

        const r = (rSum / count) | 0;
        const g = (gSum / count) | 0;
        const b = (bSum / count) | 0;
        if (useGrayscale) {
          const gray = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
          cssColor = directAlpha && !p.isSubTile ? `rgba(${gray},${gray},${gray},${directAlpha})` : `rgb(${gray},${gray},${gray})`;
        } else {
          cssColor = directAlpha && !p.isSubTile ? `rgba(${r},${g},${b},${directAlpha})` : `rgb(${r},${g},${b})`;
        }
      }

      if (cssColor === p.lastColor) continue;
      p.lastColor = cssColor;
      if (p.isSvg) p.el.style.setProperty("fill", cssColor, "important");
      else p.el.style.setProperty("background-color", cssColor, "important");
    }
    updateAdaptiveTextContrast(rgba, srcWidth);
  }

  function setRunnerPanel(panel) {
    runnerPanel = panel;
    showPreview = panel === "player";
    for (const [name, button] of Object.entries(panelButtons)) {
      button.style.color = panel === name ? "#ffc05a" : "#a1a1aa";
      button.setAttribute("aria-pressed", String(panel === name));
    }
    if (runnerIframe) {
      runnerIframe.style.height = panel ? (panel === "controls" ? "330px" : "228px") : "2px";
      runnerIframe.style.opacity = panel ? "1" : "0.01";
      runnerIframe.style.pointerEvents = panel ? "auto" : "none";
      runnerIframe.setAttribute("aria-hidden", String(!panel));
      runnerIframe.tabIndex = panel ? 0 : -1;
      postToRunner({ type: "showPanel", panel: panel || "player" });
    }
  }

  function setPreviewVisible(visible) {
    setRunnerPanel(visible ? "player" : null);
  }

  function rebuildGridForDensity() {
    const rootEls = Array.from(pixelElSet).filter((el) => el.isConnected);
    if (rootEls.length === 0) return;
    // Restore non-subtile elements before rebuilding
    for (const p of pixels) {
      if (p.isSubTile) continue;
      if (p.origBg) p.el.style.setProperty("background-color", p.origBg, p.origBgPrio);
      else p.el.style.removeProperty("background-color");
      if (p.origFill) p.el.style.setProperty("fill", p.origFill, p.origFillPrio);
      else p.el.style.removeProperty("fill");
      if (p.origTrans) p.el.style.setProperty("transition", p.origTrans, p.origTransPrio);
      else p.el.style.removeProperty("transition");
    }
    const prevMode = colorMode;
    buildPixelGrid(rootEls, activeSrcWidth, activeSrcHeight);
    colorMode = prevMode;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = String(s % 60).padStart(2, "0");
    return `${m}:${rem}`;
  }

  function createHud(label) {
    removeHud();
    hudEl = document.createElement("div");
    hudEl.setAttribute("data-doom-everywhere-ui", "true");
    hudEl.setAttribute("data-holdom-surface", "player");
    hudEl.className = "holdom-ui";
    hudEl.setAttribute("role", "region");
    hudEl.setAttribute("aria-label", "holDOM player controls");
    Object.assign(hudEl.style, {
      position: "fixed",
      bottom: savedHudPos ? savedHudPos.bottom : "16px",
      right: savedHudPos ? "auto" : "16px",
      left: savedHudPos ? savedHudPos.left : "auto",
      top: savedHudPos ? savedHudPos.top : "auto",
      zIndex: "2147483647",
      background: "rgba(20, 20, 22, 0.96)",
      color: "#f4f4f5",
      border: "1px solid #2b2b33",
      borderRadius: "14px",
      padding: "10px 14px",
      fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      fontSize: "12px",
      boxShadow: "0 12px 36px rgba(0,0,0,0.65)",
      display: "flex",
      flexDirection: "column",
      gap: "8px",
      width: "min(416px, calc(100vw - 32px))",
      maxWidth: "calc(100vw - 32px)",
      maxHeight: "calc(100vh - 32px)",
      overflowY: "auto",
      boxSizing: "border-box",
    });
    savedHudPos = null;

    const isVideo = activeEngine === "video";
    const isRetro = activeEngine === "retro";
    const isWad = !isVideo && !isRetro && Boolean(pendingPickWad || pendingCustomWad);
    const currentMediaKey = isVideo ? "video" : isRetro ? "retro" : isWad ? "wad" : "doom";
    const modeName = isVideo ? "Media" : isRetro ? "Retro ROM" : isWad ? "WAD" : "Freedoom";

    const header = document.createElement("div");
    Object.assign(header.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "10px",
      cursor: "grab",
      userSelect: "none",
      paddingBottom: "8px",
      borderBottom: "1px solid #232329",
    });

    // Keep HUD clamped inside the visible viewport (excluding scrollbars)
    const HUD_MARGIN = 8;
    const getViewportSize = () => ({
      vw: document.documentElement?.clientWidth || window.innerWidth,
      vh: document.documentElement?.clientHeight || window.innerHeight,
    });
    const clampHudToViewport = () => {
      if (!hudEl) return;
      const rect = hudEl.getBoundingClientRect();
      const { vw, vh } = getViewportSize();
      if (hudEl.style.left && hudEl.style.left !== "auto") {
        const maxLeft = Math.max(HUD_MARGIN, vw - rect.width - HUD_MARGIN);
        const clampedLeft = Math.min(Math.max(HUD_MARGIN, rect.left), maxLeft);
        if (Math.abs(clampedLeft - rect.left) > 0.5) {
          hudEl.style.left = `${Math.round(clampedLeft)}px`;
          hudEl.style.right = "auto";
        }
      } else if (rect.left < HUD_MARGIN) {
        hudEl.style.right = `${HUD_MARGIN}px`;
      }
      if (hudEl.style.bottom && hudEl.style.bottom !== "auto") {
        const curBottom = parseFloat(hudEl.style.bottom) || HUD_MARGIN;
        const maxBottom = Math.max(HUD_MARGIN, vh - rect.height - HUD_MARGIN);
        const clampedBottom = Math.min(Math.max(HUD_MARGIN, curBottom), maxBottom);
        if (Math.abs(clampedBottom - curBottom) > 0.5) {
          hudEl.style.bottom = `${Math.round(clampedBottom)}px`;
        }
      } else if (hudEl.style.top && hudEl.style.top !== "auto") {
        const maxTop = Math.max(HUD_MARGIN, vh - rect.height - HUD_MARGIN);
        const clampedTop = Math.min(Math.max(HUD_MARGIN, rect.top), maxTop);
        if (Math.abs(clampedTop - rect.top) > 0.5) {
          hudEl.style.top = `${Math.round(clampedTop)}px`;
        }
      }
    };

    // Make HUD draggable by its header
    let dragging = false;
    let dragOffsetX = 0;
    let dragOffsetY = 0;
    header.addEventListener("mousedown", (e) => {
      if (e.target && e.target.closest && e.target.closest("button")) return;
      dragging = true;
      header.style.cursor = "grabbing";
      const rect = hudEl.getBoundingClientRect();
      dragOffsetX = e.clientX - rect.left;
      dragOffsetY = e.clientY - rect.top;
      hudEl.style.left = `${rect.left}px`;
      hudEl.style.top = `${rect.top}px`;
      hudEl.style.right = "auto";
      hudEl.style.bottom = "auto";
      e.preventDefault();
    });
    const onDragMove = (e) => {
      if (!dragging || !hudEl) return;
      const rect = hudEl.getBoundingClientRect();
      const { vw, vh } = getViewportSize();
      const maxLeft = Math.max(HUD_MARGIN, vw - rect.width - HUD_MARGIN);
      const maxTop = Math.max(HUD_MARGIN, vh - rect.height - HUD_MARGIN);
      const nextLeft = Math.min(Math.max(HUD_MARGIN, e.clientX - dragOffsetX), maxLeft);
      const nextTop = Math.min(Math.max(HUD_MARGIN, e.clientY - dragOffsetY), maxTop);
      hudEl.style.left = `${Math.round(nextLeft)}px`;
      hudEl.style.top = `${Math.round(nextTop)}px`;
    };
    const onDragUp = () => {
      if (!dragging) return;
      dragging = false;
      header.style.cursor = "grab";
      if (hudEl) {
        const rect = hudEl.getBoundingClientRect();
        const { vh } = getViewportSize();
        // Anchor to bottom when parked in the lower half so expanding panels pop upward
        if (rect.top + rect.height / 2 > vh / 2) {
          const bottomPx = Math.max(HUD_MARGIN, Math.round(vh - rect.bottom));
          hudEl.style.bottom = `${bottomPx}px`;
          hudEl.style.top = "auto";
        }
        clampHudToViewport();
      }
    };
    window.addEventListener("mousemove", onDragMove);
    window.addEventListener("mouseup", onDragUp);
    window.addEventListener("resize", clampHudToViewport);
    let hudResizeObs = null;
    if (typeof ResizeObserver === "function") {
      hudResizeObs = new ResizeObserver(() => {
        if (!dragging) clampHudToViewport();
      });
      hudResizeObs.observe(hudEl);
    }
    hudEl._cleanupDrag = () => {
      window.removeEventListener("mousemove", onDragMove);
      window.removeEventListener("mouseup", onDragUp);
      window.removeEventListener("resize", clampHudToViewport);
      if (hudResizeObs) {
        hudResizeObs.disconnect();
        hudResizeObs = null;
      }
    };

    const headerLeft = document.createElement("div");
    Object.assign(headerLeft.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
    });
    headerLeft.innerHTML = `
      <span style="color:#52525b;font-size:13px;letter-spacing:-1px;line-height:1;">⋮⋮</span>
      <strong style="color:#ffc05a;font-size:13px;font-weight:800;letter-spacing:-0.2px;">holDOM</strong>
      <span style="color:#3f3f46;">|</span>
    `;

    const H = globalThis.HolDOMStrings?.COPY?.hud;
    let switcherOpen = false;
    const modeSwitchBtn = document.createElement("button");
    modeSwitchBtn.type = "button";
    modeSwitchBtn.title = H?.switchMediaTitle || "Switch media";
    modeSwitchBtn.setAttribute("aria-expanded", "false");
    Object.assign(modeSwitchBtn.style, {
      display: "inline-flex",
      alignItems: "center",
      gap: "4px",
      background: "transparent",
      border: "1px solid transparent",
      borderRadius: "6px",
      color: "#e4e4e7",
      fontSize: "12px",
      fontWeight: "600",
      padding: "2px 6px",
      marginLeft: "-4px",
      cursor: "pointer",
      transition: "background 0.15s, border-color 0.15s, color 0.15s",
    });
    const modeLabelSpan = document.createElement("span");
    modeLabelSpan.textContent = modeName;
    const modeCaretSpan = document.createElement("span");
    modeCaretSpan.textContent = "▾";
    Object.assign(modeCaretSpan.style, {
      fontSize: "10px",
      color: "#a1a1aa",
      transition: "transform 0.15s",
    });
    modeSwitchBtn.append(modeLabelSpan, modeCaretSpan);
    modeSwitchBtn.addEventListener("mouseenter", () => {
      modeSwitchBtn.style.background = "#232329";
      modeSwitchBtn.style.borderColor = "#34343e";
    });
    modeSwitchBtn.addEventListener("mouseleave", () => {
      if (!switcherOpen) {
        modeSwitchBtn.style.background = "transparent";
        modeSwitchBtn.style.borderColor = "transparent";
      }
    });

    const modeSwitcherBar = document.createElement("div");
    Object.assign(modeSwitcherBar.style, {
      display: "none",
      gridTemplateColumns: "repeat(4, 1fr)",
      gap: "5px",
      padding: "6px",
      background: "#1a1a20",
      border: "1px solid #2b2b33",
      borderRadius: "8px",
    });
    const mediaChoices = [
      { key: "doom", label: "Freedoom" },
      { key: "wad", label: "WAD" },
      { key: "retro", label: "Retro" },
      { key: "video", label: "Media" },
    ];
    for (const item of mediaChoices) {
      const isActive = item.key === currentMediaKey;
      const optBtn = document.createElement("button");
      optBtn.type = "button";
      optBtn.textContent = item.label;
      Object.assign(optBtn.style, {
        background: isActive ? "rgba(255, 192, 90, 0.14)" : "#141416",
        color: isActive ? "#ffc05a" : "#d4d4d8",
        border: isActive ? "1px solid rgba(255, 192, 90, 0.55)" : "1px solid #2b2b33",
        borderRadius: "6px",
        padding: "5px 4px",
        fontSize: "11px",
        fontWeight: "600",
        cursor: "pointer",
        textAlign: "center",
        transition: "background 0.12s, border-color 0.12s, color 0.12s",
      });
      optBtn.addEventListener("mouseenter", () => {
        if (!isActive) {
          optBtn.style.background = "#232329";
          optBtn.style.borderColor = "#3f3f46";
          optBtn.style.color = "#ffffff";
        }
      });
      optBtn.addEventListener("mouseleave", () => {
        if (!isActive) {
          optBtn.style.background = "#141416";
          optBtn.style.borderColor = "#2b2b33";
          optBtn.style.color = "#d4d4d8";
        }
      });
      optBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (hudEl && hudEl.style.left && hudEl.style.left !== "auto") {
          savedHudPos = {
            left: hudEl.style.left,
            top: hudEl.style.top || "auto",
            bottom: hudEl.style.bottom || "auto",
          };
        }
        runOnCurrent(item.key, null, currentSettings());
      });
      modeSwitcherBar.appendChild(optBtn);
    }

    modeSwitchBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      switcherOpen = !switcherOpen;
      modeSwitcherBar.style.display = switcherOpen ? "grid" : "none";
      modeSwitchBtn.setAttribute("aria-expanded", String(switcherOpen));
      modeCaretSpan.style.transform = switcherOpen ? "rotate(180deg)" : "rotate(0deg)";
      modeSwitchBtn.style.background = switcherOpen ? "#232329" : "transparent";
      modeSwitchBtn.style.borderColor = switcherOpen ? "#34343e" : "transparent";
      modeSwitchBtn.style.color = switcherOpen ? "#ffc05a" : "#e4e4e7";
    });
    const loadHeaderBtn = document.createElement("button");
    loadHeaderBtn.type = "button";
    const loadShortText = isVideo ? "Load media" : isRetro ? "Load ROM" : "Load WAD";
    loadHeaderBtn.title = isVideo ? "Load video or image" : isRetro ? "Load ROM (.gb/.gbc/.gba/.nes)" : "Load .WAD file";
    loadHeaderBtn.setAttribute("aria-label", loadHeaderBtn.title);
    const loadIconSpan = document.createElement("span");
    loadIconSpan.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;
    Object.assign(loadIconSpan.style, {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: "0",
    });
    const loadLabelSpan = document.createElement("span");
    loadLabelSpan.textContent = loadShortText;
    Object.assign(loadLabelSpan.style, {
      maxWidth: "0px",
      opacity: "0",
      marginLeft: "0px",
      overflow: "hidden",
      whiteSpace: "nowrap",
      fontSize: "11px",
      fontWeight: "600",
      transition: "max-width 180ms ease, opacity 140ms ease, margin-left 180ms ease",
    });
    loadHeaderBtn.append(loadIconSpan, loadLabelSpan);
    Object.assign(loadHeaderBtn.style, {
      minWidth: "24px",
      height: "24px",
      background: "transparent",
      border: "1px solid transparent",
      borderRadius: "6px",
      color: "#a1a1aa",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      cursor: "pointer",
      padding: "0 5px",
      transition: "background 0.15s, color 0.15s",
    });
    let loadHovered = false;
    const showLoadLabel = () => {
      loadHeaderBtn.style.background = "#232329";
      loadHeaderBtn.style.color = "#ffc05a";
      loadLabelSpan.style.maxWidth = "84px";
      loadLabelSpan.style.opacity = "1";
      loadLabelSpan.style.marginLeft = "4px";
    };
    const hideLoadLabel = () => {
      loadHeaderBtn.style.background = "transparent";
      loadHeaderBtn.style.color = "#a1a1aa";
      loadLabelSpan.style.maxWidth = "0px";
      loadLabelSpan.style.opacity = "0";
      loadLabelSpan.style.marginLeft = "0px";
    };
    loadHeaderBtn.addEventListener("mouseenter", () => { loadHovered = true; showLoadLabel(); });
    loadHeaderBtn.addEventListener("mouseleave", () => { loadHovered = false; hideLoadLabel(); });
    loadHeaderBtn.addEventListener("focus", showLoadLabel);
    loadHeaderBtn.addEventListener("blur", () => { if (!loadHovered) hideLoadLabel(); });
    loadHeaderBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const input = document.createElement("input");
      input.type = "file";
      input.accept = isVideo ? "video/*,image/*" : isRetro ? ".gb,.gbc,.gba,.nes" : ".wad,.iwad";
      input.addEventListener("change", async () => {
        const file = input.files && input.files[0];
        if (!file) return;
        const buf = await file.arrayBuffer();
        postToRunner(
          { type: "openFile", name: file.name, mime: file.type || "", lastModified: file.lastModified || Date.now(), buffer: buf },
          [buf]
        );
      });
      input.click();
    });

    headerLeft.appendChild(modeSwitchBtn);
    headerLeft.appendChild(loadHeaderBtn);

    const headerRight = document.createElement("div");
    Object.assign(headerRight.style, {
      display: "flex",
      alignItems: "center",
      gap: "8px",
    });

    const statusBadge = document.createElement("span");
    statusBadge.id = "doom-hud-status";
    statusBadge.textContent = pendingHistoryId ? "LOADING" : isVideo || isRetro ? "READY" : "BOOTING";
    Object.assign(statusBadge.style, {
      fontSize: "11px",
      fontWeight: "700",
      color: "#22c55e",
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    });

    let hudMinimized = false;
    const minSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
    const expSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
    const minBtn = document.createElement("button");
    minBtn.type = "button";
    minBtn.title = H?.minimizeTitle || "Minimize HUD";
    minBtn.setAttribute("aria-label", minBtn.title);
    minBtn.innerHTML = minSvg;
    Object.assign(minBtn.style, {
      width: "24px",
      height: "24px",
      background: "transparent",
      border: "1px solid transparent",
      borderRadius: "6px",
      color: "#a1a1aa",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      cursor: "pointer",
      padding: "0",
      transition: "background 0.15s, color 0.15s",
    });
    minBtn.addEventListener("mouseenter", () => {
      minBtn.style.background = "#232329";
      minBtn.style.color = "#f4f4f5";
    });
    minBtn.addEventListener("mouseleave", () => {
      minBtn.style.background = "transparent";
      minBtn.style.color = hudMinimized ? "#ffc05a" : "#a1a1aa";
    });

    const saveToast = document.createElement("span");
    saveToast.id = "doom-hud-save-toast";
    Object.assign(saveToast.style, {
      fontSize: "10px",
      fontWeight: "600",
      color: "#ffc05a",
      whiteSpace: "nowrap",
      display: "none",
    });

    headerRight.appendChild(saveToast);
    headerRight.appendChild(statusBadge);
    headerRight.appendChild(minBtn);
    header.appendChild(headerLeft);
    header.appendChild(headerRight);

    // Mount the runner iframe directly inside the HUD for Freedoom, Retro ROM, and Video modes
    const iframeQuery = isVideo
      ? "mode=video"
      : isRetro
      ? "mode=retro"
      : pendingCustomWad
      ? "mode=doom&customWad=1"
      : pendingPickWad
      ? "mode=doom&pickWad=1"
      : "mode=doom";
    runnerIframe = document.createElement("iframe");
    runnerIframe.setAttribute("data-doom-everywhere-ui", "true");
    runnerIframe.allow = "autoplay";
    const historyQuery = pendingHistoryId ? `&history=${encodeURIComponent(pendingHistoryId)}` : "";
    pendingHistoryId = null;
    runnerIframe.src = chrome.runtime.getURL(`runner.html?${iframeQuery}${historyQuery}`);
    runnerIframe.title = "holDOM player";
    runnerPanel = showPreview ? "player" : null;
    runnerIframe.setAttribute("aria-hidden", String(!runnerPanel));
    runnerIframe.tabIndex = runnerPanel ? 0 : -1;
    Object.assign(runnerIframe.style, {
      width: "100%",
      maxWidth: "100%",
      height: showPreview ? "228px" : "2px",
      opacity: showPreview ? "1" : "0.01",
      pointerEvents: showPreview ? "auto" : "none",
      border: "none",
      borderRadius: "6px",
      background: "#09090b",
      display: "block",
    });

    const btnRow = document.createElement("div");
    Object.assign(btnRow.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "4px",
      paddingTop: "2px",
    });

    const mkIconBtn = (svgHtml, shortLabel, titleText, onClick, opts = {}) => {
      const btn = document.createElement("button");
      btn.title = titleText;
      btn.setAttribute("aria-label", titleText);
      btn.type = "button";

      const iconSpan = document.createElement("span");
      iconSpan.innerHTML = svgHtml;
      Object.assign(iconSpan.style, {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: "0",
      });

      const labelSpan = document.createElement("span");
      labelSpan.textContent = shortLabel;
      Object.assign(labelSpan.style, {
        maxWidth: "0px",
        opacity: "0",
        marginLeft: "0px",
        overflow: "hidden",
        whiteSpace: "nowrap",
        fontSize: "11px",
        fontWeight: "500",
        transition: "max-width 180ms ease, opacity 140ms ease, margin-left 180ms ease",
      });

      btn.append(iconSpan, labelSpan);
      btn._setIcon = (html) => { iconSpan.innerHTML = html; };
      btn._setLabel = (txt) => { labelSpan.textContent = txt; };

      Object.assign(btn.style, {
        minWidth: opts.stop ? "32px" : "30px",
        height: "28px",
        background: opts.stop ? "#5c1919" : "transparent",
        color: opts.stop ? "#f87171" : opts.active ? "#ffc05a" : "#a1a1aa",
        border: opts.stop ? "1px solid rgba(239,68,68,0.4)" : "none",
        borderRadius: "7px",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        cursor: "pointer",
        padding: "0 7px",
        transition: "background 0.15s, color 0.15s",
      });

      let hovered = false;
      const showLabel = () => {
        if (!opts.stop) btn.style.background = "#232329";
        labelSpan.style.maxWidth = "110px";
        labelSpan.style.opacity = "1";
        labelSpan.style.marginLeft = "5px";
      };
      const hideLabel = () => {
        if (!opts.stop) btn.style.background = "transparent";
        labelSpan.style.maxWidth = "0px";
        labelSpan.style.opacity = "0";
        labelSpan.style.marginLeft = "0px";
      };
      btn.addEventListener("mouseenter", () => {
        hovered = true;
        showLabel();
      });
      btn.addEventListener("mouseleave", () => {
        hovered = false;
        hideLabel();
      });
      btn.addEventListener("focus", showLabel);
      btn.addEventListener("blur", () => {
        if (!hovered) hideLabel();
      });
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        btn.blur();
        onClick(btn);
      });
      return btn;
    };

    const SVG = {
      pause: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="10" y1="9" x2="10" y2="15"/><line x1="14" y1="9" x2="14" y2="15"/></svg>`,
      play: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><polygon data-fill="current" points="10 8 16 12 10 16 10 8" fill="currentColor"/></svg>`,
      volOn: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`,
      volOff: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
      keys: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="6" y1="10" x2="6.01" y2="10"/><line x1="10" y1="10" x2="10.01" y2="10"/><line x1="14" y1="10" x2="14.01" y2="10"/><line x1="18" y1="10" x2="18.01" y2="10"/><line x1="8" y1="14" x2="16" y2="14"/></svg>`,
      save: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`,
      pick: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4 3 7 17 2-7 7-2Z"/><path d="m13 13 6 6"/></svg>`,
      history: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11a9 9 0 1 1 2.5 7"/><path d="M3 4v7h7"/><path d="M12 7v5l3 2"/></svg>`,
      screen: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
      sliders: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="8" x2="20" y2="8"/><circle cx="9" cy="8" r="2" fill="#141416"/><line x1="4" y1="16" x2="20" y2="16"/><circle cx="15" cy="16" r="2" fill="#141416"/></svg>`,
      stop: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>`,
    };

    const pauseIconBtn = mkIconBtn(SVG.pause, H?.pause || "Pause", H?.pauseTitle || "Pause / Resume", (btn) => {
      paused = !paused;
      btn._setIcon(paused ? SVG.play : SVG.pause);
      btn._setLabel(paused ? (H?.resume || "Resume") : (H?.pause || "Pause"));
      btn.style.color = paused ? "#ffc05a" : "#a1a1aa";
      if (videoPlayBtnEl) videoPlayBtnEl.textContent = paused ? "▶" : "⏸";
      const badge = hudEl?.querySelector("#doom-hud-status");
      if (badge) badge.textContent = paused ? "PAUSED" : "RUNNING";
      postToRunner({ type: "pause", paused });
    });

    const muteIconBtn = mkIconBtn(
      videoMuted ? SVG.volOff : SVG.volOn,
      videoMuted ? (H?.unmute || "Unmute") : (H?.mute || "Mute"),
      H?.muteTitle || "Mute / Unmute",
      (btn) => {
        videoMuted = !videoMuted;
        btn._setIcon(videoMuted ? SVG.volOff : SVG.volOn);
        btn._setLabel(videoMuted ? (H?.unmute || "Unmute") : (H?.mute || "Mute"));
        btn.style.color = videoMuted ? "#ffc05a" : "#a1a1aa";
        if (videoMuteBtnEl) videoMuteBtnEl.textContent = videoMuted ? "🔇" : "🔊";
        postToRunner({ type: "videoMute", muted: videoMuted });
      }
    );

    const keysIconBtn = mkIconBtn(SVG.keys, H?.controls || "Controls", H?.controlsTitle || "Keyboard controls", () => {
      setRunnerPanel(runnerPanel === "controls" ? null : "controls");
    });
    const saveIconBtn = mkIconBtn(SVG.save, H?.save || "Save", H?.saveTitle || "Quick save progress locally", () => {
      postToRunner({ type: "quickSave" });
    });
    const repickBtn = mkIconBtn(SVG.pick, H?.changeDisplay || "Change display", H?.changeDisplay || "Change display", () => startPicker(activeEngine));
    const previewBtn = mkIconBtn(SVG.screen, H?.preview || "Preview", H?.previewTitle || "Player preview", () => {
      setRunnerPanel(runnerPanel === "player" ? null : "player");
    });
    previewBtnEl = previewBtn;
    const historyBtn = mkIconBtn(SVG.history, H?.recent || "Recent", H?.recentTitle || "Recent files", () => {
      setRunnerPanel(runnerPanel === "history" ? null : "history");
    });
    panelButtons = { player: previewBtn, controls: keysIconBtn, history: historyBtn };
    for (const [name, button] of Object.entries(panelButtons)) button.setAttribute("aria-pressed", String(runnerPanel === name));

    let settingsOpen = false;
    const settingsBox = document.createElement("div");
    settingsBox.style.display = "none";
    settingsBox.setAttribute("aria-label", "Settings for this tab only");
    const scopeRow = document.createElement("div");
    Object.assign(scopeRow.style, {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
    });
    const scopeNote = document.createElement("div");
    scopeNote.className = "holdom-section";
    scopeNote.textContent = H?.thisTabOnly || "This tab only";
    const hudResetBtn = document.createElement("button");
    hudResetBtn.type = "button";
    hudResetBtn.textContent = H?.resetToMenu || "Reset to menu";
    Object.assign(hudResetBtn.style, {
      background: "transparent",
      border: "1px solid #3f3f46",
      borderRadius: "6px",
      color: "#a1a1aa",
      fontSize: "10px",
      fontWeight: "600",
      padding: "3px 8px",
      cursor: "pointer",
    });
    hudResetBtn.addEventListener("mouseenter", () => {
      hudResetBtn.style.borderColor = "#ffc05a";
      hudResetBtn.style.color = "#ffc05a";
    });
    hudResetBtn.addEventListener("mouseleave", () => {
      hudResetBtn.style.borderColor = "#3f3f46";
      hudResetBtn.style.color = "#a1a1aa";
    });
    hudResetBtn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      lowFpsStreak = 0;
      if (fpsWarningEl) fpsWarningEl.style.display = "none";
      const menuDefaults = await sessionDefaults();
      applySettings(menuDefaults, false);
    });
    scopeRow.append(scopeNote, hudResetBtn);
    settingsBox.append(scopeRow);
    syncHudSettings = HolDOMUI.mountSettings(settingsBox, ["display", "session"], currentSettings, patch => {
      lowFpsStreak = 0;
      if (fpsWarningEl) fpsWarningEl.style.display = "none";
      applySettings(patch, false);
    });

    // Low-FPS warning banner (hidden until FPS drops sharply under HD)
    fpsWarningEl = document.createElement("div");
    Object.assign(fpsWarningEl.style, {
      display: "none",
      background: "rgba(245, 158, 11, 0.16)",
      border: "1px solid rgba(245, 158, 11, 0.5)",
      color: "#fcd34d",
      borderRadius: "6px",
      padding: "5px 8px",
      fontSize: "11px",
      lineHeight: "1.35",
    });

    const settingsBtn = mkIconBtn(SVG.sliders, H?.settings || "Settings", H?.settingsTitle || "Display & Tab Settings", (btn) => {
      settingsOpen = !settingsOpen;
      settingsBox.style.display = settingsOpen ? "flex" : "none";
      btn.setAttribute("aria-expanded", String(settingsOpen));
      btn.style.color = settingsOpen ? "#ffc05a" : "#a1a1aa";
    });

    const stopBtn = mkIconBtn(SVG.stop, H?.stop || "Stop", H?.stopTitle || "Stop & restore page", () => {
      stopDoom();
    }, { stop: true });

    btnRow.appendChild(pauseIconBtn);
    btnRow.appendChild(muteIconBtn);
    btnRow.appendChild(previewBtn);
    if (!isVideo) btnRow.appendChild(keysIconBtn);
    if (!isVideo) btnRow.appendChild(saveIconBtn);
    btnRow.appendChild(settingsBtn);
    btnRow.appendChild(repickBtn);
    btnRow.appendChild(historyBtn);
    btnRow.appendChild(stopBtn);

    // Compact video media bar (Play/Pause + Scrubber + Time + Mute) so controls stay handy when 1:1 is collapsed
    let videoControlBar = null;
    if (isVideo) {
      videoControlBar = document.createElement("div");
      Object.assign(videoControlBar.style, {
        display: "none",
        alignItems: "center",
        gap: "8px",
        background: "#1c1c22",
        border: "1px solid #2e2e36",
        borderRadius: "8px",
        padding: "6px 8px",
      });
      videoControlBar.id = "doom-video-controls";

      videoPlayBtnEl = document.createElement("button");
      videoPlayBtnEl.textContent = "⏸";
      videoPlayBtnEl.title = "Play / Pause";
      Object.assign(videoPlayBtnEl.style, {
        background: "transparent",
        color: "#f4f4f5",
        border: "none",
        cursor: "pointer",
        fontSize: "13px",
        lineHeight: "1",
        padding: "2px 4px",
      });
      videoPlayBtnEl.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        paused = !paused;
        videoPlayBtnEl.textContent = paused ? "▶" : "⏸";
        const badge = hudEl?.querySelector("#doom-hud-status");
        if (badge) badge.textContent = paused ? "Paused" : "Playing";
        postToRunner({ type: "pause", paused });
      });

      videoSliderEl = document.createElement("input");
      videoSliderEl.type = "range";
      videoSliderEl.min = "0";
      videoSliderEl.max = "100";
      videoSliderEl.step = "0.05";
      videoSliderEl.value = "0";
      Object.assign(videoSliderEl.style, {
        flex: "1",
        accentColor: "#f4f4f5",
        cursor: "pointer",
        height: "4px",
        margin: "0",
      });
      videoSliderEl.addEventListener("mousedown", () => {
        videoSeeking = true;
      });
      videoSliderEl.addEventListener("mouseup", () => {
        videoSeeking = false;
      });
      videoSliderEl.addEventListener("input", (e) => {
        e.stopPropagation();
        const t = parseFloat(videoSliderEl.value) || 0;
        postToRunner({ type: "videoSeek", timeSec: t });
        if (videoTimeEl) {
          videoTimeEl.textContent = `${formatTime(t)} / ${formatTime(parseFloat(videoSliderEl.max) || 0)}`;
        }
      });
      videoSliderEl.addEventListener("change", () => {
        videoSeeking = false;
      });

      videoTimeEl = document.createElement("span");
      videoTimeEl.textContent = "0:00 / 0:00";
      Object.assign(videoTimeEl.style, {
        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: "10px",
        color: "#d4d4d8",
        whiteSpace: "nowrap",
      });

      videoMuteBtnEl = document.createElement("button");
      videoMuteBtnEl.textContent = videoMuted ? "🔇" : "🔊";
      videoMuteBtnEl.title = "Mute / Unmute";
      Object.assign(videoMuteBtnEl.style, {
        background: "transparent",
        color: "#f4f4f5",
        border: "none",
        cursor: "pointer",
        fontSize: "13px",
        lineHeight: "1",
        padding: "2px 4px",
      });
      videoMuteBtnEl.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        videoMuted = !videoMuted;
        videoMuteBtnEl.textContent = videoMuted ? "🔇" : "🔊";
        postToRunner({ type: "videoMute", muted: videoMuted });
      });

      videoControlBar.appendChild(videoPlayBtnEl);
      videoControlBar.appendChild(videoSliderEl);
      videoControlBar.appendChild(videoTimeEl);
      videoControlBar.appendChild(videoMuteBtnEl);
    }

    hudEl.appendChild(header);
    hudEl.appendChild(modeSwitcherBar);
    hudEl.appendChild(runnerIframe);
    if (videoControlBar) hudEl.appendChild(videoControlBar);
    const notice = document.createElement("div");
    notice.className = "holdom-notice";
    notice.setAttribute("role", "status");
    Object.assign(notice.style, { color: "#ffb1b9", fontSize: "11px" });
    hudEl.appendChild(notice);
    hudEl.appendChild(fpsWarningEl);
    hudEl.appendChild(settingsBox);
    hudEl.appendChild(btnRow);

    let savedVideoBarDisplay = "";
    let savedFpsWarnDisplay = "";
    minBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      hudMinimized = !hudMinimized;
      minBtn.innerHTML = hudMinimized ? expSvg : minSvg;
      minBtn.title = hudMinimized ? (H?.expandTitle || "Expand HUD") : (H?.minimizeTitle || "Minimize HUD");
      minBtn.setAttribute("aria-label", minBtn.title);
      minBtn.style.color = hudMinimized ? "#ffc05a" : "#a1a1aa";
      header.style.paddingBottom = hudMinimized ? "0px" : "8px";
      header.style.borderBottom = hudMinimized ? "none" : "1px solid #232329";
      hudEl.style.gap = hudMinimized ? "0px" : "8px";
      if (hudMinimized) {
        modeSwitcherBar.style.display = "none";
        switcherOpen = false;
        modeSwitchBtn.setAttribute("aria-expanded", "false");
        modeCaretSpan.style.transform = "rotate(0deg)";
        settingsBox.style.display = "none";
        btnRow.style.display = "none";
        notice.style.display = "none";
        if (videoControlBar) {
          savedVideoBarDisplay = videoControlBar.style.display;
          videoControlBar.style.display = "none";
        }
        if (fpsWarningEl) {
          savedFpsWarnDisplay = fpsWarningEl.style.display;
          fpsWarningEl.style.display = "none";
        }
        if (runnerIframe) {
          runnerIframe.style.height = "2px";
          runnerIframe.style.opacity = "0.01";
          runnerIframe.style.pointerEvents = "none";
        }
      } else {
        btnRow.style.display = "flex";
        notice.style.display = "";
        settingsBox.style.display = settingsOpen ? "flex" : "none";
        if (videoControlBar && savedVideoBarDisplay) videoControlBar.style.display = savedVideoBarDisplay;
        if (fpsWarningEl && savedFpsWarnDisplay) fpsWarningEl.style.display = savedFpsWarnDisplay;
        if (runnerIframe && runnerPanel) {
          runnerIframe.style.height = "228px";
          runnerIframe.style.opacity = "1";
          runnerIframe.style.pointerEvents = "auto";
        }
      }
      clampHudToViewport();
    });

    document.body.appendChild(hudEl);
    clampHudToViewport();
  }

  function removeHud() {
    if (hudEl) {
      if (typeof hudEl._cleanupDrag === "function") {
        hudEl._cleanupDrag();
      }
      if (hudEl.parentNode) {
        hudEl.parentNode.removeChild(hudEl);
      }
    }
    hudEl = null;
    previewBtnEl = null;
    panelButtons = {};
    syncHudSettings = () => {};
    fpsWarningEl = null;
    videoPlayBtnEl = null;
    videoMuteBtnEl = null;
    videoSliderEl = null;
    videoTimeEl = null;
    videoSeeking = false;
  }

  function postToRunner(msg, transfer = []) {
    if (runnerIframe && runnerIframe.contentWindow) {
      runnerIframe.contentWindow.postMessage({ source: "doom-everywhere-host", ...msg }, "*", transfer);
    }
  }

  const GAME_KEYS = new Set([
    "KeyW", "KeyA", "KeyS", "KeyD",
    "KeyQ", "KeyE", "KeyF", "KeyY", "KeyN",
    "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
    "Space", "ControlLeft", "ControlRight",
    "ShiftLeft", "ShiftRight", "AltLeft", "AltRight",
    "Enter", "NumpadEnter", "Escape", "Tab", "Backspace",
    "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7",
    "Minus", "Equal", "Comma", "Period",
  ]);

  function isEditableTarget(target) {
    if (!target) return false;
    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || Boolean(target.isContentEditable);
  }

  function captureGameInput(e) {
    if (mode !== "running" || (activeEngine !== "doom" && activeEngine !== "retro") || paused) return;
    if (isEditableTarget(e.target) || isOwnUi(e.target)) return;
    if (!GAME_KEYS.has(e.code)) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (e.type === "keypress") return;

    postToRunner({
      type: "domKey",
      eventType: e.type,
      code: e.code,
      key: e.key,
      keyCode: e.keyCode,
    });
  }

  function onRunnerMessage(event) {
    const data = event.data;
    if (!data || data.source !== "doom-everywhere-runner") return;
    if (!runnerIframe || event.source !== runnerIframe.contentWindow) return;
    if (mode !== "running") return;

    if (data.type === "ready") {
      if (data.booted && pendingPickWad) {
        pendingPickWad = false;
        setPreviewVisible(false);
      } else {
        setRunnerPanel(runnerPanel);
      }
      const badge = hudEl?.querySelector("#doom-hud-status");
      if (badge) {
        const loadingHistory = new URL(runnerIframe.src).searchParams.has("history");
        badge.textContent = loadingHistory ? "Loading saved file" :
          data.waitingForWad ? "Choose a WAD" :
          activeEngine === "video" ? "Choose media" : activeEngine === "retro" ? "Choose a ROM" : "Running";
        badge.style.color = activeEngine === "doom" && !data.waitingForWad ? "#4ade80" : "#a1a1aa";
      }
      return;
    }

    if (data.type === "romLoaded") {
      const w = data.width || RETRO_DEFAULT_W;
      const h = data.height || RETRO_DEFAULT_H;
      activeSrcWidth = w;
      activeSrcHeight = h;
      // Remap existing pixel coordinates to the newly loaded ROM's native resolution (160x144 vs 256x240)
      const rootEls = Array.from(pixelElSet).filter((el) => el.isConnected);
      if (rootEls.length > 0) {
        const hadSubTiles = subGridOverlays.length > 0;
        const savedMeta = hadSubTiles
          ? null
          : pixels.map((p) => ({
              origBg: p.origBg,
              origBgPrio: p.origBgPrio,
              origFill: p.origFill,
              origFillPrio: p.origFillPrio,
              origTrans: p.origTrans,
              origTransPrio: p.origTransPrio,
              imgRestore: p.imgRestore,
              hiddenImgs: p.hiddenImgs,
            }));
        const prevMode = colorMode;
        const prevPal = nativePalette;
        buildPixelGrid(rootEls, w, h);
        if (savedMeta) {
          for (let i = 0; i < pixels.length && i < savedMeta.length; i++) {
            Object.assign(pixels[i], savedMeta[i]);
          }
        }
        colorMode = prevMode;
        nativePalette = prevPal;
      }
      const badge = hudEl?.querySelector("#doom-hud-status");
      if (badge) {
        badge.textContent = "Playing";
        badge.style.color = "#4ade80";
      }
      // Collapse 1:1 mirror once ROM is loaded so the webpage itself is the screen
      setPreviewVisible(false);
      return;
    }

    if (data.type === "imageLoaded") {
      paused = false;
      isStaticImage = !data.animated;
      const badge = hudEl?.querySelector("#doom-hud-status");
      if (badge) {
        badge.textContent = data.animated ? "GIF" : "Image";
        badge.style.color = "#4ade80";
      }
      const bar = hudEl?.querySelector("#doom-video-controls");
      if (bar) bar.style.display = "none";
      setPreviewVisible(false);
      return;
    }

    if (data.type === "videoLoaded") {
      paused = false;
      isStaticImage = false;
      videoMuted = false;
      const badge = hudEl?.querySelector("#doom-hud-status");
      if (badge) {
        badge.textContent = "Playing";
        badge.style.color = "#4ade80";
      }
      const bar = hudEl?.querySelector("#doom-video-controls");
      if (bar) bar.style.display = "flex";
      if (videoPlayBtnEl) videoPlayBtnEl.textContent = "⏸";
      if (videoMuteBtnEl) videoMuteBtnEl.textContent = "🔊";
      // Collapse 1:1 mirror once video starts playing so the webpage itself is the screen
      setPreviewVisible(false);
      return;
    }

    if (data.type === "videoState") {
      paused = Boolean(data.paused);
      videoMuted = Boolean(data.muted);
      if (videoPlayBtnEl) videoPlayBtnEl.textContent = paused ? "▶" : "⏸";
      if (videoMuteBtnEl) videoMuteBtnEl.textContent = videoMuted ? "🔇" : "🔊";
      const badge = hudEl?.querySelector("#doom-hud-status");
      if (badge) badge.textContent = paused ? "Paused" : "Playing";
      return;
    }

    if (data.type === "saveResult") {
      const toast = hudEl?.querySelector("#doom-hud-save-toast");
      if (toast) {
        toast.textContent = data.message || (data.ok ? "Saved ✓" : "Save failed");
        toast.style.color = data.ok ? "#4ade80" : "#ffc05a";
        toast.style.display = "inline";
        clearTimeout(toast._saveToastTimer);
        toast._saveToastTimer = setTimeout(() => {
          toast.style.display = "none";
          toast.textContent = "";
        }, 3000);
      }
      return;
    }

    if (data.type === "historyWarning") {
      const notice = hudEl?.querySelector(".holdom-notice");
      if (notice) notice.textContent = data.message;
      return;
    }

    if (data.type === "error") {
      const badge = hudEl?.querySelector("#doom-hud-status");
      if (badge) {
        badge.textContent = "Error";
        badge.title = data.message || "Player error";
        badge.style.color = "#f87171";
      }
      console.error("[Doom Everywhere] Runner error:", data.message);
      setPreviewVisible(true);
      return;
    }

    if (data.type === "boundKeys" && Array.isArray(data.codes)) {
      GAME_KEYS.clear();
      for (const c of data.codes) GAME_KEYS.add(c);
      return;
    }

    if (data.type === "resizeHud" && runnerIframe && runnerPanel) {
      runnerIframe.style.height = `${Math.max(228, Number(data.height) || 228)}px`;
      return;
    }

    if (data.type === "reloadWad" && data.buffer) {
      pendingPickWad = true;
      pendingCustomWad = { name: data.name || "custom.wad", buffer: data.buffer, lastModified: data.lastModified };
      postToRunner({ type: "stop" });
      if (runnerIframe) {
        runnerIframe.src = chrome.runtime.getURL("runner.html?mode=doom&customWad=1&t=" + Date.now());
      }
      return;
    }

    if (data.type === "requestCustomWad" && pendingCustomWad) {
      const wad = pendingCustomWad;
      pendingCustomWad = null;
      postToRunner({ type: "customWadData", name: wad.name, buffer: wad.buffer, lastModified: wad.lastModified }, [wad.buffer]);
      return;
    }

    if (data.type === "playHistory" && typeof data.id === "string" && ["doom", "retro", "video"].includes(data.engine)) {
      const elements = Array.from(pixelElSet).filter(el => el.isConnected);
      const label = activeMatchLabel;
      const selector = activeSelector;
      stopDoom();
      pendingHistoryId = data.id;
      if (data.engine === "video") startVideoOnPixels(elements, label, selector);
      else if (data.engine === "retro") startRetroOnPixels(elements, label, selector);
      else startDoomOnPixels(elements, label, selector);
      return;
    }

    if (data.type === "frame" && data.buffer) {
      const rgba = new Uint8ClampedArray(data.buffer);
      const srcW = data.width || (activeEngine === "video" ? VID_WIDTH : DOOM_WIDTH);
      const srcH = data.height || (activeEngine === "video" ? VID_HEIGHT : DOOM_HEIGHT);
      if (srcW !== activeSrcWidth || srcH !== activeSrcHeight) {
        activeSrcWidth = srcW;
        activeSrcHeight = srcH;
        rebuildGridForDensity();
      }
      renderFrameToPixels(rgba, srcW);

      if (activeEngine === "video" && data.duration > 0) {
        if (videoSliderEl && !videoSeeking) {
          videoSliderEl.max = String(data.duration);
          videoSliderEl.value = String(data.currentTime || 0);
        }
        if (videoTimeEl && !videoSeeking) {
          videoTimeEl.textContent = `${formatTime(data.currentTime || 0)} / ${formatTime(data.duration)}`;
        }
      }

      if (!isStaticImage) {
        frameCount++;
        const now = performance.now();
        if (now - lastFpsTime >= 1000) {
          const fps = Math.round((frameCount * 1000) / (now - lastFpsTime));
          frameCount = 0;
          lastFpsTime = now;
          const badge = hudEl?.querySelector("#doom-hud-status");
          if (badge && !paused) {
            badge.textContent = `${fps} FPS`;
            badge.style.color = fps < 12 ? "#ffc05a" : "#22c55e";
          }
          if (!paused && !document.hidden && hdMode && pixels.length > 400) {
            if (fps < 12) {
              lowFpsStreak++;
              if (lowFpsStreak >= 2 && fpsWarningEl) {
                fpsWarningEl.textContent = `⚠ Low FPS (${fps} fps) — lower HD Density in Settings (${pixels.length} cells)`;
                fpsWarningEl.style.display = "block";
              }
            } else if (fps >= 15) {
              lowFpsStreak = 0;
              if (fpsWarningEl) fpsWarningEl.style.display = "none";
            }
          }
        }
      }
    }
  }

  function refreshNativePalette() {
    if (mode !== "running" || pixels.length === 0 || !pixels[0].el.isConnected) return;
    // Wait one animation frame so the site's CSS variables / theme classes finish applying
    requestAnimationFrame(() => {
      if (mode !== "running" || pixels.length === 0 || !pixels[0].el.isConnected) return;
      const pageBg = getPageBackgroundRgb(pixels[0].el);
      const updated = detectNativePalette(pixels, pageBg);
      if (updated) {
        nativePalette = updated;
      }
    });
  }

  function startThemeWatcher() {
    stopThemeWatcher();
    if (!nativePalette) return;

    themeObserver = new MutationObserver(() => {
      refreshNativePalette();
    });
    const opts = {
      attributes: true,
      attributeFilter: ["class", "data-color-mode", "data-light-theme", "data-dark-theme", "data-theme"],
    };
    themeObserver.observe(document.documentElement, opts);
    if (document.body) {
      themeObserver.observe(document.body, opts);
    }

    themeMediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    themeMediaHandler = () => refreshNativePalette();
    themeMediaQuery.addEventListener("change", themeMediaHandler);
  }

  function stopThemeWatcher() {
    if (themeObserver) {
      themeObserver.disconnect();
      themeObserver = null;
    }
    if (themeMediaQuery && themeMediaHandler) {
      themeMediaQuery.removeEventListener("change", themeMediaHandler);
    }
    themeMediaQuery = null;
    themeMediaHandler = null;
  }

  function onVisibilityChange() {
    if (mode !== "running") return;
    if (document.hidden) {
      if (pauseInactiveTabs && !paused) {
        autoPausedByTab = true;
        paused = true;
        postToRunner({ type: "pause", paused: true });
      }
      if (muteInactiveTabs && !videoMuted) {
        autoMutedByTab = true;
        postToRunner({ type: "videoMute", muted: true });
      }
    } else {
      if (autoPausedByTab) {
        autoPausedByTab = false;
        paused = false;
        postToRunner({ type: "pause", paused: false });
      }
      if (autoMutedByTab) {
        autoMutedByTab = false;
        postToRunner({ type: "videoMute", muted: videoMuted });
      }
      frameCount = 0;
      lastFpsTime = performance.now();
      lowFpsStreak = 0;
    }
  }

  function startRetroOnPixels(elements, label, selector = null) {
    ensureStyles();
    activeEngine = "retro";
    activeSelector = selector;
    activeSrcWidth = RETRO_DEFAULT_W;
    activeSrcHeight = RETRO_DEFAULT_H;
    detachedSince = 0;
    const ok = buildPixelGrid(elements, RETRO_DEFAULT_W, RETRO_DEFAULT_H);
    if (!ok) {
      alert("Doom Everywhere: Could not find visible cells to render on.");
      mode = "idle";
      return;
    }

    mode = "running";
    paused = false;
    showPreview = !pendingHistoryId; // Saved files start directly on the webpage.
    activeMatchLabel = label;
    frameCount = 0;
    lastFpsTime = performance.now();

    chrome.runtime.sendMessage({ action: "setIcon", engine: "retro" }).catch(() => {});
    createHud(label);
    startThemeWatcher();

    if (document.activeElement && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }

    window.addEventListener("message", onRunnerMessage);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("keydown", captureGameInput, true);
    window.addEventListener("keyup", captureGameInput, true);
    window.addEventListener("keypress", captureGameInput, true);
  }

  function startVideoOnPixels(elements, label, selector = null) {
    ensureStyles();
    activeEngine = "video";
    activeSelector = selector;
    activeSrcWidth = VID_WIDTH;
    activeSrcHeight = VID_HEIGHT;
    detachedSince = 0;
    const ok = buildPixelGrid(elements, VID_WIDTH, VID_HEIGHT);
    if (!ok) {
      alert("Doom Everywhere: Could not find visible cells to render on.");
      mode = "idle";
      return;
    }

    mode = "running";
    paused = false;
    showPreview = !pendingHistoryId; // Only a new import needs the file chooser.
    activeMatchLabel = label;
    frameCount = 0;
    lastFpsTime = performance.now();

    chrome.runtime.sendMessage({ action: "setIcon", engine: "video" }).catch(() => {});
    createHud(label);
    startThemeWatcher();
    window.addEventListener("message", onRunnerMessage);
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  function startDoomOnPixels(elements, label, selector = null) {
    ensureStyles();
    activeEngine = "doom";
    activeSelector = selector;
    activeSrcWidth = DOOM_WIDTH;
    activeSrcHeight = DOOM_HEIGHT;
    detachedSince = 0;
    const ok = buildPixelGrid(elements, DOOM_WIDTH, DOOM_HEIGHT);
    if (!ok) {
      alert("Doom Everywhere: Could not find visible cells to render on.");
      mode = "idle";
      return;
    }

    mode = "running";
    paused = false;
    runnerPanel = pendingPickWad ? "player" : null;
    showPreview = pendingPickWad;
    activeMatchLabel = label;
    frameCount = 0;
    lastFpsTime = performance.now();

    chrome.runtime.sendMessage({ action: "setIcon", engine: "doom" }).catch(() => {});
    createHud(label);
    startThemeWatcher();

    if (document.activeElement && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }

    window.addEventListener("message", onRunnerMessage);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("keydown", captureGameInput, true);
    window.addEventListener("keyup", captureGameInput, true);
    window.addEventListener("keypress", captureGameInput, true);
  }

  function restorePixels() {
    for (const p of pixels) {
      if (p.isSubTile) continue;
      if (p.origBg) {
        p.el.style.setProperty("background-color", p.origBg, p.origBgPrio);
      } else {
        p.el.style.removeProperty("background-color");
      }
      if (p.origFill) {
        p.el.style.setProperty("fill", p.origFill, p.origFillPrio);
      } else {
        p.el.style.removeProperty("fill");
      }
      if (p.origTrans) {
        p.el.style.setProperty("transition", p.origTrans, p.origTransPrio);
      } else {
        p.el.style.removeProperty("transition");
      }
      if (p.imgRestore) {
        const r = p.imgRestore;
        if (r.hasSrc) p.el.setAttribute("src", r.src);
        else p.el.removeAttribute("src");
        if (r.hasSrcset) p.el.setAttribute("srcset", r.srcset);
        if (r.origWidth) p.el.style.setProperty("width", r.origWidth, r.origWidthPrio);
        else p.el.style.removeProperty("width");
        if (r.origHeight) p.el.style.setProperty("height", r.origHeight, r.origHeightPrio);
        else p.el.style.removeProperty("height");
      }
      if (p.hiddenImgs) {
        for (const h of p.hiddenImgs) {
          if (h.origVis) h.img.style.setProperty("visibility", h.origVis, h.origVisPrio);
          else h.img.style.removeProperty("visibility");
        }
      }
    }
    pixels = [];
    pixelElSet.clear();
    clearSubGridOverlays();

  }

  function stopDoom() {
    stopPicker();
    stopThemeWatcher();

    postToRunner({ type: "stop" });
    window.removeEventListener("message", onRunnerMessage);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    autoPausedByTab = false;
    autoMutedByTab = false;
    lowFpsStreak = 0;
    window.removeEventListener("keydown", captureGameInput, true);
    window.removeEventListener("keyup", captureGameInput, true);
    window.removeEventListener("keypress", captureGameInput, true);

    if (runnerIframe && runnerIframe.parentNode) {
      runnerIframe.parentNode.removeChild(runnerIframe);
    }
    runnerIframe = null;

    restorePixels();

    removeHud();
    mode = "idle";
    paused = false;
    isStaticImage = false;
    activeMatchLabel = "";
    activeSelector = null;
    detachedSince = 0;
    chrome.runtime.sendMessage({ action: "setIcon", engine: "doom" }).catch(() => {});
  }

  async function runOnCurrent(engine, historyId, providedSettings) {
    let rootEls = Array.from(pixelElSet).filter((el) => el.isConnected);
    if (rootEls.length === 0 && activeSelector) {
      try {
        rootEls = Array.from(document.querySelectorAll(activeSelector)).filter(isVisible);
      } catch {}
    }
    const savedLabel = activeMatchLabel;
    const savedSelector = activeSelector;
    if (rootEls.length === 0) {
      await startPicker(engine, providedSettings);
      pendingHistoryId = typeof historyId === "string" ? historyId : null;
      return;
    }

    const chosenEngine = engine === "video" ? "video" : engine === "retro" ? "retro" : "doom";
    const wantsPickWad = engine === "wad";
    const defaults = await sessionDefaults(providedSettings);
    stopDoom();
    applySettings(defaults, false);
    pendingPickWad = wantsPickWad;
    pendingHistoryId = typeof historyId === "string" ? historyId : null;

    if (chosenEngine === "video") {
      startVideoOnPixels(rootEls, savedLabel, savedSelector);
    } else if (chosenEngine === "retro") {
      startRetroOnPixels(rootEls, savedLabel, savedSelector);
    } else {
      startDoomOnPixels(rootEls, savedLabel, savedSelector);
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.action) return;

    if (msg.action === "startPicker") {
      startPicker(msg.engine || "doom", msg.settings).then(() => {
        pendingHistoryId = typeof msg.historyId === "string" ? msg.historyId : null;
        sendResponse({ ok: true, mode, engine: activeEngine });
      }).catch(error => sendResponse({ ok: false, message: error.message }));
      return true;
    } else if (msg.action === "runOnCurrent") {
      runOnCurrent(msg.engine || "doom", msg.historyId, msg.settings).then(() => {
        sendResponse({ ok: true, mode, engine: activeEngine });
      }).catch(error => sendResponse({ ok: false, message: error.message }));
      return true;
    } else if (msg.action === "stop") {
      stopDoom();
      sendResponse({ ok: true, mode });
    } else if (msg.action === "getStatus") {
      sendResponse({ mode, engine: activeEngine, label: activeMatchLabel, pixels: pixels.length, settings: currentSettings() });
    }
  });
})();
