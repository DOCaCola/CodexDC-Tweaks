"use strict";

const { rememberPredictions } = require("./cache.js");

// Runs in the page's main world, with the same query classes as the composer.
// Popped-out side panel tabs use detached-window.html. That page has no composer,
// and its entry module stays pending while Codex keeps a spare window.
async function configure(enabled, install, loadModule = url => import(url)) {
  if (!/^app:\/\/-\/index\.html(?:[?#]|$)/.test(location.href)) return;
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
  const factories = runtime.m;
  function isCacheFactory(factory) {
    const source = String(factory);
    return source.includes("queryHash") && /type:["'`]added["'`],query:/.test(source)
      && /type:["'`]removed["'`],query:/.test(source);
  }
  function attach(exports) {
    const caches = Object.values(exports).filter(value => {
      const proto = value?.prototype;
      return ["build", "get", "findAll", "notify", "subscribe", "onFocus"].every(name => typeof proto?.[name] === "function");
    });
    if (caches.length !== 1) throw new Error("Unsupported Codex prediction query cache");
    globalThis[key] = install(caches[0], localStorage);
  }
  const matches = Object.entries(factories).filter(([, factory]) => isCacheFactory(factory));
  if (matches.length > 1) throw new Error("Ambiguous Codex prediction query cache");
  if (matches.length && runtime.c[matches[0][0]]) {
    attach(runtime.c[matches[0][0]].exports);
    return "installed";
  }

  // On a cold start Rspack registers the query cache in a later chunk.
  // Attach as its factory returns, before the composer builds its first query.
  let registry, restoreFactory;
  function stopWaiting() {
    if (registry && runtime.m === registry) runtime.m = factories;
    restoreFactory?.();
  }
  function watchFactory(id, factory) {
    function wrapped(mod, ...args) {
      const result = Reflect.apply(factory, this, [mod, ...args]);
      stopWaiting();
      try {
        attach(mod.exports);
        console.info("[Remember Predictions] Composer cache attached");
      }
      catch (error) { delete globalThis[key]; console.error("[Remember Predictions] Cache setup failed", error); }
      return result;
    }
    restoreFactory = () => { if (factories[id] === wrapped) factories[id] = factory; };
    factories[id] = wrapped;
  }
  globalThis[key] = stopWaiting;
  if (matches.length) watchFactory(...matches[0]);
  else {
    registry = new Proxy(factories, { set(table, id, factory) {
      if (!isCacheFactory(factory)) return Reflect.set(table, id, factory);
      watchFactory(id, factory);
      if (runtime.m === registry) runtime.m = factories;
      return true;
    } });
    runtime.m = registry;
  }
  return "waiting";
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
        || !/^app:\/\/-\/index\.html(?:[?#]|$)/.test(contents.getURL())) return;
      const status = await contents.executeJavaScript("(" + configure + ")(" + enabled + "," + rememberPredictions + ")");
      if (status === "installed") api.log.info("Remember Predictions is active in the composer");
      if (status === "waiting") api.log.info("Remember Predictions is waiting for the composer cache to load");
    }).catch(error => api.log.error("Remember Predictions could not update the composer cache", error));
    queues.set(contents, next);
    return next;
  }
  function attach(contents) {
    if (pages.has(contents)) return;
    const ready = () => update(contents, true);
    pages.set(contents, ready);
    contents.on("dom-ready", ready);
    contents.on("did-finish-load", ready);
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
      contents.removeListener("did-finish-load", ready);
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
