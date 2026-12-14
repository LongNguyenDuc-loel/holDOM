// Run with: node --test tests/ui.test.cjs (requires Playwright and Chrome).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
let server, browser, base;
before(async () => {
  server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
      const filename = path.resolve(root, `.${pathname}`);
      if (!filename.startsWith(root + path.sep)) { response.writeHead(403).end(); return; }
      const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
      response.setHeader("Content-Type", types[path.extname(filename)] || "application/octet-stream");
      response.end(await fs.readFile(filename));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ channel: "chrome", headless: true });
});
after(async () => {
  await browser?.close();
  await new Promise(resolve => server?.close(resolve));
});

async function contextWithExtensionAPIs(storageMode = "available") {
  const context = await browser.newContext();
  await context.addInitScript(({ base, storageMode }) => {
    window.__messages = [];
    window.__closed = false;
    window.close = () => { window.__closed = true; };
    const listeners = [];
    window.chrome = {
      runtime: {
        getURL: file => `${base}/${file}`,
        sendMessage: async () => ({}),
        onMessage: { addListener: callback => { window.__extensionMessage = callback; } },
      },
      tabs: {
        query: async () => [{ id: 1, url: base + "/demo.html" }],
        sendMessage: async (_id, message) => {
          window.__messages.push(message);
          return message.action === "getStatus" ? { mode: "idle" } : { ok: true };
        },
      },
      scripting: { executeScript: async details => { window.__injected = details.files; } },
    };
    if (storageMode !== "missing") chrome.storage = {
      local: {
        get: async defaults => {
          if (storageMode === "rejecting") throw new Error("Storage unavailable");
          return { ...defaults, ...JSON.parse(localStorage.getItem("test-preferences") || "{}") };
        },
        set: async patch => {
          if (storageMode === "rejecting") throw new Error("Storage unavailable");
          const previous = JSON.parse(localStorage.getItem("test-preferences") || "{}");
          localStorage.setItem("test-preferences", JSON.stringify({ ...previous, ...patch }));
          const changes = Object.fromEntries(Object.entries(patch).map(([key, value]) => [key, { oldValue: previous[key], newValue: value }]));
          listeners.forEach(callback => callback(changes, "local"));
        },
      },
      onChanged: { addListener: callback => listeners.push(callback) },
    };
    addEventListener("storage", event => {
      if (event.key !== "test-preferences") return;
      const next = JSON.parse(event.newValue || "{}");
      const changes = Object.fromEntries(Object.entries(next).map(([key, value]) => [key, { newValue: value }]));
      listeners.forEach(callback => callback(changes, "local"));
    });
    window.__frames = 0;
    addEventListener("message", event => {
      if (event.data?.source === "doom-everywhere-runner" && event.data.type === "frame") window.__frames++;
    });
  }, { base, storageMode });
  return context;
}

async function startOnGrid(page, engine) {
  await page.goto(base + "/demo.html");
  await page.addScriptTag({ path: path.join(root, "ui.js") });
  await page.addScriptTag({ path: path.join(root, "content.js") });
  await page.evaluate(engine => new Promise(resolve => window.__extensionMessage({ action: "startPicker", engine }, {}, resolve)), engine);
  await page.locator("#htmlGrid td").first().click();
  return page.frameLocator('iframe[title="holDOM player"]');
}

function nesFixture() {
  const bytes = Buffer.alloc(16 + 16384 + 8192);
  Buffer.from([0x4e, 0x45, 0x53, 0x1a, 1, 1]).copy(bytes);
  Buffer.from([0x78, 0xd8, 0x4c, 0x02, 0x80]).copy(bytes, 16);
  for (const vector of [0x3ffa, 0x3ffc, 0x3ffe]) bytes.writeUInt16LE(0x8000, 16 + vector);
  return bytes;
}

