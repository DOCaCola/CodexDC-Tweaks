"use strict";

const { randomUUID } = require("node:crypto");
const { configureUsageLocks } = require("./usage-locks.js");
const { findUsageModules } = require("./usage-modules.js");
const { configureUsageResetNotice } = require("./usage-reset-notice.js");

const NOTICE_KEY = "__codexdcUsageResetNotice__";
const STATE_KEY = "__codexdcUsageLockOverride__";
const QUEUE_KEY = Symbol.for("codexdc.usage-lock-override.queues");

// Popped-out side panel tabs use detached-window.html. That page has no chat
// input, and its entry module stays pending while Codex keeps a spare window.
function isAppPage(url) {
  return /^app:\/\/-\/index\.html(?:[?#]|$)/.test(url);
}

// Codex loads its usage modules lazily from thousands of Rspack chunks. Each
// page discovers them in its live module runtime instead of scanning the app.
function createController(host, log, queues) {
  const owner = randomUUID();
  const pages = new Map();
  let active = true;

  // The initial injection often precedes the app's lazy usage modules. Follow
  // startup without blocking the per-window queue used for stop and reload.
  function report(contents, result, attempts = 30) {
    const page = pages.get(contents);
    if (!active || !page) return;
    const details = { window: contents.id, ...result };
    if (result.status === "failed") return log.error("Usage lock override failed", details);
    if (result.status !== "waiting") return log.info("Usage lock override", details);
    if (!attempts) return log.warn("Usage lock override still waiting", details);
    page.timer = setTimeout(async () => {
      if (contents.isDestroyed() || !isAppPage(contents.getURL())) return;
      try {
        const status = await contents.executeJavaScript(`globalThis[${JSON.stringify(STATE_KEY)}]?.status()`);
        if (status && pages.get(contents) === page) report(contents, status, attempts - 1);
      } catch (error) {
        if (active && !contents.isDestroyed()) log.error("Usage lock override status check failed", error);
      }
    }, 1000);
  }

  function enqueue(contents, enabled) {
    const page = pages.get(contents);
    const previous = queues.get(contents) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      if (contents.isDestroyed() || !isAppPage(contents.getURL()) || (enabled && page !== pages.get(contents))) return;
      const noticeArgs = JSON.stringify({ key: NOTICE_KEY, owner, enabled });
      try {
        const status = await contents.executeJavaScript(`(${configureUsageResetNotice})(${noticeArgs})`);
        if (enabled && status === "active") log.info("Usage reset notice suppression active", { window: contents.id });
      } catch (error) {
        if (!contents.isDestroyed()) log.error("Usage reset notice suppression failed", error);
      }
      if (contents.isDestroyed() || !isAppPage(contents.getURL()) || (enabled && page !== pages.get(contents))) return;
      const args = JSON.stringify({ key: STATE_KEY, owner, enabled });
      const result = await contents.executeJavaScript(`(${configureUsageLocks})(${args}, ${findUsageModules})`);
      if (enabled && page === pages.get(contents)) report(contents, result);
    }).catch((error) => {
      if (!contents.isDestroyed()) log.error("Usage lock override failed", error);
    });
    queues.set(contents, next);
    return next;
  }

  function attach(contents) {
    if (pages.has(contents)) return;
    const ready = () => {
      clearTimeout(pages.get(contents)?.timer);
      pages.set(contents, { ready, destroyed });
      void enqueue(contents, true);
    };
    const destroyed = () => {
      clearTimeout(pages.get(contents).timer);
      pages.delete(contents);
    };
    contents.on("dom-ready", ready);
    contents.once("destroyed", destroyed);
    ready();
  }

  const created = (_event, contents) => attach(contents);
  host.app.on("web-contents-created", created);
  for (const contents of host.webContents.getAllWebContents()) attach(contents);

  return {
    async stop() {
      active = false;
      host.app.removeListener("web-contents-created", created);
      const pending = [];
      for (const [contents, { ready, destroyed, timer }] of pages) {
        clearTimeout(timer);
        contents.removeListener("dom-ready", ready);
        contents.removeListener("destroyed", destroyed);
        pending.push(enqueue(contents, false));
      }
      pages.clear();
      await Promise.all(pending);
    },
  };
}

let controller;

function start(api) {
  // Owl is a custom Chromium host. Its Node compatibility API keeps this
  // module name; no stock Electron process or worker-thread port is assumed.
  const host = require("electron");
  const queues = globalThis[QUEUE_KEY] ??= new WeakMap();
  controller = createController(host, api.log, queues);
}

function stop() {
  const previous = controller;
  controller = undefined;
  return previous?.stop();
}

module.exports = {
  start,
  stop,
  __test: { isAppPage, createController },
};
