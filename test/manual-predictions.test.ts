import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import { QueryClient } from "@tanstack/query-core";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { configurePredictions, predict } = require("../tweaks/codex-lb/prediction-page.js");
const target = { hostId: "local", threadId: "thread", latestTurnId: "turn" };
const result = { generationTrigger: "manual", sourceTurnId: "turn", text: "Check that change" };
const key = ["cumberbatch", "account", "user", target];
const settle = () => new Promise(resolve => setImmediate(resolve));

test("an invalidated account, model, editor or turn never receives a late suggestion", async () => {
  for (const change of [{ account: "other" }, { user: "other" }, { model: "other" }, { provider: "other" },
    { editor: {} }, { target: { ...target, latestTurnId: "next" } }, { target: null }]) {
    const client = new QueryClient();
    const state = { client, target, editor: {}, account: "account", user: "user", model: "model", provider: "lb",
      service: { requestUserMessagePrediction: async () => result } };
    const pending = predict(() => state);
    Object.assign(state, change);
    assert.equal(await pending, "stale");
    assert.equal(client.getQueryCache().getAll().length, 0);
  }
});

test("cancel a delayed automatic read before publishing a manual suggestion", async () => {
  const client = new QueryClient();
  const automatic = Promise.withResolvers<null>();
  const cached = client.fetchQuery({ queryKey: key, queryFn: () => automatic.promise }).catch(() => null);
  const state = { client, account: "account", user: "user", target,
    service: { requestUserMessagePrediction: async () => result } };
  assert.equal(await predict(() => state), "suggested");
  automatic.resolve(null);
  await cached;
  assert.deepEqual(client.getQueryData(key), result);
});

test("button and /predict act on the same empty editor, respect the master switch and dispose cleanly", async t => {
  const dom = new JSDOM('<div data-composer-leading-controls><div class="grow-2"><div class="flex w-max"></div></div></div><div contenteditable tabindex="0"></div>',
    { url: "app://-/index.html", runScripts: "outside-only", pretendToBeVisual: true });
  const w = dom.window;
  t.after(() => w.close());
  const frame = async () => { await settle(); await new Promise(resolve => w.requestAnimationFrame(resolve)); };
  const editor = w.document.querySelector<HTMLElement>("[contenteditable]")!;
  const footer = w.document.querySelector<HTMLElement>("[data-composer-leading-controls]")!;
  const client = new QueryClient();
  const content = { size: 0 };
  const view = { dom: editor, focus: () => editor.focus(), editable: true,
    state: { doc: { childCount: 1, firstChild: { type: { name: "paragraph" }, content } } } };
  const token = { id: "composer" };
  const scope = { value: { kind: "local" }, token };
  const chain = new w.Map([[token.id, scope]]);
  const props = { conversationId: "thread", composerContext: { composerController: { view }, threadExecutionHostId: "local" },
    prediction: { Component: () => {}, props: { canShowPrediction: true } } };
  (footer as any).__reactFiber$x = { memoizedProps: props, return: { memoizedProps: { value: chain } } };
  const data: any = { target, account: "account", user: "user", provider: "lb", model: "claude", enabled: true, mode: {}, dismissed: null };
  let watch: Function;
  const live = { getOwnValue: () => null, queryClient: client, get: (k: string) => k === "target" && data.dismissed ? null : data[k],
    set: (k: string, value: any) => { data[k] = value; }, watch: (fn: Function) => { watch = fn; fn(live); return () => {}; } };
  let calls = 0;
  let next = Promise.withResolvers<any>();
  const service = { requestUserMessagePrediction(args: object) {
    calls++;
    assert.deepEqual({ ...args }, { ...target, generationTrigger: "manual" });
    return next.promise;
  } };
  const refs = Object.fromEntries([...Object.keys(data), "services", "composer"].map(k => [k, ["api", k]]));
  const runtime = { m: {}, c: { api: { exports: { ...Object.fromEntries(Object.keys(data).map(k => [k,k])),
    services: { cumberbatch: service }, composer: token } },
    scope: { exports: { scopeFor: () => ({ getOwnValue: live.getOwnValue, ...live }) } } } };
  const script = w.document.createElement("script");
  script.type = "module";
  script.src = "app://-/entry.js";
  w.document.head.append(script);
  const configure = w.eval("(" + configurePredictions + ")");
  const config = { owner: "owner", models: [["lb", ["claude"]]] };
  configure(config, () => ({ ...refs, scopeModule: "scope" }), predict, async () => ({ __webpack_require__: runtime }));
  await frame();
  await frame();
  const button = w.document.querySelector<HTMLButtonElement>("[data-codexlb-predict]")!;
  assert.ok(button);
  assert.equal(button.parentElement?.parentElement, footer.querySelector(".w-max"));
  assert.equal(calls, 0);
  const entry = w.eval("(() => {const module = {};" + readFileSync("tweaks/codex-lb/entry.js", "utf8") + ";return module.exports})()");
  let command: any;
  const handle = { unregister() {} };
  entry.start({ process: "renderer", composer: { slashCommands: { register(c: any) { command = c; return handle; } } },
    settings: { register: () => handle } });
  assert.equal(command.name, "predict");
  button.click();
  command.execute();
  await settle();
  assert.equal(calls, 1);
  next.resolve(result);
  await settle();
  assert.deepEqual(client.getQueryData(key), result);
  data.enabled = false;
  watch!(live);
  await frame();
  assert.equal(button.disabled, true);
  command.execute();
  await settle();
  assert.equal(calls, 1);
  data.enabled = true;
  content.size = 4;
  command.execute();
  await settle();
  assert.equal(calls, 1);
  content.size = 0;
  data.dismissed = "turn";
  next = Promise.withResolvers<any>();
  command.execute();
  await settle();
  assert.equal(calls, 2);
  assert.equal(data.dismissed, null);
  content.size = 4;
  next.resolve({ ...result, text: "do not replace draft" });
  await settle();
  assert.deepEqual(client.getQueryData(key), result);
  entry.stop();
  configure({ ...config, models: [] });
  assert.equal(button.isConnected, false);
});

