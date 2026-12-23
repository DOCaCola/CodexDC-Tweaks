import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";

const require = createRequire(import.meta.url);
const entry = require.resolve("../tweaks/html-file-links/index.js");
const { install } = require(entry).__test;
const page = pathToFileURL("folder #1/Über view.html").href + "#part%202";

function message(changes = {}) {
  return {
    method: "openBrowserPanel",
    args: [{ open: true, conversationId: "thread", url: page, source: "manual", initiator: "open_in_browser_bridge", ...changes }],
  };
}

function fixture() {
  const external: string[] = [];
  const native: unknown[] = [];
  const warnings: string[] = [];
  const log = { info() {}, warn(text: string) { warnings.push(text); } };
  const shell = { async openExternal(url: string) { external.push(url); } };
  const settingsStore = {
    preference: "external-browser",
    getEffective(key: string) {
      assert.equal(key, "open-local-url-in-target-preference");
      return this.preference;
    },
  };
  const shellViews = {
    send(_contents: object, call: unknown, _canSend: () => boolean) {
      assert.equal(this, shellViews);
      native.push(call);
    },
  };
  const manager = { shellViews, options: { settingsStore } };
  const send = (call: unknown, alive = true) => shellViews.send({}, call, () => alive);
  return { manager, settingsStore, shell, native, external, send, log, warnings };
}

test("HTML files follow preference changes and preserve escaping and anchors", () => {
  const f = fixture();
  const stop = install(f.manager, f.shell, f.log);
  f.send(message());
  f.settingsStore.preference = "in-app-browser";
  const internal = message();
  f.send(internal);
  f.settingsStore.preference = "external-browser";
  const short = pathToFileURL("index.HTM").href;
  f.send(message({ url: short, conversationId: undefined }));
  stop();
  f.send(internal);
  assert.deepEqual(f.external, [page, short]);
  assert.deepEqual(f.native, [internal, internal]);
});

test("URL bridge, explicit tabs, automation and other shell calls pass through unchanged", () => {
  const f = fixture();
  install(f.manager, f.shell, f.log);
  const calls = [
    message({ hostId: undefined, presentationIntent: undefined }),
    message({ browserTabId: "manual:1" }),
    message({ source: "browser_use", initiator: "browser_use" }),
    message({ initiator: "os_open" }),
    message({ open: false }),
    { method: "systemThemeChanged", args: [true] },
    ...["https://example.org/a.html", "http://localhost:3000/", "file://server/share/x.html",
      "file:////server/share/x.html", "file:///C:/bad%2Fname.html", "file:///C:/a.html.txt",
      "file:///C:/file.txt#test.html", "invalid"].map(url => message({ url })),
  ];
  for (const call of calls) f.send(call);
  assert.deepEqual(f.external, []);
  assert.deepEqual(f.native, calls);
});

test("a failed launch reports the error and restores the preview only for a live view", async () => {
  const f = fixture();
  f.shell.openExternal = async () => { throw Error("No handler"); };
  install(f.manager, f.shell, f.log);
  const call = message();
  f.send(call);
  f.send(message(), false);
  await Promise.resolve();
  assert.equal(f.warnings.length, 2);
  assert.deepEqual(f.native, [call]);
});

test("cold start, disable and hot reload attach one handler and remove the startup listener", () => {
  const f = fixture();
  const app = new EventEmitter();
  const context = {
    URL, module: { exports: {} as any },
    require: (id: string) => id === "electron" ? { app, shell: f.shell } : require(id),
    __codexpp_window_services__: undefined as undefined | { windowManager: typeof f.manager },
  };
  runInNewContext(readFileSync(entry, "utf8"), context);
  const tweak = context.module.exports;
  const original = f.manager.shellViews.send;
  tweak.start(f);
  tweak.stop();
  assert.equal(app.listenerCount("web-contents-created"), 0);
  tweak.start(f);
  context.__codexpp_window_services__ = { windowManager: f.manager };
  app.emit("web-contents-created");
  assert.equal(app.listenerCount("web-contents-created"), 0);
  f.send(message());
  tweak.stop();
  assert.equal(f.manager.shellViews.send, original);
  tweak.start(f);
  f.send(message());
  tweak.stop();
  assert.deepEqual(f.external, [page, page]);
  assert.deepEqual(f.native, []);
});
