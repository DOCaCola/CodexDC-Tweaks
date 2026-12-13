"use strict";

const { randomUUID } = require("node:crypto");
const { createTurnClock } = require("./clock.js");
const { loadDesktop } = require("./native.js");
const { install } = require("./page.js");
const key = "__codexdcTurnActivityIndicator__";
let stopCurrent;

function start(api) {
  const { app, webContents } = require("electron");
  const owner = randomUUID();
  const pages = new Map();
  function update(contents, enabled) {
    if (contents.isDestroyed() || !/^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(contents.getURL())) return;
    const args = JSON.stringify({ key, owner, enabled });
    return contents.executeJavaScript(`(${install})(${args}, ${loadDesktop}, ${createTurnClock})`).catch(error => {
      if (!contents.isDestroyed()) api.log.error("Could not load the turn activity indicator", error);
    });
  }
  function attach(contents) {
    if (pages.has(contents)) return;
    const ready = () => update(contents, true);
    const destroyed = () => pages.delete(contents);
    pages.set(contents, { ready, destroyed });
    contents.on("dom-ready", ready);
    contents.once("destroyed", destroyed);
    void ready();
  }
  const created = (_event, contents) => attach(contents);
  app.on("web-contents-created", created);
  for (const contents of webContents.getAllWebContents()) attach(contents);
  stopCurrent = async () => {
    app.removeListener("web-contents-created", created);
    const pending = [];
    for (const [contents, { ready, destroyed }] of pages) {
      contents.removeListener("dom-ready", ready);
      contents.removeListener("destroyed", destroyed);
      pending.push(update(contents, false));
    }
    pages.clear();
    await Promise.all(pending);
  };
}

function stop() {
  const cleanup = stopCurrent;
  stopCurrent = undefined;
  return cleanup?.();
}

module.exports = { start, stop };
