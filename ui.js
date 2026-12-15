(() => {
  if (globalThis.HolDOMUI) return;
  const defaults = {
    selectedMedia: "doom", selectedSub: "gb", colorMode: "palette",
    hdMode: true, hdDensity: 2, displayOpacity: 100, preserveContent: true, adaptiveContrast: false, preserveGaps: false,
    maintainAspect: false, pauseInactiveTabs: true, muteInactiveTabs: true,
  };
  const S = globalThis.HolDOMStrings?.COPY;
  const groups = {
    display: [
      ["hdMode", S?.display.hdModeTitle || "HD subdivision", S?.display.hdModeSub || "Split each element into smaller pixels."],
      ["preserveContent", S?.display.preserveContentTitle || "Preserve original content"],
      ["adaptiveContrast", S?.display.adaptiveContrastTitle || "Adaptive text contrast", S?.display.adaptiveContrastSub || "May cause brief FPS dips on flashing videos."],
      ["preserveGaps", S?.display.preserveGapsTitle || "Preserve pixel gaps"],
      ["maintainAspect", S?.display.maintainAspectTitle || "Maintain aspect ratio"],
    ],
    session: [
      ["pauseInactiveTabs", S?.settings.pauseInactiveTitle || "Pause inactive tabs", S?.settings.pauseInactiveSub || "Reduce background CPU."],
      ["muteInactiveTabs", S?.settings.muteInactiveTitle || "Mute inactive tabs", S?.settings.muteInactiveSub || "Prevent overlapping audio."],
    ],
  };
  const css = `
    .holdom-ui { --holdom-accent:#ffc05a; --holdom-bg:#141416; --holdom-surface:#1e1e22; --holdom-border:#303036; --holdom-text:#f6f3eb; --holdom-muted:#aaa8b2; color-scheme:dark; }
    .holdom-ui .holdom-settings { display:flex; flex-direction:column; gap:4px; font:12px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--holdom-text); }
    .holdom-ui .holdom-setting { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:9px 0; }
    .holdom-ui .holdom-setting:has(button:disabled) { opacity:.45; }
    .holdom-ui .holdom-setting button:disabled { cursor:not-allowed; }
    .holdom-ui .holdom-setting-title { display:block; font-size:12px; font-weight:650; }
    .holdom-ui .holdom-setting-sub { display:block; font-size:10px; color:var(--holdom-muted); margin-top:3px; }
    .holdom-ui .holdom-switch { position:relative; flex:0 0 34px; width:34px; height:20px; padding:0; border:0; border-radius:20px; background:#39353f; cursor:pointer; }
    .holdom-ui .holdom-switch::after { content:""; position:absolute; top:3px; left:3px; width:14px; height:14px; background:#c5bfcc; border-radius:50%; transition:transform 280ms cubic-bezier(.22,1.5,.45,1),background 160ms; }
    .holdom-ui .holdom-switch[aria-checked="true"] { background:var(--holdom-accent); }
    .holdom-ui .holdom-switch[aria-checked="true"]::after { transform:translateX(14px); background:#332312; }
    .holdom-ui .holdom-density { padding:5px 0 10px; }
    .holdom-ui .holdom-density:has(input:disabled) { opacity:.45; }
    .holdom-ui .holdom-density-top, .holdom-ui .holdom-density-ends { display:flex; justify-content:space-between; margin-bottom:6px; font-size:11px; }
    .holdom-ui .holdom-density-top output { color:var(--holdom-accent); font-weight:750; }
    .holdom-ui input[type="range"] { -webkit-appearance:none !important; appearance:none !important; width:100% !important; height:4px !important; background:#454552 !important; border-radius:999px !important; cursor:pointer !important; margin:7px 0 !important; padding:0 !important; border:none !important; display:block !important; }
    .holdom-ui input[type="range"]::-webkit-slider-runnable-track { -webkit-appearance:none !important; height:4px !important; border-radius:999px !important; background:#454552 !important; border:none !important; }
    .holdom-ui input[type="range"]::-webkit-slider-thumb { -webkit-appearance:none !important; appearance:none !important; width:14px !important; height:14px !important; border-radius:50% !important; background:var(--holdom-accent) !important; border:2px solid #141416 !important; margin-top:-5px !important; box-shadow:0 1px 4px rgba(0,0,0,0.5) !important; }
    .holdom-ui .holdom-density-ends { font-size:9px; margin-top:4px; color:var(--holdom-muted); }
    .holdom-ui .holdom-palette { display:grid; grid-template-columns:repeat(3,1fr); gap:4px; padding:4px; background:#0d0d10; border:1px solid #ffffff08; border-radius:11px; margin-bottom:7px; }
    .holdom-ui .holdom-palette button { font:600 11px system-ui,sans-serif; padding:7px 4px; border:1px solid transparent; border-radius:7px; background:transparent; color:var(--holdom-muted); cursor:pointer; }
    .holdom-ui .holdom-palette button[aria-pressed="true"] { border-color:#b08444; background:#ffc05a14; color:var(--holdom-accent); }
    .holdom-ui .holdom-section { font:700 10px system-ui,sans-serif; color:var(--holdom-muted); text-transform:uppercase; letter-spacing:.7px; padding:9px 0 6px; }
    .holdom-ui button:focus-visible, .holdom-ui input:focus-visible { outline:2px solid var(--holdom-accent); outline-offset:3px; }
    .holdom-ui .holdom-history-list { display:flex; flex-direction:column; gap:8px; }
    .holdom-ui .holdom-history-item { display:flex; align-items:center; gap:8px; padding:10px; border:1px solid var(--holdom-border); border-radius:11px; background:var(--holdom-surface); }
    .holdom-ui .holdom-history-info { flex:1; min-width:0; }
    .holdom-ui .holdom-history-name { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font:650 12px/1.5 system-ui,sans-serif; color:var(--holdom-text); }
    .holdom-ui .holdom-history-meta, .holdom-ui .holdom-history-note { font:10px/1.5 system-ui,sans-serif; color:var(--holdom-muted); }
    .holdom-ui .holdom-history-note { padding:0 0 12px; }
    .holdom-ui .holdom-history-play, .holdom-ui .holdom-history-remove { cursor:pointer; padding:6px 8px; border:1px solid #55505a; border-radius:7px; background:transparent; color:var(--holdom-accent); font:600 11px system-ui,sans-serif; }
    .holdom-ui .holdom-history-remove { color:var(--holdom-muted); }
    .holdom-ui .holdom-history-error { font:11px/1.5 system-ui,sans-serif; color:#ffb1b9; }
    @media(prefers-reduced-motion:reduce) { .holdom-ui .holdom-switch::after { transition:none; } }
  `;
  function installStyles() {
    if (document.getElementById("holdom-shared-styles")) return;
    const style = document.createElement("style");
    style.id = "holdom-shared-styles";
    style.setAttribute("data-doom-everywhere-ui", "true");
    style.textContent = css;
    (document.head || document.documentElement).append(style);
  }
  function normalize(value = {}) {
    const result = { ...defaults };
    for (const key of Object.keys(defaults)) {
      if (typeof defaults[key] === "boolean" && typeof value[key] === "boolean") result[key] = value[key];
    }
    if (["rgb", "grayscale", "palette"].includes(value.colorMode)) result.colorMode = value.colorMode;
    result.hdDensity = Math.max(1, Math.min(5, Math.round(Number(value.hdDensity) || 2)));
    const rawOp = value.displayOpacity === undefined ? 100 : Number(value.displayOpacity);
    result.displayOpacity = Math.max(15, Math.min(100, Math.round(Number.isFinite(rawOp) ? rawOp : 100)));
    if (["doom", "wad", "retro", "video"].includes(value.selectedMedia)) result.selectedMedia = value.selectedMedia;
    if (["gb", "gbc", "gba", "nes", "wad"].includes(value.selectedSub)) result.selectedSub = value.selectedSub;
    return result;
  }
  function mountSettings(container, sections, getSettings, onChange) {
    installStyles();
    container.classList.add("holdom-settings");
    const syncers = [];
    for (const section of sections) {
      const heading = document.createElement("div");
      heading.className = "holdom-section";
      heading.textContent = section === "display"
        ? (S?.display.paletteSection || "Color palette")
        : (S?.settings.sectionLabel || "Tab sessions");
      container.append(heading);
      if (section === "display") {
        const palette = document.createElement("div");
        palette.className = "holdom-palette";
        palette.setAttribute("role", "group");
        palette.setAttribute("aria-label", S?.display.paletteSection || "Color palette");
        for (const [mode, label] of [
          ["rgb", S?.display.paletteRgb || "RGB"],
          ["grayscale", S?.display.paletteGrayscale || "Grayscale"],
          ["palette", S?.display.paletteNative || "Native"],
        ]) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = label;
          button.addEventListener("click", () => onChange({ colorMode: mode }));
          syncers.push(() => button.setAttribute("aria-pressed", String(getSettings().colorMode === mode)));
          palette.append(button);
        }
        container.append(palette);
      }
      for (const [key, label, description] of groups[section]) {
        const row = document.createElement("div");
        row.className = "holdom-setting";
        const text = document.createElement("div");
        const title = document.createElement("span");
        title.className = "holdom-setting-title";
        title.textContent = label;
        text.append(title);
        if (description) {
          const sub = document.createElement("span");
          sub.className = "holdom-setting-sub";
          sub.textContent = description;
          text.append(sub);
        }
        const toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "holdom-switch";
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-label", label);
        toggle.dataset.setting = key;
        toggle.addEventListener("click", () => {
          if (toggle.disabled) return;
          onChange({ [key]: !getSettings()[key] });
        });
        syncers.push(() => {
          const cur = getSettings();
          if (key === "adaptiveContrast") {
            toggle.disabled = !cur.preserveContent;
            toggle.setAttribute("aria-checked", String(Boolean(cur.preserveContent && cur[key])));
          } else {
            toggle.setAttribute("aria-checked", String(cur[key]));
          }
        });
        row.append(text, toggle);
        container.append(row);
        if (key === "hdMode") {
          const block = document.createElement("div");
          block.className = "holdom-density";
          block.innerHTML = `<div class="holdom-density-top"><span>${S?.display.densityLabel || "Pixel density"}</span><output></output></div><input type="range" min="1" max="5" step="1" aria-label="${S?.display.densityLabel || "Pixel density"}"><div class="holdom-density-ends"><span>${S?.display.densityLow || "Potato"}</span><span>${S?.display.densityHigh || "GPU funeral"}</span></div>`;
          const slider = block.querySelector("input");
          slider.addEventListener("input", () => onChange({ hdDensity: Number(slider.value) }));
          syncers.push(() => {
            slider.value = String(getSettings().hdDensity);
            slider.disabled = !getSettings().hdMode;
            block.querySelector("output").textContent = `${getSettings().hdDensity}×`;
          });
          container.append(block);

          const opBlock = document.createElement("div");
          opBlock.className = "holdom-density";
          opBlock.innerHTML = `<div class="holdom-density-top"><span>${S?.display.opacityLabel || "Display opacity"}</span><output></output></div><input type="range" min="15" max="100" step="5" aria-label="${S?.display.opacityLabel || "Display opacity"}"><div class="holdom-density-ends"><span>${S?.display.opacityLow || "Stealth"}</span><span>${S?.display.opacityHigh || "Full"}</span></div>`;
          const opSlider = opBlock.querySelector("input");
          opSlider.addEventListener("input", () => onChange({ displayOpacity: Number(opSlider.value) }));
          syncers.push(() => {
            opSlider.value = String(getSettings().displayOpacity);
            opBlock.querySelector("output").textContent = `${getSettings().displayOpacity}%`;
          });
          container.append(opBlock);
        }
      }
    }
    const sync = () => syncers.forEach(fn => fn());
    sync();
    return sync;
  }
  globalThis.HolDOMUI = { defaults, normalize, mountSettings, installStyles };
})();
