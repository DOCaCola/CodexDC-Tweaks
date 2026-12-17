import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { createTurnClock } = require("../tweaks/turn-activity-indicator/clock.js");
const { install } = require("../tweaks/turn-activity-indicator/page.js");
const { loadDesktop } = require("../tweaks/turn-activity-indicator/native.js");

const notification = (method: string, params: object) => ({ method, params });

test("discovers the mounted renderer by its exports and follows the current thread and host", async () => {
  const dom = new JSDOM('<script type="module" src="/entry.js"></script>', { runScripts: "outside-only" });
  const runtime = Object.assign(() => assert.fail("must not execute an unloaded module"), {
    c: {} as Record<string, object>, m: {} as Record<string, string>,
  });
  function register(id: string, source: string, exports: object) {
    runtime.c[id] = { exports };
    runtime.m[id] = source;
  }
  const scope = { id: Symbol(), __scopeBrand: "RouteScope" };
  const host = { scope }, conversation = { resolve() {} }, keys = { resolve() {} }, details = { resolve() {} };
  const key = { entityKey: "last" };
  const turn = { status: "inProgress" };
  const values = new Map<object, unknown>([[host, "local"], [conversation, "chat"], [keys, [key]], [details, turn]]);
  const react = { createElement() {}, useState() {}, version: "test" };
  register("react", "", react);
  register("alias", "", react);
  register("dom", "", { createRoot() {} });
  register("tooltip", "releaseOnHide:", { m: Object.assign(() => {}, { Trigger: {}, Content: {}, TriggerDecorator: {} }) });
  register("host", "", { threadHostId$: host });
  register("scope", "resolveSubscriberSignal:", { s: Object.assign(() => ({
    watch(fn: Function) { fn({ value: { routeKind: "client-local-thread" }, get: (s: object) => values.get(s) }); },
  }), { toString: () => "getOwnValue:" }) });
  register("thread", "d(t,{getThreadScopeRouteId:()=>z,b:()=>X});X=a.u(P,({get:e,scope:t})=>{if(null!=t.value.orbitId)return t.value.routeConversationId", { b: conversation });
  register("turns", "d(t,{u:()=>K,p:()=>D});a.resolve(H,t).set(x.map(j=>({...t,entityKey:j})));K=f((a,b)=>a(H,b));n(D,{hostId:k.hostId,threadId:k.threadId,entityKey:k.entityKey})?.finalAnswerSample;r.materializedTurns.get(k)",
    { u: keys, p: details, read: (s: any) => s.materializedTurns.get(key) });
  let subscription: any, disposed = false;
  register("rpc", "t.distinguishPending", { watch: Object.assign((_: unknown, target: object, listen: Function, notify: Function) => {
    listen({ rpc: { subscribe(params: unknown) { subscription = params; } } }, target, notify);
    return () => { disposed = true; };
  }, { toString: () => "rpc.onRpcBroken(" }) });
  try {
    const load = dom.window.eval(`(${loadDesktop})`);
    const desktop = await load(async () => ({ __webpack_require__: runtime }));
    let state: any;
    desktop.watchRoute({ chain: {}, route: {} }, (next: object) => { state = next; });
    assert.equal(state.turn, turn);
    let received = 0;
    const stop = desktop.subscribe(state, ["item/started"], () => received++, assert.fail);
    assert.equal(subscription.key.threadId, "chat");
    assert.equal(subscription.key.hostId, "local");
    subscription.listener(notification("item/started", { threadId: "other" }));
    subscription.listener(notification("item/started", { threadId: "chat" }));
    assert.equal(received, 1);
    stop();
    assert.ok(disposed);
    register("duplicate", runtime.m.turns, {});
    await assert.rejects(load(async () => ({ __webpack_require__: runtime })), /Expected one Codex/);
  } finally { dom.window.close(); }
});

test("recovers elapsed times from loaded turns and distinguishes steering from agent activity", () => {
  let now = 4000;
  const clock = createTurnClock(() => now);
  const turns = {
    previous: { items: [{ id: "answer", type: "agentMessage", completedAtMs: 1800 }] },
    current: { turnStartedAtMs: 2000, items: [{ id: "prompt", type: "userMessage" }] },
  };
  clock.seed(["previous", "current"], (id: keyof typeof turns) => turns[id]);
  assert.deepEqual(clock.read(), { requestAt: 2000, activityAt: 1800, finishedTurnId: null });

  clock.receive(notification("item/completed", { item: { type: "userMessage" }, completedAtMs: 2600 }));
  clock.receive(notification("thread/tokenUsage/updated", {}));
  clock.receive(notification("item/agentMessage/delta", { delta: "" }));
  assert.deepEqual(clock.read(), { requestAt: 2000, activityAt: 1800, finishedTurnId: null });

  clock.receive(notification("item/started", { item: { type: "commandExecution" }, startedAtMs: 3200 }));
  clock.receive(notification("item/agentMessage/delta", { delta: "working" }));
  now = 4500;
  clock.receive(notification("item/started", { item: { type: "userMessage" }, startedAtMs: 4100 }));
  clock.receive(notification("item/completed", { item: { type: "reasoning" }, completedAtMs: 3700 }));
  clock.receive(notification("turn/completed", { turn: { id: "turn" } }));
  assert.deepEqual(clock.read(), { requestAt: 4100, activityAt: 4000, finishedTurnId: "turn" });
});