test("popup initializes and launches with working, missing, or failing storage", async () => {
  for (const storageMode of ["available", "missing", "rejecting"]) {
    const context = await contextWithExtensionAPIs(storageMode);
    try {
      const page = await context.newPage();
      await page.setViewportSize({ width: 368, height: 600 });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(base + "/popup.html");
      await page.getByRole("tab", { name: "Display", exact: true }).click();
      await page.getByRole("switch", { name: "HD subdivision", exact: true }).focus();
      await page.keyboard.press("Space");
      assert.equal(await page.getByRole("slider", { name: "Pixel density" }).isEnabled(), false);
      await page.getByRole("button", { name: "Grayscale", exact: true }).click();
      assert.equal(await page.locator("#previewBadge").textContent(), "Grayscale");
      for (const name of ["Preserve original content", "Preserve pixel gaps", "Maintain aspect ratio"]) {
        assert.equal(await page.getByRole("switch", { name, exact: true }).count(), 1);
      }
      if (storageMode === "available") await page.screenshot({ path: path.join(root, "display-preview.png") });
      await page.getByRole("tab", { name: "History", exact: true }).click();
      await page.getByText("No recent files yet.", { exact: false }).waitFor();
      await page.getByRole("tab", { name: "Play", exact: true }).click();
      await page.locator('[data-media="video"]').click();
      await page.waitForTimeout(350);
      assert(await page.evaluate(() => document.body.scrollHeight <= 600));
      await page.locator("#startBtn").click();
      assert.equal(await page.evaluate(() => window.__closed), true);
      assert.deepEqual(await page.evaluate(() => window.__injected), ["ui.js", "content.js"]);
      const launch = await page.evaluate(() => window.__messages.at(-1));
      assert.equal(launch.engine, "video");
      assert.equal(launch.settings.colorMode, "grayscale");
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  }
});

test("history keeps ten actual files, updates recency, survives reopening, and supports removal", async () => {
  const context = await contextWithExtensionAPIs();
  try {
    let page = await context.newPage();
    await page.goto(base + "/popup.html");
    const result = await page.evaluate(async () => {
      const ids = [];
      for (let index = 0; index < 12; index++) ids.push(await HolDOMHistory.remember(new File([`rom-${index}`], `game-${index}.nes`, { lastModified: index + 1 }), "retro"));
      const kept = await HolDOMHistory.list();
      const reopened = await HolDOMHistory.get(ids[2]);
      await HolDOMHistory.remember(reopened.file, reopened.engine);
      return { count: kept.length, newest: kept[0].name, oldMissing: !(await HolDOMHistory.get(ids[0])), text: await reopened.file.text(), recent: (await HolDOMHistory.list())[0].name };
    });
    assert.deepEqual(result, { count: 10, newest: "game-11.nes", oldMissing: true, text: "rom-2", recent: "game-2.nes" });
    await page.close();
    page = await context.newPage();
    await page.goto(base + "/popup.html");
    await page.getByRole("tab", { name: "History", exact: true }).click();
    await page.locator(".holdom-history-item").nth(9).waitFor();
    await page.getByRole("button", { name: "Remove game-2.nes from history", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".holdom-history-item").length === 9);
    await page.getByRole("button", { name: "Play game-11.nes", exact: true }).click();
    assert.equal((await page.evaluate(() => window.__messages.at(-1))).engine, "retro");
    assert.equal(typeof (await page.evaluate(() => window.__messages.at(-1))).historyId, "string");
  } finally { await context.close(); }
});

test("tab settings stay independent from future defaults; controls, retarget and cancel preserve the game", async () => {
  const context = await contextWithExtensionAPIs();
  try {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: 1000 });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const runner = await startOnGrid(page, "retro");
    await runner.locator("#romInput").setInputFiles({ name: "test-game.nes", mimeType: "application/octet-stream", buffer: nesFixture() });
    await page.waitForFunction(() => window.__frames > 5);
    const frame = page.frames().find(frame => frame.url().includes("runner.html"));
    await frame.evaluate(() => { window.__sessionMarker = "keep-this-session"; });
    await page.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    for (const name of ["HD subdivision", "Preserve original content", "Preserve pixel gaps", "Maintain aspect ratio", "Pause inactive tabs", "Mute inactive tabs"]) {
      assert.equal(await page.getByRole("switch", { name, exact: true }).count(), 1);
    }
    const gaps = page.getByRole("switch", { name: "Preserve pixel gaps", exact: true });
    await gaps.focus();
    await page.keyboard.press("Space");
    assert.equal(await gaps.getAttribute("aria-checked"), "true");
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-setting="preserveGaps"]')).backgroundColor === "rgb(255, 192, 90)");
    await page.getByRole("button", { name: "Grayscale", exact: true }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem("test-preferences")), null);
    const popup = await context.newPage();
    await popup.goto(base + "/popup.html");
    await popup.getByRole("tab", { name: "Display", exact: true }).click();
    assert.equal(await popup.getByRole("switch", { name: "Preserve pixel gaps", exact: true }).getAttribute("aria-checked"), "false");
    await popup.getByRole("switch", { name: "Maintain aspect ratio", exact: true }).click();
    await popup.getByRole("button", { name: "RGB", exact: true }).click();
    await page.waitForTimeout(100);
    assert.equal(await page.getByRole("switch", { name: "Maintain aspect ratio", exact: true }).getAttribute("aria-checked"), "false");
    assert.equal(await page.getByRole("button", { name: "Grayscale", exact: true }).getAttribute("aria-pressed"), "true");
    const later = await context.newPage();
    await startOnGrid(later, "retro");
    await later.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    assert.equal(await later.getByRole("switch", { name: "Maintain aspect ratio", exact: true }).getAttribute("aria-checked"), "true");
    assert.equal(await later.getByRole("button", { name: "RGB", exact: true }).getAttribute("aria-pressed"), "true");
    await later.getByRole("switch", { name: "Preserve original content", exact: true }).click();
    assert.equal(await page.getByRole("switch", { name: "Preserve original content", exact: true }).getAttribute("aria-checked"), "true");
    await later.close();
    await popup.close();
    await page.screenshot({ path: path.join(root, "hud-preview.png") });
    await page.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    await page.getByRole("button", { name: "Keyboard controls", exact: true }).click();
    await runner.locator('body[data-panel="controls"]').waitFor();
    assert.equal(await runner.locator("#retroCanvas").isVisible(), false);
    assert.equal(await runner.locator("#retroKeysPanel").isVisible(), true);
    await page.getByRole("button", { name: "Player preview", exact: true }).click();
    await runner.locator('body[data-panel="player"]').waitFor();
    assert.equal(await runner.locator("#retroCanvas").isVisible(), true);
    assert.equal(await runner.locator("#retroKeysPanel").isVisible(), false);
    const originalStyle = await page.locator("#svgGrid rect").first().evaluate(element => element.style.cssText);
    await page.getByRole("button", { name: "Change display", exact: true }).click();
    await page.locator('[data-holdom-surface="picker"]').waitFor();
    await page.locator("#svgGrid rect").first().click();
    assert.equal(await frame.evaluate(() => window.__sessionMarker), "keep-this-session");
    await page.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    assert.equal(await page.getByRole("switch", { name: "Maintain aspect ratio", exact: true }).getAttribute("aria-checked"), "false");
    assert.equal(await page.getByRole("button", { name: "Grayscale", exact: true }).getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    assert.equal(await runner.locator("#retroName").textContent(), "test-game.nes (NES)");
    assert.equal(await runner.locator("#retroDropZone").isVisible(), false);
    const frameCount = await page.evaluate(() => window.__frames);
    await page.waitForFunction(count => window.__frames > count + 3, frameCount);
    await page.getByRole("button", { name: "Change display", exact: true }).click();
    await page.keyboard.press("Escape");
    assert.equal(await frame.evaluate(() => window.__sessionMarker), "keep-this-session");
    await page.getByRole("button", { name: "Recent files", exact: true }).click();
    await runner.getByRole("button", { name: "Play test-game.nes", exact: true }).waitFor();
    await runner.getByRole("button", { name: "Play test-game.nes", exact: true }).click();
    await page.waitForFunction(count => window.__frames > count + 8, frameCount);
    await page.getByRole("button", { name: "Stop & restore page", exact: true }).click();
    assert.equal(await page.locator('iframe[title="holDOM player"]').count(), 0);
    assert.equal(await page.locator("#svgGrid rect").first().evaluate(element => element.style.cssText), originalStyle);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

test("installed extension: imported ROM and video replay from shared history across tabs", { timeout: 90000 }, async () => {
  // Use a temporary test copy with localhost host access so automation can inject
  // without a toolbar gesture. The shipped manifest keeps its activeTab scope.
  const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "holdom-extension-test-"));
  let context;
  try {
    for (const file of ["ui.js", "history.js", "popup.js", "popup.html", "popup.css", "content.js", "background.js", "runner.js", "runner.html", "engine", "icons"]) {
      await fs.cp(path.join(root, file), path.join(fixture, file), { recursive: true });
    }
    const manifest = JSON.parse(await fs.readFile(path.join(root, "manifest.json"), "utf8"));
    manifest.host_permissions = [base + "/*"];
    manifest.content_scripts = [{ matches: [base + "/*"], js: ["ui.js", "content.js"] }];
    await fs.writeFile(path.join(fixture, "manifest.json"), JSON.stringify(manifest));
    context = await chromium.launchPersistentContext("", {
      channel: "msedge", headless: true, ignoreDefaultArgs: ["--disable-extensions"],
      args: [`--disable-extensions-except=${fixture}`, `--load-extension=${fixture}`],
      viewport: { width: 1280, height: 1000 },
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const workerURL = new URL(worker.url());
    const origin = `${workerURL.protocol}//${workerURL.host}`;
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", async dialog => { errors.push(dialog.message()); await dialog.dismiss(); });
    await page.goto(base + "/demo.html");
    // Exercise the real scripting, storage, messaging and extension iframe APIs.
    let popup = await context.newPage();
    await popup.goto(origin + "/popup.html");
    await popup.locator('[data-sub="nes"]').click();
    await page.bringToFront();
    await popup.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["ui.js", "content.js"] });
      await chrome.tabs.sendMessage(tab.id, { action: "startPicker", engine: "retro" });
    });
    await page.locator("#htmlGrid td").first().click();
    const runner = page.frameLocator('iframe[title="holDOM player"]');
    await runner.locator("#romInput").setInputFiles({ name: "installed-test.nes", mimeType: "application/octet-stream", buffer: nesFixture() });
    await page.waitForFunction(() => document.querySelector('iframe[title="holDOM player"]').style.height === "2px");
    await page.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    const tabDensity = page.getByRole("slider", { name: "Pixel density", exact: true });
    await tabDensity.fill("5");
    await popup.getByRole("tab", { name: "Display", exact: true }).click();
    assert.equal(await popup.getByRole("slider", { name: "Pixel density", exact: true }).inputValue(), "2");
    await popup.getByRole("slider", { name: "Pixel density", exact: true }).fill("3");
    await popup.getByRole("button", { name: "RGB", exact: true }).click();
    assert.equal(await tabDensity.inputValue(), "5");
    assert.equal(await page.getByRole("button", { name: "Native", exact: true }).getAttribute("aria-pressed"), "true");
    const originalRunner = page.frames().find(frame => frame.url().includes("runner.html"));
    await originalRunner.evaluate(() => { window.__realSession = "preserved"; });
    await page.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    await page.getByRole("button", { name: "Change display", exact: true }).click();
    await page.locator("#svgGrid rect").first().click();
    assert.equal(await originalRunner.evaluate(() => window.__realSession), "preserved");
    await popup.getByRole("tab", { name: "History", exact: true }).click();
    await popup.getByRole("button", { name: "Play installed-test.nes", exact: true }).waitFor();
    // Reopening in a second tab uses saved bytes, without a file chooser.
    const second = await context.newPage();
    await second.goto(base + "/demo.html");
    const historyId = await popup.evaluate(async () => (await HolDOMHistory.list())[0].id);
    await worker.evaluate(async ({ id }) => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.tabs.sendMessage(tab.id, { action: "startPicker", engine: "retro", historyId: id });
    }, { id: historyId });
    await second.locator("#htmlGrid td").first().click();
    const secondRunner = second.frameLocator('iframe[title="holDOM player"]');
    await secondRunner.locator("#retroName").filter({ hasText: "installed-test.nes" }).waitFor({ state: "attached" });
    await second.waitForFunction(() => document.querySelector('iframe[title="holDOM player"]').style.height === "2px");
    await second.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    assert.equal(await second.getByRole("slider", { name: "Pixel density", exact: true }).inputValue(), "3");
    assert.equal(await second.getByRole("button", { name: "RGB", exact: true }).getAttribute("aria-pressed"), "true");
    await second.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();

    // Generate a tiny valid local video; no third-party media is used.
    await popup.bringToFront();
    const videoBytes = await popup.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 64; canvas.height = 48;
      document.body.append(canvas);
      canvas.getContext("2d").fillRect(0, 0, 64, 48);
      const stream = canvas.captureStream(15);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
      const chunks = [];
      recorder.ondataavailable = event => chunks.push(event.data);
      const stopped = new Promise(resolve => { recorder.onstop = resolve; });
      recorder.start();
      const timer = setInterval(() => {
        const context = canvas.getContext("2d");
        context.fillStyle = "#ffc05a";
        context.fillRect(0, 0, 64, 48);
      }, 60);
      await new Promise(resolve => setTimeout(resolve, 1200));
      recorder.stop(); await stopped; clearInterval(timer);
      stream.getTracks().forEach(track => track.stop());
      canvas.remove();
      return Array.from(new Uint8Array(await new Blob(chunks, { type: "video/webm" }).arrayBuffer()));
    });
    await second.bringToFront();
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.tabs.sendMessage(tab.id, { action: "startPicker", engine: "video" });
    });
    await second.locator("#htmlGrid td").first().click();
    await secondRunner.locator("#fileInput").setInputFiles({ name: "installed-video.webm", mimeType: "video/webm", buffer: Buffer.from(videoBytes) });
    try {
      await second.waitForFunction(() => document.querySelector('iframe[title="holDOM player"]').style.height === "2px", null, { timeout: 10000 });
    } catch (error) {
      console.log("Video import diagnostics:", await secondRunner.locator("body").evaluate(() => ({ name: document.getElementById("fileName").textContent, notice: document.getElementById("runnerNotice").textContent, state: document.getElementById("videoEl").readyState, error: document.getElementById("videoEl").error?.message })));
      throw error;
    }
    const videoFrame = second.frames().find(frame => frame.url().includes("runner.html"));
    await second.getByRole("button", { name: "Pause / Resume", exact: true }).click();
    const playback = await videoFrame.evaluate(() => {
      window.__marker = "video-session";
      return { time: document.getElementById("videoEl").currentTime, src: document.getElementById("videoEl").src };
    });
    await second.getByRole("button", { name: "Change display", exact: true }).click();
    await second.locator("#svgGrid rect").first().click();
    assert.deepEqual(await videoFrame.evaluate(() => ({ marker: window.__marker, time: document.getElementById("videoEl").currentTime, src: document.getElementById("videoEl").src, paused: document.getElementById("videoEl").paused })), { marker: "video-session", ...playback, paused: true });
    await popup.getByRole("tab", { name: "Play", exact: true }).click();
    await popup.getByRole("tab", { name: "History", exact: true }).click();
    await popup.getByRole("button", { name: "Play installed-video.webm", exact: true }).waitFor();

    // The user's exact flow: pick a saved video in the popup, then a screen.
    const fresh = await context.newPage();
    await fresh.goto(base + "/demo.html");
    await popup.getByRole("button", { name: "Play installed-video.webm", exact: true }).click();
    await fresh.locator("#htmlGrid td").first().click();
    const freshRunner = fresh.frameLocator('iframe[title="holDOM player"]');
    await freshRunner.locator("#fileName").filter({ hasText: /^installed-video\.webm$/ }).waitFor({ state: "attached" });
    assert.equal(await fresh.locator('iframe[title="holDOM player"]').evaluate(element => element.style.height), "2px");
    assert.equal(await freshRunner.locator("#dropZone").isVisible(), false);
    await fresh.close();
    popup = await context.newPage();
    await popup.goto(origin + "/popup.html");
    await popup.getByRole("tab", { name: "History", exact: true }).click();

    // Reuse a saved video from a ROM session without uploading or repicking.
    await page.bringToFront();
    await page.evaluate(() => {
      window.__runnerEvents = [];
      addEventListener("message", event => {
        if (event.data?.source === "doom-everywhere-runner" && event.data.type !== "frame") window.__runnerEvents.push(event.data);
      });
    });
    await page.getByRole("button", { name: "Recent files", exact: true }).click();
    await runner.getByRole("button", { name: "Play installed-video.webm", exact: true }).click();
    try {
      await page.waitForFunction(() => document.querySelector('iframe[title="holDOM player"]').src.includes("mode=video"), null, { timeout: 10000 });
    } catch (error) {
      console.log("History switch diagnostics:", await page.evaluate(() => ({ src: document.querySelector('iframe[title="holDOM player"]')?.src, badge: document.getElementById("doom-hud-status")?.textContent, messages: window.__runnerEvents })), await runner.locator("#runnerNotice").textContent(), errors);
      throw error;
    }
    await runner.locator("#fileName").filter({ hasText: /^installed-video\.webm$/ }).waitFor({ state: "attached" });
    assert.equal(await runner.locator("#fileName").textContent(), "installed-video.webm");
    await page.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();
    assert.equal(await page.getByRole("slider", { name: "Pixel density", exact: true }).inputValue(), "5");
    await page.getByRole("button", { name: "Display & Tab Settings", exact: true }).click();

    // A custom WAD follows the same import/history path as ROMs and videos.
    await second.bringToFront();
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      await chrome.tabs.sendMessage(tab.id, { action: "startPicker", engine: "doom" });
    });
    await second.locator("#htmlGrid td").first().click();
    await secondRunner.locator("#wadName").filter({ hasText: /^freedoom1\.wad$/ }).waitFor({ state: "attached" });
    await secondRunner.locator("#wadInput").setInputFiles({ name: "history-test.wad", mimeType: "application/octet-stream", buffer: await fs.readFile(path.join(root, "engine/freedoom1.wad")) });
    await secondRunner.locator("#wadName").filter({ hasText: /^history-test\.wad$/ }).waitFor({ state: "attached" });
    await popup.getByRole("tab", { name: "Play", exact: true }).click();
    await popup.getByRole("tab", { name: "History", exact: true }).click();
    await popup.getByRole("button", { name: "Play history-test.wad", exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context?.close();
    // Only remove the exact temporary directory created by this test.
    assert(path.resolve(fixture).startsWith(path.resolve(os.tmpdir()) + path.sep + "holdom-extension-test-"));
    await fs.rm(fixture, { recursive: true, force: true });
  }
});
