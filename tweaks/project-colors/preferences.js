"use strict";

// Main-process tweak storage lives outside the Chromium profile. Only import
// legacy values for settings that have never been saved in this store.
function createPreferences(storage) {
  let revision = 0;
  function snapshot() {
    return {
      revision,
      projectColors: storage.get("projectColors", {}),
      tintBackgrounds: storage.get("tintBackgrounds", true),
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
  return {
    load(legacy) {
      if (storage.get("projectColors") === undefined) {
        const colors = Object.entries(legacy?.projectColors ?? {}).filter(([key, color]) => validKey(key) && validColor(color));
        if (colors.length) { storage.set("projectColors", Object.fromEntries(colors)); revision++; }
      }
      if (storage.get("tintBackgrounds") === undefined && typeof legacy?.tintBackgrounds === "boolean") {
        storage.set("tintBackgrounds", legacy.tintBackgrounds);
        revision++;
      }
      return snapshot();
    },
    edit(change) {
      if (typeof change?.tintBackgrounds === "boolean") {
        storage.set("tintBackgrounds", change.tintBackgrounds);
      } else {
        if (!validKey(change?.key) || !(change.color === "none" || validColor(change.color))) throw new Error("Invalid project color");
        const colors = { ...storage.get("projectColors", {}) };
        if (change.color === "none") delete colors[change.key];
        else colors[change.key] = change.color;
        // An explicitly empty map must win over an older renderer's choices.
        storage.set("projectColors", colors);
      }
      revision++;
      return snapshot();
    },
  };
}

function startPreferences(api) {
  const { ipcMain, webContents } = require("electron");
  const store = createPreferences(api.storage);
  const prefix = "codexpp:local.project-colors:";
  function broadcast(state) {
    for (const page of webContents.getAllWebContents()) {
      if (!page.isDestroyed() && /^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(page.getURL())) {
        page.send(prefix + "changed", state);
      }
    }
  }
  api.ipc.handle("load", legacy => {
    const state = store.load(legacy);
    broadcast(state);
    return state;
  });
  api.ipc.handle("edit", change => broadcast(store.edit(change)));
  return () => {
    ipcMain.removeHandler(prefix + "load");
    ipcMain.removeHandler(prefix + "edit");
  };
}

module.exports = { createPreferences, startPreferences };
