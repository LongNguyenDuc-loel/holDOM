(() => {
  if (globalThis.HolDOMStrings) return;

const COPY = {
  brand: {
    tagline: "Your boss thinks you're checking metrics.",
    footer: "No DOM elements were physically harmed. Emotionally? Unclear.",
    settingsFooter: "holDOM · Local playback · Questionable decisions",
  },

  tabs: {
    play: "Play",
    display: "Display",
    settings: "Settings",
    history: "Recent",
  },

  play: {
    eyebrow: "PRODUCTIVITY IS A SOCIAL CONSTRUCT",
    headline: ":D",

    step1: "01 — Item here",

    freedoomTitle: "Freedoom-mostly 4 demo",
    freedoomSub: "D**M has proprietary assets, and I have half a bowl of noodles left.",

    videoTitle: "Local media",
    videoSub: "MP4 · WebM · GIF · PNG · JPG — Bad Apple or memes, your call. :]",

    hintDoom: "No setup. Go forth and make questionable decisions.",
    hintWad: "Bring your own .WAD (doom1.wad, doom2.wad, or whatever eldritch mod).",
    hintRetro: "Maybe some P*kem*n? I'm not paying their lawyers. :n",
    hintVideo: "Your boss is behind you. This is not a drill.",

    step2: "02 — Display here",

    pickCardTitle: "Pick an element",
    targetDefault: "Literally point at something.",
    targetEmpty: "Any div will do. We're not particularly picky.",
    targetReady: "Got it, lemme find nearest bin to put it.",

    targetRunningPrefix: "Currently tormenting: ",
    targetPixelsSuffix: " pixels reconsidering their existence",
    targetRunningBadge: "Occupied",

    targetPickingLabel: "Looking for an unsuspecting div...",
    targetPickingCount: "Click something that has done nothing wrong.",
    targetPickingBadge: "Hunting",

    ctaPickPlay: "Pick Display & Play",
    ctaPickFile: "Pick Display & Load File",
    ctaReusePlay: "Play on Current Display",
    ctaReuseFile: "Load File on Current Display",

    ctaStarting: "Making poor decisions...",
    ctaOpeningPicker: "Deploying div acquisition technology...",
  },

  display: {
    scopeNote: "Default suffering for new tabs. Existing victims suffer independently.",

    previewHead: "Q4 Revenue Forecast",
    previewSub: "Revenue is temporary. Bad Apple is eternal.",
    previewFooter: "Simulated suffering. Actual suffering may vary.",

    paletteSection: "Color Palette",
    paletteRgb: "RGB",
    paletteGrayscale: "Grayscale",
    paletteNative: "Native",

    badgeRgb: "All the colors",
    badgeGrayscale: "Color subscription expired",
    badgeNative: "4 GitHub/GitLab only :b otherwise? why so green",

    densityLabel: "Pixel density",
    densityLow: "Boiled potato",
    densityHigh: "Chromium memorial service",

    opacityLabel: "Display opacity",
    opacityLow: "Stealth mode",
    opacityHigh: "Full blast",

    hdModeTitle: "HD",
    hdModeSub: "Dont squeeze all in 1 pixel please? :b?",

    preserveContentTitle: "Keep original content",
    adaptiveContrastTitle: "Adaptive text contrast",
    adaptiveContrastSub: "May cause brief FPS dips on flashing videos (e.g. Bad Apple).",
    preserveGapsTitle: "Keep pixel gaps",
    maintainAspectTitle: "Preserve aspect",
  },

  settings: {
    scopeNote: "Configure the consequences of your actions.",

    sectionLabel: "Tab Behavior",

    pauseInactiveTitle: "Pause inactive tabs",
    pauseInactiveSub: "Your CPU also has a family.",

    muteInactiveTitle: "Mute inactive tabs",
    muteInactiveSub: "Four copies of Bad Apple is not surround sound.",

    stopButton: "Stop & Restore Page",
    resetDefaults: "Reset to defaults",

    supportSection: "Creator & Support",
    supportBio: "Made by Loel — games, music, art, and questionable browser extensions.",
    kofiLabel: "Support on Ko-fi",
    kofiSub: "Optional tip jar · fund my noodles",
  },

  history: {
    title: "Recent files",

    note: "Latest 10 cuz apparently database is expensive",

    empty: "Nothing yet :DDDD",

    playButton: "uhhh idk play or smth",

    unavailablePrefix: "Here is my love confession to you: ",
  },

  hud: {
    thisTabOnly: "Only for this tab",
    resetToMenu: "Reset to menu",
    switchMediaTitle: "Switch media without reopening the popup",
    minimizeTitle: "Minimize HUD",
    expandTitle: "Expand HUD",

    pause: "Pause",
    resume: "Resume",

    pauseTitle: "Grant temporary mercy / Revoke mercy",

    mute: "Mute",
    unmute: "Unmute",
    muteTitle: "Silence the evidence / Restore audio",

    controls: "Controls",
    controlsTitle: "How to operate this questionable machinery",

    save: "Save",
    saveTitle: "Quick save progress locally",

    changeDisplay: "Change display",

    preview: "Preview",
    previewTitle: "A functional monitor, for the weak.",

    recent: "Recent",
    recentTitle: "Previous bad decisions",

    settings: "Settings",
    settingsTitle: "Adjust the severity of the incident",

    stop: "Stop",
    stopTitle: "Release hostage & pretend nothing happened",

    pickerIdle: "Click any innocent element. ESC if you've developed a conscience.",
    pickerHoverPrefix: "Unfortunate candidate: ",
  },

  runner: {
    dropWadTitle: "WAD goes here",
    dropWadSub: "Drop a .wad or .iwad file (e.g. doom1.wad, doom2.wad, freedoom2.wad)",
    chooseWad: "Choose .WAD File",
    dropRomTitle: "ROM goes here",

    dropRomSub: "SHOCK: Scientists discover that you must put a ROM file here instead of a plane.",

    chooseRom: "Choose ROM File",

    dropVideoTitle: "Feed the div a video or image",

    dropVideoSub: "MP4, WebM, GIF, PNG, JPG — 100% local. I can't even afford a server to steal your data.",

    chooseVideo: "Choose Media File",

    loadWad: "Load .WAD",
    loadRom: "Load ROM",

    changeVideo: "Change media",

    keys: "Keys",
    reset: "Reset",
    saveState: "Save",
    loadState: "Load",
    savedToast: "Saved ✓",
    loadedToast: "Loaded ✓",
    noSaveToast: "No save yet",
    doomSaveHint: "Esc → Save Game",

    wadBindingsTitle: "Instructions for demon-related incidents",
    gamepadBindingsTitle: "Instructions for blaming the controller",
  },
};

  function get(path, fallback = "") {
    let cur = COPY;
    for (const part of String(path).split(".")) {
      if (cur && typeof cur === "object" && part in cur) cur = cur[part];
      else return fallback;
    }
    return typeof cur === "string" ? cur : fallback;
  }

  function apply(root = document) {
    root.querySelectorAll("[data-copy]").forEach((el) => {
      const val = get(el.dataset.copy, null);
      if (val !== null) el.textContent = val;
    });
  }

  globalThis.HolDOMStrings = { COPY, get, apply };
})();
