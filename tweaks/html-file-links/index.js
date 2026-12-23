"use strict";

const { fileURLToPath, pathToFileURL } = require("node:url");

// OpenIn resolves the workspace path and checks the host, target and line
// before issuing this call. The URL bridge also sends openBrowserPanel, but
// includes host and presentation fields even when their values are undefined.
const fileFields = new Set(["open", "conversationId", "url", "source", "initiator"]);

function localHtmlUrl(call) {
  if (call.method !== "openBrowserPanel") return;
  const [request] = call.args;
  if (request.open !== true || request.source !== "manual" ||
      request.initiator !== "open_in_browser_bridge" ||
      !Object.hasOwn(request, "conversationId") ||
      !Object.keys(request).every(key => fileFields.has(key))) return;

  const url = URL.parse(request.url);
  if (url?.protocol !== "file:" || url.host || url.pathname.startsWith("//") ||
      !/\.html?$/i.test(url.pathname)) return;

  // Only accept local URLs in the form produced by OpenIn's pathToFileURL.
  // Preserve its original escaping and optional fragment for the browser.
  try {
    const path = fileURLToPath(url);
    if (pathToFileURL(path).href + url.hash === request.url) return request.url;
  } catch {
    // An invalid file URL belongs to the original handler.
  }
}

function install(manager, shell, log) {
  const views = manager.shellViews;
  const settings = manager.options?.settingsStore;
  if (typeof views?.send !== "function" || typeof settings?.getEffective !== "function") {
    log.warn("External HTML Links cannot access this desktop build's browser settings or shell views.");
    return;
  }
  const send = views.send;
  let active = true;
  function route(contents, call, canSend) {
    const url = active && localHtmlUrl(call);
    if (!url || settings.getEffective("open-local-url-in-target-preference") !== "external-browser") {
      return send.call(this, contents, call, canSend);
    }
    shell.openExternal(url).catch(error => {
      log.warn("Could not open the HTML file externally. Restoring the desktop preview.", error);
      if (canSend()) send.call(this, contents, call, canSend);
    });
  }
  views.send = route;
  log.info("External HTML Links is using the Local URL open destination setting.");
  return () => {
    active = false;
    if (views.send === route) views.send = send;
  };
}

let dispose;

function start(api) {
  const { app, shell } = require("electron");
  // Main tweaks start before window services exist on a cold launch.
  function attach() {
    const manager = globalThis.__codexpp_window_services__?.windowManager;
    if (!manager) return;
    app.removeListener("web-contents-created", attach);
    dispose = install(manager, shell, api.log);
  }
  app.on("web-contents-created", attach);
  dispose = () => app.removeListener("web-contents-created", attach);
  attach();
}

function stop() {
  dispose?.();
  dispose = undefined;
}

module.exports = { start, stop, __test: { install } };
