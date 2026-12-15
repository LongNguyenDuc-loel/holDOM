(() => {
  if (globalThis.HolDOMHistory) return;
  const LIMIT = 10;
  let database;
  let savesDatabase;
  function open() {
    if (!database) database = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Storage is busy — reload the tab or close old holDOM sessions.")), 3000);
      const request = indexedDB.open("holdom-history-v2", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("files")) {
          request.result.createObjectStore("files", { keyPath: "id" });
        }
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          database = null;
        };
        resolve(db);
      };
      request.onerror = () => { clearTimeout(timer); reject(request.error); };
      request.onblocked = () => { clearTimeout(timer); reject(new Error("Close other holDOM windows and try again.")); };
    }).catch(error => { database = null; throw error; });
    return database;
  }
  function openSaves() {
    if (!savesDatabase) savesDatabase = new Promise((resolve, reject) => {
      const request = indexedDB.open("holdom-saves", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("saves")) {
          request.result.createObjectStore("saves", { keyPath: "key" });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          savesDatabase = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("Save storage is busy."));
    }).catch(error => { savesDatabase = null; throw error; });
    return savesDatabase;
  }
  async function transact(mode, action, storeName = "files") {
    const db = storeName === "saves" ? await openSaves() : await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error || new Error("Could not access local storage."));
      action(tx.objectStore(storeName), value => { result = value; });
    });
  }
  const newestFirst = (a, b) => b.lastUsed - a.lastUsed || b.id.localeCompare(a.id);
  async function list() {
    return transact("readonly", (store, done) => {
      // A cursor avoids reading all video blobs just to show their names.
      const entries = [];
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { done(entries.sort(newestFirst)); return; }
        const { file, ...metadata } = cursor.value;
        entries.push(metadata);
        cursor.continue();
      };
    });
  }
  async function remember(file, engine) {
    const id = JSON.stringify([engine, file.name, file.size, file.lastModified]);
    await transact("readwrite", (store, done) => {
      const request = store.getAll();
      request.onsuccess = () => {
        const entries = request.result;
        const lastUsed = Math.max(Date.now(), ...entries.map(item => item.lastUsed + 1));
        const entry = { id, engine, name: file.name, size: file.size, lastUsed, file };
        store.put(entry);
        const sorted = [...entries.filter(item => item.id !== id), entry].sort(newestFirst);
        for (const old of sorted.slice(LIMIT)) store.delete(old.id);
        done(id);
      };
    });
    return id;
  }
  async function get(id) {
    return transact("readonly", (store, done) => {
      const request = store.get(id);
      request.onsuccess = () => done(request.result || null);
    });
  }
  async function remove(id) {
    return transact("readwrite", store => store.delete(id));
  }
  async function saveData(key, data) {
    return transact("readwrite", (store, done) => {
      store.put({ key, updatedAt: Date.now(), data });
      done(true);
    }, "saves");
  }
  async function loadData(key) {
    return transact("readonly", (store, done) => {
      const request = store.get(key);
      request.onsuccess = () => done(request.result ? request.result.data : null);
    }, "saves");
  }
  async function render(container, onPlay) {
    container.replaceChildren();
    const S = globalThis.HolDOMStrings?.COPY?.history;
    const note = document.createElement("p");
    note.className = "holdom-history-note";
    note.textContent = S?.note || "Your 10 most recent files, saved on this device.";
    container.append(note);
    const status = document.createElement("p");
    status.className = "holdom-history-error";
    status.setAttribute("role", "status");
    container.append(status);
    try {
      const entries = await list();
      if (!entries.length) { note.textContent = S?.empty || "No recent files yet."; return; }
      const items = document.createElement("div");
      items.className = "holdom-history-list";
      for (const item of entries) {
        const row = document.createElement("div");
        row.className = "holdom-history-item";
        const info = document.createElement("div");
        info.className = "holdom-history-info";
        const name = document.createElement("span");
        name.className = "holdom-history-name";
        name.textContent = name.title = item.name;
        const meta = document.createElement("span");
        meta.className = "holdom-history-meta";
        const size = item.size >= 1048576 ? `${(item.size / 1048576).toFixed(1)} MB` : `${Math.ceil(item.size / 1024)} KB`;
        const isImg = item.engine === "video" && /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(item.name || "");
        meta.textContent = `${item.engine === "doom" ? "WAD" : item.engine === "retro" ? "ROM" : isImg ? "Image" : "Video"} · ${size} · ${new Date(item.lastUsed).toLocaleDateString()}`;
        info.append(name, meta);
        const play = document.createElement("button");
        play.className = "holdom-history-play";
        play.textContent = S?.playButton || "Play";
        play.setAttribute("aria-label", `Play ${item.name}`);
        play.addEventListener("click", async () => {
          play.disabled = true;
          status.textContent = "";
          try { await onPlay(item); }
          catch (error) { status.textContent = error.message; }
          finally { play.disabled = false; }
        });
        const forget = document.createElement("button");
        forget.className = "holdom-history-remove";
        forget.textContent = "×";
        forget.setAttribute("aria-label", `Remove ${item.name} from history`);
        forget.addEventListener("click", async () => {
          try { await remove(item.id); await render(container, onPlay); }
          catch (error) { status.textContent = error.message; }
        });
        row.append(info, play, forget);
        items.append(row);
      }
      container.append(items);
    } catch (error) {
      status.textContent = `${S?.unavailablePrefix || "History is unavailable: "}${error.message}`;
    }
  }
  globalThis.HolDOMHistory = { LIMIT, list, remember, get, remove, render, saveData, loadData };
})();
