# holDOM

> Every website is a screen. *No DOM elements were physically harmed.*

**holDOM** is a Chrome / Chromium Manifest V3 extension that turns any webpage's DOM elements — GitHub/GitLab contribution graphs, HTML tables, image grids, or plain `<div>`s — into a live pixel screen for open-source games and local videos.

## Features

- **Freedoom / `.wad`** — Built-in Chocolate Doom WASM + BSD-3 Freedoom Phase 1 (`freedoom1.wad`), plus custom `.wad` upload and customizable FPS keybindings.
- **Retro ROMs (`.gb`, `.gbc`, `.gba`, `.nes`)** — Bring your own ROMs with cycle-accurate Game Boy / Color (`binjgb`), Game Boy Advance (`vba-next-wasm`, HLE BIOS), and NES (`jsnes`) cores, plus customizable gamepad keybindings.
- **Local Video (`.mp4`, `.webm`, `.mov`)** — 100% local HTML5 `<video>` playback streamed straight onto any DOM grid.
- **Smart Display Modes** — Native 5-step theme palette on GitHub & GitLab (with live Light/Dark theme sync & Turbo year-switch auto-reconnect), RGB & Grayscale modes, HD pixel subdivision with adjustable density, original text preservation, pixel gap toggle, and aspect-ratio letterboxing.
- **Multi-Tab Sessions** — Independent sessions per tab with automatic pause & mute for inactive tabs.

## Install Locally (Unpacked)

1. Clone this repository.
2. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
3. Click **Load unpacked** and select this folder.

## Privacy

100% local execution — zero analytics, zero tracking, zero remote servers. See [PRIVACY.md](PRIVACY.md).

## Open-Source Cores & Assets

- [Freedoom](https://freedoom.github.io/) (BSD-3-Clause)
- [Chocolate Doom WASM](https://github.com/gabrielbotandev/doom-wasm) (GPL-2.0)
- [binjgb](https://github.com/binji/binjgb) (MIT)
- [JSNES](https://github.com/bfirsh/jsnes) (MIT)
- [vba-next-wasm](https://github.com/44670/vba-next-wasm) (GPL-2.0)

## Creator & Support

Made by **Loel** — games, music, art, and questionable browser extensions.

- **Ko-fi (optional tip jar):** https://ko-fi.com/loelmao
- **GitHub:** https://github.com/LongNguyenDuc-loel
- **X:** https://x.com/loelbeingloel
- **Facebook:** https://www.facebook.com/loel.datsall
