"use strict";

const { existsSync, readFileSync, rmSync } = require("node:fs");
const { dirname, join } = require("node:path");

const DEFAULT_DAYS = 14;
const MAX_DAYS = 3650;

// Main-process tweak storage lives outside the Chromium profile.
function createPreferences(storage) {
  let revision = 0;
  function snapshot() {
    return {
      revision,
      projectColors: storage.get("projectColors", {}),
      tintBackgrounds: storage.get("tintBackgrounds", true),
      autoHide: storage.get("autoHide", false),
      autoHideDays: storage.get("autoHideDays", DEFAULT_DAYS),
      // Project ID to the name it had when it was hidden.
      hiddenProjects: storage.get("hiddenProjects", {}),
      // Project ID to the time it was last unhidden, which counts as a use.
      shownProjects: storage.get("shownProjects", {}),
      // Chat key, as in the sidebar's rows, to the emoji in front of its title.
      chatIcons: storage.get("chatIcons", {}),
    };
  }
  function validKey(key) {
    try {
      const pair = JSON.parse(key);
      return Array.isArray(pair) && pair.length === 2 && pair.every(id => typeof id === "string" && id.length > 0);
    } catch { return false; }
  }
  function validColor(color) {
    return typeof color === "string" && /^(?:blue|green|yellow|red|pink|purple|gray|auto|#[a-fA-F\d]{6})$/.test(color);
  }
  function setColor(key, color) {
    if (!validKey(key) || !(color === "none" || validColor(color))) throw new Error("Invalid project color");
    const colors = { ...storage.get("projectColors", {}) };
    if (color === "none") delete colors[key];
    else colors[key] = color;
    storage.set("projectColors", colors);
  }
  function hide({ id, label }) {
    if (typeof id !== "string" || !id || typeof label !== "string") throw new Error("Invalid project");
    storage.set("hiddenProjects", { ...storage.get("hiddenProjects", {}), [id]: label });
  }
  function show({ id }) {
    if (typeof id !== "string" || !id) throw new Error("Invalid project");
    const hidden = { ...storage.get("hiddenProjects", {}) };
    delete hidden[id];
    storage.set("hiddenProjects", hidden);
    storage.set("shownProjects", { ...storage.get("shownProjects", {}), [id]: Date.now() });
  }
  function setDays(days) {
    if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) throw new Error("Invalid number of days");
    storage.set("autoHideDays", days);
  }
  function setChatIcon({ chat, emoji }) {
    if (typeof chat !== "string" || !chat) throw new Error("Invalid chat");
    if (emoji !== null && !(typeof emoji === "string" && emoji.length <= 64 && /^[\p{Emoji}\p{Emoji_Component}]+$/u.test(emoji))) {
      throw new Error("Invalid chat icon");
    }
    const icons = { ...storage.get("chatIcons", {}) };
    if (emoji === null) delete icons[chat];
    else icons[chat] = emoji;
    storage.set("chatIcons", icons);
  }
  return {
    load: snapshot,
    edit(change) {
      if (typeof change?.tintBackgrounds === "boolean") storage.set("tintBackgrounds", change.tintBackgrounds);
      else if (typeof change?.autoHide === "boolean") storage.set("autoHide", change.autoHide);
      else if (change?.autoHideDays !== undefined) setDays(change.autoHideDays);
      else if (change?.hide) hide(change.hide);
      else if (change?.show) show(change.show);
      else if (change?.chatIcon) setChatIcon(change.chatIcon);
      else setColor(change?.key, change?.color);
      revision++;
      return snapshot();
    },
  };
}

// Project Manager replaces Project Colors. Take over its choices once, then
// discard its file. Choices already made here win.
function importProjectColors(storage, file) {
  if (!existsSync(file)) return false;
  const previous = JSON.parse(readFileSync(file, "utf8"));
  for (const name of ["projectColors", "tintBackgrounds"]) {
    if (previous[name] !== undefined && storage.get(name) === undefined) storage.set(name, previous[name]);
  }
  storage.flush();
  rmSync(file);
  return true;
}

function startPreferences(api) {
  const { ipcMain, webContents } = require("electron");
  // The host keeps tweak-data/<id> and storage/<id>.json in one directory.
  const previous = join(dirname(dirname(api.fs.dataDir)), "storage", "local.project-colors.json");
  if (importProjectColors(api.storage, previous)) api.log.info("Imported the Project Colors settings");
  const store = createPreferences(api.storage);
  const prefix = "codexpp:local.project-manager:";
  function broadcast(state) {
    for (const page of webContents.getAllWebContents()) {
      if (!page.isDestroyed() && /^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(page.getURL())) {
        page.send(prefix + "changed", state);
      }
    }
  }
  api.ipc.handle("load", () => store.load());
  api.ipc.handle("edit", change => broadcast(store.edit(change)));
  return () => {
    ipcMain.removeHandler(prefix + "load");
    ipcMain.removeHandler(prefix + "edit");
  };
}

module.exports = { createPreferences, importProjectColors, startPreferences };
