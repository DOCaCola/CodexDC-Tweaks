"use strict";

const STATE_KEY = "__codexdcHideGetPlus__";

// Runs in the app world, where React's message descriptors are available.
function configure({ key, owner, enabled }) {
  if (!/^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(location.href)) return;
  const existing = globalThis[key];
  if (!enabled) {
    if (existing?.owner === owner) {
      existing.stop();
      delete globalThis[key];
    }
    return;
  }
  if (existing?.owner === owner) return;
  existing?.stop();

  const controls = 'button, a, [role="button"], [role="menuitem"]';
  const upsellMessages = new Set([
    "home.header.getPlus",
    "codex.profileDropdown.getPlus",
    "codex.plusResurrection.rejoinPlus",
  ]);
  const marker = "data-codexdc-hide-get-plus";
  const style = document.createElement("style");
  style.textContent = `[${marker}] { display: none !important; }`;
  document.head.append(style);
  const hidden = new Set();

  function hasUpsellMessage(fiber) {
    if (fiber.stateNode instanceof Element && fiber.stateNode.matches(controls)) return false;
    if (upsellMessages.has(fiber.memoizedProps?.id)) return true;
    for (let child = fiber.child; child; child = child.sibling) {
      if (hasUpsellMessage(child)) return true;
    }
    return false;
  }

  function isUpsell(control) {
    if (!control.matches(controls)) return false;
    const fiberKey = Object.keys(control).find(name => name.startsWith("__reactFiber$"));
    if (fiberKey === undefined) return false;
    let fiber = control[fiberKey];
    if (fiber.alternate) {
      let root = fiber;
      while (root.return) root = root.return;
      if (root.stateNode?.current === root.alternate) fiber = fiber.alternate;
    }
    for (let child = fiber.child; child; child = child.sibling) {
      if (hasUpsellMessage(child)) return true;
    }
    return false;
  }

  function refresh(control) {
    if (control.isConnected && isUpsell(control)) {
      if (!hidden.has(control)) {
        hidden.add(control);
        control.setAttribute(marker, "");
      }
    } else if (hidden.delete(control)) control.removeAttribute(marker);
  }

  function collect(node, pending) {
    const element = node instanceof Element ? node : node.parentElement;
    if (!element) return;
    const ownerControl = element.closest(controls);
    if (ownerControl) pending.add(ownerControl);
    for (const control of element.querySelectorAll(controls)) pending.add(control);
  }

  const observer = new MutationObserver(records => {
    const pending = new Set(hidden);
    for (const record of records) {
      // A label can change inside an existing button, while menus can insert
      // entire controls. Evaluate both without walking every chat message.
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      const ownerControl = target?.closest(controls);
      if (ownerControl) pending.add(ownerControl);
      for (const child of record.addedNodes) collect(child, pending);
    }
    for (const control of pending) refresh(control);
  });
  observer.observe(document.documentElement, {
    attributeFilter: ["role"],
    subtree: true, childList: true, characterData: true,
  });
  for (const control of document.querySelectorAll(controls)) refresh(control);
  globalThis[key] = { owner, stop() {
    observer.disconnect();
    for (const control of hidden) control.removeAttribute(marker);
    style.remove();
  } };
}

let teardown;

function start(api) {
  const { randomUUID } = require("node:crypto");
  const { app, webContents } = require("electron");
  const owner = randomUUID();
  const pages = new Map();
  let enabled = true;
  function update(contents) {
    if (contents.isDestroyed()) return;
    const args = JSON.stringify({ key: STATE_KEY, owner, enabled });
    return contents.executeJavaScript(`(${configure})(${args})`).catch(error => {
      if (!contents.isDestroyed()) api.log.error("Could not update the Get Plus controls", error);
    });
  }
  function attach(contents) {
    if (pages.has(contents)) return;
    const ready = () => update(contents);
    const destroyed = () => pages.delete(contents);
    pages.set(contents, { ready, destroyed });
    contents.on("dom-ready", ready);
    contents.once("destroyed", destroyed);
    void ready();
  }
  const created = (_event, contents) => attach(contents);
  app.on("web-contents-created", created);
  for (const contents of webContents.getAllWebContents()) attach(contents);
  teardown = async () => {
    enabled = false;
    app.removeListener("web-contents-created", created);
    const pending = [];
    for (const [contents, { ready, destroyed }] of pages) {
      contents.removeListener("dom-ready", ready);
      contents.removeListener("destroyed", destroyed);
      pending.push(update(contents));
    }
    pages.clear();
    await Promise.all(pending);
  };
}

function stop() {
  const cleanup = teardown;
  teardown = undefined;
  return cleanup?.();
}

module.exports = { start, stop, __test: { configure } };
