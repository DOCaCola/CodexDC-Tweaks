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

test("a chat left while waiting keeps its suggestion unless the account changes", async () => {
  for (const [change, outcome] of [[{}, "suggested"], [{ account: "other" }, "stale"], [{ user: "other" }, "stale"]] as const) {
    const client = new QueryClient();
    const identity = { client, account: "account", user: "user" };
    let state: object = { ...identity, target, service: { requestUserMessagePrediction: async () => result } };
    const pending = predict(() => state);
    state = { ...identity, left: true, ...change };
    assert.equal(await pending, outcome);
    assert.deepEqual(client.getQueryCache().getAll().map(query => query.queryKey), outcome === "suggested" ? [key] : []);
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
  const data: any = { target, account: "account", user: "user", provider: "lb", model: "claude", enabled: true, mode: {}, dismissed: null,
    threadStatus: { type: "idle" }, turnKeys: [{ entityKey: "last" }], turnDetails: { turnId: "turn", status: "completed" } };
  const stock = { id: "compact" };
  let commands: any[] = [stock];
  const commandList = { set(update: Function) { commands = Array.from(update(commands)); } };
  let watch: Function;
  const live = { resolve(k: string) { assert.equal(k, "commands"); return commandList; }, getOwnValue: () => null, queryClient: client,
    get: (k: string) => k === "target" && data.dismissed === data.target?.latestTurnId ? null : data[k],
    set: (k: string, value: any) => { data[k] = value; }, watch: (fn: Function) => { watch = fn; fn(live); return () => {}; } };
  let calls = 0;
  let next = Promise.withResolvers<any>();
  const service = { requestUserMessagePrediction(args: object) {
    calls++;
    assert.deepEqual({ ...args }, { ...target, generationTrigger: "manual" });
    return next.promise;
  } };
  const subscriptions = new Set<(changed: boolean) => void>();
  const onTransaction = (editor: object, listener: (changed: boolean) => void) => {
    assert.equal(editor, view);
    subscriptions.add(listener);
    return () => subscriptions.delete(listener);
  };
  const refs = Object.fromEntries([...Object.keys(data), "services", "composer", "onTransaction", "commands", "jsx"].map(k => [k, ["api", k]]));
  const Tooltip = Object.assign(() => {}, { Trigger: {}, Content: {}, TriggerDecorator: {} });
  let tooltip: string, unmounted = false;
  function createRoot(node: HTMLElement) {
    const button = w.document.createElement("button");
    node.append(button);
    return {
      render({ type, props }: any) {
        assert.equal(type, Tooltip);
        assert.equal(props.side, "bottom");
        tooltip = props.content;
        const trigger = props.children;
        assert.equal(trigger.type, "span");
        const { onClick, className, disabled, ...attrs } = trigger.props.children.props;
        assert.equal(attrs["aria-label"], tooltip);
        assert.equal(attrs.title, undefined);
        button.setAttribute("data-codexlb-predict", attrs["data-codexlb-predict"]);
        Object.assign(button, { onclick: onClick, className, disabled });
      },
      unmount() { unmounted = true; node.replaceChildren(); },
    };
  }
  const runtime = { m: { tooltip: "releaseOnHide:" }, c: {
    tooltip: { exports: { Tooltip } }, dom: { exports: { createRoot } },
    api: { exports: { ...Object.fromEntries(Object.keys(data).map(k => [k,k])),
    services: { cumberbatch: service }, composer: token, onTransaction, commands: "commands", jsx: (type: string, props: object) => ({ type, props }) } },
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
  assert.equal(button.closest(".w-max"), footer.querySelector(".w-max"));
  assert.equal(tooltip!, "Predict next message · /predict");
  assert.equal(calls, 0);
  assert.ok(button.classList.contains("enabled:hover:bg-primary-ghost-hover"));
  assert.deepEqual(commands.map(c => c.id), ["compact", "predict"]);
  const command = commands[1];
  assert.equal(command.requiresEmptyComposer, true);
  assert.equal(command.Icon({}).type, "svg");
  data.dismissed = "turn";
  watch!(live);
  await frame();
  assert.equal(button.disabled, false, "a dismissed suggestion can be retried on the same completed turn");
  // Thread activity can arrive before the first in-progress turn record.
  // A stale dismissal must never authorize a retry during either phase.
  data.threadStatus = { type: "active" };
  data.target = null;
  watch!(live);
  await frame();
  assert.equal(button.disabled, true);
  assert.equal(tooltip!, "Wait for a completed turn");
  assert.deepEqual(commands, [stock]);
  button.click();
  command.onSelect();
  await frame();
  assert.equal(data.dismissed, "turn");
  assert.equal(calls, 0);
  data.threadStatus = { type: "idle" };
  data.turnDetails = { turnId: "next", status: "inProgress" };
  content.size = 4;
  watch!(live);
  await frame();
  assert.deepEqual(commands, [stock]);
  content.size = 0;
  subscriptions.forEach(fn => fn(true));
  await frame();
  assert.equal(button.disabled, true);
  data.turnDetails.status = "completed";
  watch!(live);
  await frame();
  assert.equal(button.disabled, true, "an older dismissal cannot stand in for a missing target");
  data.target = { ...target, latestTurnId: "next" };
  watch!(live);
  await frame();
  assert.equal(button.disabled, false);
  assert.equal(commands[1], command);
  data.target = target;
  data.dismissed = null;
  data.turnDetails = { turnId: "turn", status: "completed" };
  watch!(live);
  await frame();
  assert.equal(button.disabled, false);
  assert.equal(commands[1], command);
  // Desktop can restore or clear drafts without a DOM input event.
  content.size = 8;
  subscriptions.forEach(fn => fn(true));
  await frame();
  assert.equal(button.disabled, true);
  content.size = 0;
  subscriptions.forEach(fn => fn(true));
  await frame();
  assert.equal(button.disabled, false, "clearing the editor must re-enable the button");
  // A background or restored prediction arrives without an editor input.
  client.setQueryData(["cumberbatch", "other", "user", target], result);
  client.setQueryData(key, { ...result, sourceTurnId: "older" });
  await frame();
  assert.equal(button.disabled, false);
  client.setQueryData(key, { ...result, generationTrigger: "catch_up" });
  await frame();
  assert.equal(button.disabled, true);
  assert.equal(tooltip!, "A prediction is already available");
  assert.deepEqual(commands, [stock]);
  client.setQueryData(key, { ...result, text: null });
  await frame();
  assert.equal(button.disabled, false, "an abstention must allow another attempt");
  client.setQueryData(key, result);
  await frame();
  assert.equal(button.disabled, true);
  client.removeQueries({ queryKey: key, exact: true });
  await frame();
  assert.equal(button.disabled, false);
  assert.equal(calls, 0);
  button.click();
  command.onSelect();
  await frame();
  assert.equal(calls, 1);
  assert.equal(tooltip!, "Predicting…");
  next.resolve(result);
  await frame();
  assert.deepEqual(client.getQueryData(key), result);
  assert.equal(button.disabled, true);
  assert.equal(tooltip!, "A prediction is already available");
  assert.deepEqual(commands, [stock]);
  button.click();
  command.onSelect();
  await frame();
  assert.equal(calls, 1, "a stale slash command cannot request a duplicate suggestion");
  data.enabled = false;
  watch!(live);
  await frame();
  assert.equal(button.disabled, true);
  command.onSelect();
  await frame();
  assert.equal(calls, 1);
  assert.deepEqual(commands, [stock]);
  data.enabled = true;
  watch!(live);
  await frame();
  assert.equal(button.disabled, true);
  data.dismissed = "turn";
  watch!(live);
  await frame();
  assert.equal(button.disabled, false, "dismissal permits a retry even with a cached suggestion");
  assert.equal(commands.length, 2);
  // A slash query is a draft while autocomplete is open. The native
  // command must stay registered while the button is disabled.
  content.size = 4;
  subscriptions.forEach(fn => fn(true));
  await frame();
  assert.equal(button.disabled, true);
  assert.equal(commands[1], command);
  command.onSelect();
  await frame();
  assert.equal(calls, 1);
  next = Promise.withResolvers<any>();
  // Desktop clears the range before invoking a native action.
  content.size = 0;
  subscriptions.forEach(fn => fn(true));
  commands[1].onSelect();
  await frame();
  assert.equal(calls, 2);
  assert.equal(data.dismissed, null);
  const replacement = { ...result, text: "A new suggestion" };
  next.resolve(replacement);
  await frame();
  assert.deepEqual(client.getQueryData(key), replacement);
  assert.equal(button.disabled, true);
  data.dismissed = "turn";
  watch!(live);
  await frame();
  next = Promise.withResolvers<any>();
  button.click();
  assert.equal(calls, 3);
  content.size = 4;
  next.resolve({ ...result, text: "do not replace draft" });
  await settle();
  assert.deepEqual(client.getQueryData(key), replacement);
  await frame();
  assert.equal(commands[1], command);
  content.size = 0;
  const current = () => w.document.querySelector<HTMLButtonElement>("[data-codexlb-predict]");
  async function leaveWhilePredicting(leave: () => void | Promise<void>, answer: () => object = () => result) {
    client.removeQueries({ queryKey: key });
    subscriptions.forEach(fn => fn(true));
    await frame();
    next = Promise.withResolvers<any>();
    const before = calls;
    current()!.click();
    assert.equal(calls, before + 1);
    await leave();
    await frame();
    next.resolve(answer());
    await frame();
  }
  const hide = () => footer.setAttribute("hidden", "");
  async function comeBack() {
    footer.removeAttribute("hidden");
    await frame();
  }
  await leaveWhilePredicting(hide);
  assert.equal(current(), null);
  assert.deepEqual(client.getQueryData(key), result, "a hidden chat keeps its suggestion");
  await comeBack();
  assert.equal(current()!.disabled, true);
  assert.equal(tooltip!, "A prediction is already available");
  await leaveWhilePredicting(async () => {
    hide();
    await frame();
    assert.equal(current(), null);
    await comeBack();
    assert.equal(current()!.disabled, true);
    assert.equal(tooltip!, "Predicting…");
    assert.deepEqual(commands, [stock]);
    const sent = calls;
    current()!.click();
    command.onSelect();
    await frame();
    assert.equal(calls, sent, "the running request is not sent twice");
  });
  assert.equal(tooltip!, "A prediction is already available");
  assert.deepEqual(client.getQueryData(key), result, "returning early does not lose the suggestion");
  const feedback = () => footer.querySelector("[role=status]")!.textContent;
  const reopen = async () => { hide(); await frame(); await comeBack(); };
  await leaveWhilePredicting(reopen, () => ({ ...result, text: null }));
  assert.equal(feedback(), "No suggestion");
  assert.equal(current()!.disabled, false);
  const logged: unknown[][] = [];
  w.console.error = (...args: unknown[]) => { logged.push(args); };
  await leaveWhilePredicting(reopen, () => Promise.reject(Error("offline")));
  assert.equal(feedback(), "Prediction failed");
  assert.equal(logged.length, 1);
  assert.equal(current()!.disabled, false);
  // Desktop can also reuse the same composer for the next chat.
  const other = { ...target, threadId: "other", latestTurnId: "other-turn" };
  await leaveWhilePredicting(() => {
    props.conversationId = "other";
    data.target = other;
    data.turnDetails = { turnId: "other-turn", status: "completed" };
    watch!(live);
  });
  assert.deepEqual(client.getQueryData(key), result);
  assert.equal(client.getQueryData(["cumberbatch", "account", "user", other]), undefined);
  assert.equal(current()!.disabled, false);
  assert.equal(tooltip!, "Predict next message · /predict", "another chat never looks busy");
  props.conversationId = "thread";
  data.target = target;
  data.turnDetails = { turnId: "turn", status: "completed" };
  watch!(live);
  await frame();
  await leaveWhilePredicting(() => { hide(); data.enabled = false; });
  assert.equal(client.getQueryData(key), undefined, "Show predictions was turned off");
  data.enabled = true;
  await comeBack();
  const otherAccount = ["cumberbatch", "other", "user", target];
  client.removeQueries({ queryKey: otherAccount });
  await leaveWhilePredicting(() => { hide(); data.account = "other"; });
  for (const queryKey of [key, otherAccount]) assert.equal(client.getQueryData(queryKey), undefined, "the account changed");
  data.account = "account";
  await comeBack();
  unmounted = false;
  await leaveWhilePredicting(() => configure({ ...config, models: [] }));
  assert.equal(client.getQueryData(key), undefined, "stopping the tweak discards a pending suggestion");
  assert.deepEqual(commands, [stock]);
  assert.equal(current(), null);
  assert.equal(unmounted, true);
  assert.equal(client.getQueryCache().hasListeners(), false);
  assert.equal(subscriptions.size, 0);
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
  entry.start({ process: "renderer", ipc: api.ipc,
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
  assert.equal(unregistered, 1);
  assert.equal(removed, 1);
  const restarted = { automatic: true };
  registerPredictionMode(api, host, restarted)();
  assert.equal(restarted.automatic, false);
});
