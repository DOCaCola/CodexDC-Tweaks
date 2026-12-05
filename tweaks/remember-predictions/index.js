"use strict";

const { rememberPredictions } = require("./cache.js");

// Runs in the page's main world, with the same query classes as the composer.
async function configure(enabled, install, loadModule = url => import(url)) {
  if (!/^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(location.href)) return;
  const key = Symbol.for("codexdc.remember-predictions");
  if (!enabled) {
    globalThis[key]?.();
    delete globalThis[key];
    return;
  }
  if (globalThis[key]) return;
  const runtimes = new Set();
  for (const script of document.querySelectorAll("script[type=module][src]")) {
    const module = await loadModule(script.src);
    if (typeof module.__webpack_require__ === "function") runtimes.add(module.__webpack_require__);
  }
  if (runtimes.size !== 1) throw new Error("Unsupported Codex module runtime");
  const [runtime] = runtimes;
  const caches = [];
  for (const [id, factory] of Object.entries(runtime.m)) {
    const source = String(factory);
    if (!source.includes("queryHash") || !/type:["'`]added["'`],query:/.test(source)
      || !/type:["'`]removed["'`],query:/.test(source)) continue;
    for (const value of Object.values(runtime(id))) {
      const proto = value?.prototype;
      if (["build", "get", "findAll", "notify", "subscribe", "onFocus"].every(name => typeof proto?.[name] === "function")) caches.push(value);
    }
  }
  if (caches.length !== 1) throw new Error("Unsupported Codex prediction query cache");
  globalThis[key] = install(caches[0], localStorage);
  return "installed";
}

let cleanup;

function start(api) {
  const { app, webContents } = require("electron");
  const pages = new Map();
  const queues = globalThis[Symbol.for("codexdc.remember-predictions.queues")] ??= new WeakMap();
  let active = true;
  function update(contents, enabled) {
    const next = (queues.get(contents) ?? Promise.resolve()).then(async () => {
      if (contents.isDestroyed() || (enabled && !active)
        || !/^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(contents.getURL())) return;
      const status = await contents.executeJavaScript("(" + configure + ")(" + enabled + "," + rememberPredictions + ")");
      if (status === "installed") api.log.info("Remember Predictions is active in the composer");
    }).catch(error => api.log.error("Remember Predictions could not update the composer cache", error));
    queues.set(contents, next);
    return next;
  }
  function attach(contents) {
    if (pages.has(contents)) return;
    const ready = () => update(contents, true);
    pages.set(contents, ready);
    contents.on("dom-ready", ready);
    contents.once("destroyed", () => pages.delete(contents));
    void ready();
  }
  const created = (_event, contents) => attach(contents);
  app.on("web-contents-created", created);
  for (const contents of webContents.getAllWebContents()) attach(contents);
  cleanup = () => {
    active = false;
    app.removeListener("web-contents-created", created);
    const pending = [];
    for (const [contents, ready] of pages) {
      contents.removeListener("dom-ready", ready);
      pending.push(update(contents, false));
    }
    pages.clear();
    return Promise.all(pending);
  };
}

function stop() {
  const previous = cleanup;
  cleanup = undefined;
  return previous?.();
}

module.exports = { start, stop, configure };