test("the mode selector persists immediately, survives restart and unregisters its handlers", async t => {
  const { registerPredictionMode } = require("../tweaks/codex-lb/index.js").__test;
  const w = new JSDOM("", { runScripts: "outside-only" }).window;
  t.after(() => w.close());
  const entry = w.eval("(() => {const module = {};" + readFileSync("tweaks/codex-lb/entry.js", "utf8") + ";return module.exports})()");
  let settings: any;
  let mode: any;
  let unregistered = 0;
  let removed = 0;
  const registry = { automatic: false };
  const host = { ipcMain: { removeHandler(name: string) {
    assert.equal(name, "codexpp:local.codex-lb:prediction-mode");
    removed++;
  } } };
  const prefs = new Map<string, string>();
  const api = {
    manifest: { id: "local.codex-lb" },
    ipc: {
      handle(name: string, handler: Function) { assert.equal(name, "prediction-mode"); mode = handler; },
      invoke(name: string, ...args: string[]) { assert.equal(name, "prediction-mode"); return mode(...args); },
    },
    storage: { get: (k: string, initial: string) => prefs.get(k) ?? initial, set: (k: string, v: string) => prefs.set(k, v) },
  };
  const handle = { unregister() { unregistered++; } };
  const stop = registerPredictionMode(api, host, registry);
  entry.start({ process: "renderer", ipc: api.ipc, composer: { slashCommands: { register: () => handle } },
    settings: { register(s: any) { settings = s; return handle; } } });
  const unmount = settings.render(w.document.body);
  await settle();
  const select = w.document.querySelector("select")!;
  assert.equal(select.value, "automatic");
  assert.equal(registry.automatic, true);
  select.value = "manual";
  select.dispatchEvent(new w.Event("change"));
  await settle();
  assert.equal(registry.automatic, false);
  assert.throws(() => mode("invalid"), /Invalid prediction mode/);
  unmount();
  entry.stop();
  stop();
  assert.equal(unregistered, 2);
  assert.equal(removed, 1);
  const restarted = { automatic: true };
  registerPredictionMode(api, host, restarted)();
  assert.equal(restarted.automatic, false);
});