test("keeps the ellipsis at the end of the left control row only while permissions are visible", async () => {
  const page = new JSDOM(`
    <style>.hidden { display: none; }</style>
    <div data-app-shell-active-page="true">
      <div style="display:flex">
        <div data-composer-leading-controls style="display:contents">
          <button>Attach</button>
          <div class="grow-2"><div class="flex w-max">
            <button data-composer-navigation-target="permissions">Ask for approval</button>
          </div></div>
        </div>
        <div data-composer-trailing-controls><button>Model</button><button>Stop</button></div>
      </div>
    </div>`, {
    url: "app://-/index.html", runScripts: "outside-only",
  });
  const window = page.window;
  const { document } = window;
  window.HTMLElement.prototype.checkVisibility = function () {
    for (let element: Element | null = this; element; element = element.parentElement) {
      const style = window.getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return false;
    }
    return true;
  };
  document.documentElement.lang = "en-US";
  let now = 12000;
  window.Date.now = () => now;
  const footer = document.querySelector("[data-composer-leading-controls]")!;
  const selector = "[data-codexdc-turn-activity]";
  const last = window.Date.now();
  let turn = { status: "completed", turnId: "first" };
  const client = {};
  let change: (next: object | null) => void = () => {};
  let listener: (event: object) => void = () => {};
  let disconnects = 0;
  let tooltipLines: (() => string[]) | null = null;
  function model(threadId = "chat") {
    return { client, hostId: "local", threadId, scope: {}, turn, keys: [{ entityKey: turn.turnId }] };
  }
  Object.assign(window, { load: async () => ({
    findRoute: () => ({ route: footer }),
    watchRoute(_: unknown, changed: typeof change) {
      change = changed;
      change(model());
      return () => { change = () => {}; };
    },
    readTurn() { return { items: [{ type: "userMessage", startedAtMs: last - 1100 }] }; },
    subscribe(_state: unknown, _methods: string[], receive: typeof listener) {
      listener = receive;
      return () => { disconnects++; listener = () => {}; };
    },
    mountIndicator(slot: Element, options: { marker: string; label: string; lines: () => string[] }) {
      tooltipLines = options.lines;
      const trigger = document.createElement("span");
      trigger.setAttribute(options.marker, "");
      trigger.setAttribute("aria-label", options.label);
      slot.append(trigger);
      return () => { tooltipLines = null; trigger.remove(); };
    },
  }) });
  const configure = (enabled: boolean) => window.eval(`(${install})({key:"turns",owner:"test",enabled:${enabled}},load,${createTurnClock})`);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  try {
    await configure(true);
    assert.equal(footer.querySelector(selector), null);
    turn = { status: "inProgress", turnId: "second" };
    change(model());
    await flush();
    const row = footer.querySelector(".flex.w-max")!;
    const permissions = row.querySelector('[data-composer-navigation-target="permissions"]')!;
    const trigger = row.lastElementChild?.querySelector(selector);
    assert.equal(trigger?.getAttribute("aria-label"), "Active turn");
    assert.equal(trigger?.parentElement?.previousElementSibling, permissions);
    const otherControl = document.createElement("button");
    otherControl.textContent = "Additional controls";
    row.append(otherControl);
    await flush();
    assert.equal(trigger?.parentElement?.previousElementSibling, otherControl);
    assert.equal(row.lastElementChild?.querySelector(selector), trigger);

    assert.deepEqual(Array.from(tooltipLines?.() ?? []), ["Last request: 1 sec", "Last agent activity: Unknown"]);
    row.classList.add("hidden");
    await flush();
    assert.equal(footer.querySelector(selector), null);
    assert.equal(tooltipLines, null);
    listener(notification("item/agentMessage/delta", { delta: "working" }));
    now += 1000;
    row.classList.remove("hidden");
    await flush();
    assert.ok(row.lastElementChild?.querySelector(selector));
    assert.deepEqual(Array.from(tooltipLines?.() ?? []), ["Last request: 2 sec", "Last agent activity: 1 sec"]);

    listener(notification("turn/completed", { turn: { id: "second" } }));
    await flush();
    assert.equal(footer.querySelector(selector), null);
    assert.equal(tooltipLines, null);

    change(model("another chat"));
    await flush();
    assert.ok(row.lastElementChild?.querySelector(selector));
    assert.equal(disconnects, 1);
    const expanded = footer.querySelector(".grow-2")!;
    const answer = document.createElement("button");
    answer.textContent = "Answer question";
    expanded.replaceWith(answer);
    await flush();
    assert.equal(footer.querySelector(selector), null);
    answer.replaceWith(expanded);
    await flush();
    assert.ok(row.lastElementChild?.querySelector(selector));
    assert.equal(disconnects, 1);
    await configure(false);
    assert.equal(footer.querySelector(selector), null);
    assert.equal(disconnects, 2);
  } finally {
    window.close();
  }
});
