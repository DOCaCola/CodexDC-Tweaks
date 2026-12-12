import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { createContext, runInContext } from "node:vm";
import test from "node:test";
import { atom, createStore } from "jotai/vanilla";

const require = createRequire(import.meta.url);
const { configureUsageLocks } = require("../tweaks/usage-lock-override/usage-locks.js");
const { findUsageModules } = require("../tweaks/usage-lock-override/usage-modules.js");
const { isAppPage, createController } = require("../tweaks/usage-lock-override/index.js").__test;
const layerId = "2458863263";
const sidebarAlertLayers = ["3605558075", "1385051397", "2673725514"];
const key = "__testUsageLocks";
const runtimeUrl = "app://-/assets/348410.runtime.js";

function usageResult(bannerType = "usage_limit_reached", allowed = false) {
  return {
    data: {
      account_id: "account",
      rate_limit: { allowed, primary_window: { used_percent: 100, reset_at: 123 } },
      rate_limit_upsell: {
        banner_type: bannerType,
        title: "You’re out of Codex and Work usage",
        description: "Your rate limit resets on {time}. Upgrade or use a reset now.",
        ctas: [{ action: "buy_reset", price: { amount_minor_units: 100, currency: "USD" } }],
      },
    },
    isFetching: false,
    refetch() {},
  };
}

function usageScope() {
  const scope = { __scopeBrand: "AppScope", id: Symbol() };
  const exhausted = atom(true);
  const readOnly = atom(false);
  const blocked = atom((get) => get(exhausted));
  const disabled = atom((get) => get(blocked) || get(readOnly));
  const store = createStore();
  const selector = {
    scope,
    resolve(node: { cachedBindings: Map<unknown, unknown> }, _chain?: Map<unknown, unknown>) {
      return node.cachedBindings.get(selector);
    },
  };
  const rawUsage = atom(usageResult());
  const presentation = atom((get) => get(rawUsage));
  const presentationSelector = { ...selector };
  presentationSelector.resolve = (node) => node.cachedBindings.get(presentationSelector);
  const node = { token: scope, store, cachedBindings: new Map([
    [selector, blocked], [presentationSelector, presentation],
  ]) };
  const chain = new Map([[scope.id, node]]);
  return { selector, node, chain, store, exhausted, readOnly, blocked, disabled,
    rawUsage, presentation, presentationSelector };
}

function featureClient() {
  const events = new EventEmitter();
  const values = { reserve_enabled: true, enabled: true, other_setting: 17 };
  const layer = {
    name: layerId,
    get(name: string, fallback: unknown) { return values[name as keyof typeof values] ?? fallback; },
  };
  const calls: unknown[][] = [];
  const client = {
    loadingStatus: "Ready",
    getContext: () => ({ values }),
    getLayer(name: string, options?: unknown) {
      assert.equal(this, client);
      calls.push([name, options]);
      return layer;
    },
    $emt(event: { name: string; values?: unknown }) { events.emit(event.name, event); },
    on: events.on.bind(events),
  };
  return { client, values, layer, calls };
}

// Mirrors the page's Rspack runtime: factories in m, executed modules in c.
function moduleRuntime(usage: ReturnType<typeof usageScope>) {
  const runtime = Object.assign(() => {}, { m: {} as Record<string, unknown>, c: {} as Record<string, unknown> });
  function load(id: string, source: string, exports: Record<string, unknown>) {
    runtime.m[id] = { toString: () => source };
    runtime.c[id] = { id, exports };
  }
  return {
    runtime,
    load,
    loadUsage() {
      load("a6kU", gateSource, { U: usage.selector });
      load("gPv1", presentationSource, { Ix: usage.presentationSelector });
      load("XPat", sidebarSource, {});
    },
  };
}

function page(client?: ReturnType<typeof featureClient>["client"], url = "app://-/index.html", loaded = true) {
  const usage = usageScope();
  const modules = moduleRuntime(usage);
  if (loaded) modules.loadUsage();
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const errors: unknown[][] = [];
  const scripts = [{ src: "app://-/assets/782259.vendor.js" }, { src: runtimeUrl }];
  // Current Codex places the React context registry above the concrete store
  // chain. Both maps use the same scope ID.
  const contextRegistry = new Map([[usage.selector.scope.id, { displayName: "AppScope" }]]);
  const context = createContext({
    Map,
    Set,
    location: { href: url },
    document: {
      querySelectorAll: (selector: string) => (assert.equal(selector, "script[type=module][src]"), scripts),
      body: { querySelectorAll: () => [
        { __reactFiber$registry: { memoizedProps: { value: contextRegistry } } },
        { __reactFiber$test: { memoizedProps: { value: usage.chain } } },
      ] },
    },
    __loadModule: async (src: string) => (src === runtimeUrl ? { __webpack_require__: modules.runtime } : {}),
    __STATSIG__: { instances: client ? { local: client } : {}, firstInstance: client },
    console: { info() {}, error: (...args: unknown[]) => errors.push(args) },
    queueMicrotask,
    setInterval(fn: () => void) { timers.set(++nextTimer, fn); return nextTimer; },
    clearInterval(id: number) { timers.delete(id); },
  });
  function configureArgs(args: unknown) {
    return runInContext(`(${configureUsageLocks})(${JSON.stringify(args)}, ${findUsageModules}, __loadModule)`, context);
  }
  function configure(enabled = true, owner = "first") {
    return configureArgs({ key, owner, enabled });
  }
  return { context, configure, configureArgs, usage, modules, scripts, timers, errors,
    tick: () => [...timers.values()].forEach((fn) => fn()) };
}

const gateSource = "a6kU(e,t,n){var a=n(\"y5DF\");let c=(0,a.un)(r.u,({get:e})=>{let t=e(i.PO),n=e(d.Ix).data;"
  + "if(\"chatgpt\"!==t.authMethod||t.accountId!==t.authenticatedAccountId||n.rate_limit?.allowed!==!1)return!1;"
  + "return w.every(({windowMinutes:e,resetsAt:t})=>r.some(n=>n.windowMinutes===e&&n.resetsAt===t))});n.d(t,{},{U:c})}";
const presentationSource = "gPv1(e,t,n){let v=(0,s.RD)(d.u,I(\"automatic\"),_.m9),E=(0,s.RD)(d.u,I(\"usage-settings\"));"
  + "function I(e){let t=\"usage-settings\"===e;return({get:e,scope:n,queryClient:i})=>{"
  + "let v=h?.get(\"base_interval_ms\",3e4),E=h?.get(\"usage_scaling_multiplier\",1);"
  + "return{refetchInterval:e=>e.state.data?.rate_limit?.allowed===!1?5e3:v,refetchIntervalInBackground:!0}}}"
  // Codex 26.1103 also exports an inline invalidation function from this module.
  + "n.d(t,{Os:()=>T},{$$:function(e,{includePresentations:t=!1}={}){\"push\"!==e.get(_.n0).transport"
  + "&&(t?e.queryClient.invalidateQueries({queryKey:[\"rate-limit-status\"]}):e.query.invalidate(v))},Ix:v,qR:E})}";
const sidebarSource = "XPat(e,t,n){let u={personal:\"3605558075\",workspace_owner:\"1385051397\",workspace_member:\"2673725514\"},"
  + "d={enabled:!1,showWithCredits:!1,exposureThresholdPercent:20,remainingThresholdPercent:20};n.d(t,{Pr:()=>u})}";

test("finds the shared usage gate, automatic usage query and sidebar alert layers in Rspack modules", () => {
  assert.deepEqual(findUsageModules([
    ["gate", gateSource], ["usage", presentationSource], ["alerts", sidebarSource], ["other", "x(e,t,n){n.d(t,{a:()=>b})}"],
  ]), {
    gates: [{ id: "gate", name: "U" }],
    presentations: [{ id: "usage", name: "Ix" }],
    sidebarAlertLayers: [{ id: "alerts", layers: sidebarAlertLayers }],
  });
  assert.deepEqual(findUsageModules([["usage", presentationSource.replaceAll("\"", "\x60")]]).presentations,
    [{ id: "usage", name: "Ix" }]);
});

test("ignores the settings usage query, unrelated gates and incomplete usage queries", () => {
  const empty = { gates: [], presentations: [], sidebarAlertLayers: [] };
  assert.deepEqual(findUsageModules([
    ["settings", presentationSource.replace("I(\"automatic\")", "I(\"usage-settings\")")],
    ["interval", presentationSource.replace("base_interval_ms", "unrelated_interval")],
    ["gate", gateSource.replace(".resetsAt===", ".endsAt===")],
    ["auth", gateSource.replace("\"chatgpt\"!==t.authMethod", "t.signedIn")],
  ]), empty);
});

test("fails explicitly when a matching selector is not exported", () => {
  assert.throws(() => findUsageModules([["gate", gateSource.replace("{U:c}", "{U:other}")]]), /usage-block selector export missing/);
  assert.throws(() => findUsageModules([["usage", presentationSource.replace("Ix:v,", "")]]), /presentation query export missing/);
});

test("suppresses exhausted usage upsells for mounted readers and restores the latest server result", async () => {
  const p = page(featureClient().client);
  const { store, presentation, presentationSelector, rawUsage } = p.usage;
  const originalRead = presentation.read, originalResolve = presentationSelector.resolve;
  const observed: unknown[] = [];
  const unsubscribe = store.sub(presentation, () => observed.push(store.get(presentation)));
  const raw = store.get(rawUsage);
  await p.configure();
  const filtered = store.get(presentation);
  assert.equal(filtered.data.rate_limit_upsell, undefined);
  assert.equal(filtered.data.rate_limit, raw.data.rate_limit);
  assert.equal(filtered.refetch, raw.refetch);
  assert.equal(filtered.isFetching, false);
  assert.equal(store.get(presentation), filtered);
  assert.equal(store.get(rawUsage), raw);
  assert.equal(observed.length, 1);
  assert.equal("init" in presentation, false);
  assert.equal("write" in presentation, false);

  const refresh = { ...usageResult(), isFetching: true };
  store.set(rawUsage, refresh);
  assert.equal(store.get(presentation).data.rate_limit_upsell, undefined);
  assert.equal(store.get(presentation).isFetching, true);
  await p.configure(false);
  assert.equal(store.get(presentation), refresh);
  assert.equal(presentation.read, originalRead);
  assert.equal(presentationSelector.resolve, originalResolve);
  unsubscribe();
});

test("preserves model-specific notices, fallback metadata, and upsells before exhaustion", async () => {
  const p = page(featureClient().client);
  await p.configure();
  const selectedModel = usageResult("selected_model_limit_reached");
  const fallback = usageResult("selected_model_limit_reached");
  Object.assign(selectedModel.data.rate_limit_upsell, { model_slug: "limited-model" });
  Object.assign(fallback.data.rate_limit_upsell, {
    blocked_model_slug: "limited-model", fallback_model_slugs: ["available-model"],
  });
  for (const result of [usageResult("image_generation_limit_reached"), usageResult("usage_low", true),
    selectedModel, fallback,
    { ...usageResult(), data: undefined }]) {
    p.usage.store.set(p.usage.rawUsage, result as ReturnType<typeof usageResult>);
    assert.equal(p.usage.store.get(p.usage.presentation), result);
  }
});

test("hides sidebar rate-limit and credit cards before exhaustion and restores the latest warnings", async () => {
  const p = page(featureClient().client);
  const { store, rawUsage, presentation } = p.usage;
  const observed: unknown[] = [];
  const unsubscribe = store.sub(presentation, () => observed.push(store.get(presentation)));
  function warningResult(bannerType: string) {
    const result = usageResult("usage_low", true);
    const credits = { balance: "25", has_credits: true };
    const warning = { banner_type: bannerType, title: "Usage remaining", description: "Resets at 5:45 PM",
      ctas: [{ action: "buy_credits" }, { action: "upgrade_plan" }] };
    return { ...result, data: { ...result.data, credits, model_picker_upsell: { blocked_model_slug: "limited-model" },
      rate_limit_warning: warning, sidebar_usage_warnings: { default: warning, by_model: { "limited-model": warning } } } };
  }
  const original = warningResult("rate_limit");
  store.set(rawUsage, original);
  await p.configure();
  for (const latest of [original, warningResult("credits")]) {
    store.set(rawUsage, latest);
    const visible = store.get(presentation);
    assert.equal(visible.data.rate_limit_warning, undefined);
    assert.equal(visible.data.sidebar_usage_warnings.default, null);
    assert.equal(visible.data.sidebar_usage_warnings.by_model, undefined);
    assert.equal(visible.data.rate_limit, latest.data.rate_limit);
    assert.equal(visible.data.credits, latest.data.credits);
    assert.equal(visible.data.rate_limit_upsell, latest.data.rate_limit_upsell);
    assert.equal(visible.data.model_picker_upsell, latest.data.model_picker_upsell);
    assert.equal(store.get(rawUsage), latest);
    assert.equal(store.get(presentation), visible);
  }
  assert.equal(observed.length >= 2, true);
  await p.configure(false);
  assert.equal(store.get(presentation), store.get(rawUsage));
  unsubscribe();
});

test("shows exhausted ambient usage with a neutral source and keeps its menu details", async () => {
  const p = page(featureClient().client);
  const { store, rawUsage, presentation } = p.usage;
  const menu = {
    rows: [{ label: "5-hour limit", value: { text: "0% left", tone: "warning" }, hover: { text: "Resets in 3h 59m" } }],
    actions: [{ action: "add_credits", label: "Add credits" }],
  };
  function ambientResult(kind: string, allowed: boolean) {
    const result = usageResult("usage_limit_reached", allowed);
    return { ...result, data: { ...result.data, ambient_usage: {
      default: { profile_subtext: "Out of usage", source: { kind, heading: "Out of usage" }, menu },
    } } };
  }
  await p.configure();
  const exhausted = ambientResult("unavailable", false);
  store.set(rawUsage, exhausted);
  const visible = store.get(presentation).data.ambient_usage.default;
  assert.equal(visible.source, undefined);
  assert.equal(visible.profile_subtext, undefined);
  assert.equal(visible.menu, menu);
  assert.equal(store.get(rawUsage), exhausted);

  const included = ambientResult("included", true);
  store.set(rawUsage, included);
  assert.equal(store.get(presentation), included);

  store.set(rawUsage, exhausted);
  await p.configure(false);
  assert.equal(store.get(presentation).data.ambient_usage, exhausted.data.ambient_usage);
});

test("suppresses upsells in newly resolved app scopes and restores them on stop", async () => {
  const p = page(featureClient().client);
  await p.configure();
  const next = usageScope();
  next.node.cachedBindings.set(p.usage.presentationSelector, next.presentation);
  const chain = new Map([[p.usage.presentationSelector.scope.id, next.node]]);
  p.usage.presentationSelector.resolve(next.node, chain);
  assert.equal(next.store.get(next.presentation).data.rate_limit_upsell, undefined);
  await p.configure(false);
  assert.equal(next.store.get(next.presentation), next.store.get(next.rawUsage));
});

function signalGraph() {
  const store = createStore();
  const brand = Symbol.for("octane.signal-handle");
  let read = store.get;
  return {
    batch: (apply: () => void) => apply(),
    signal$<T>(_key: null, initial: T) {
      const source = atom(initial);
      return { get: () => read(source), set: (value: T) => store.set(source, value) };
    },
    derived$<T>(_key: null, getter: () => T) {
      const revision = atom(0);
      const data = atom(get => {
        get(revision);
        const previous = read;
        read = get;
        try { return signal.getter(); }
        finally { read = previous; }
      });
      const signal = {
        [brand]: true, kind: "derived", flags: 16, getter,
        get: () => read(data),
        latest() {
          if (signal.flags & 16) {
            signal.flags &= ~16;
            store.set(revision, store.get(revision) + 1);
          }
          return store.get(data);
        },
        subscribe: (listener: () => void) => store.sub(data, listener),
      };
      return signal;
    },
  };
}

test("updates mounted signal readers and keeps the query snapshot contract", async () => {
  const p = page(featureClient().client);
  const graph = signalGraph();
  const exhausted = graph.signal$(null, true);
  const inputLock = graph.derived$(null, () => exhausted.get());
  const raw = graph.signal$(null, usageResult());
  const usageSignal = graph.derived$(null, () => raw.get());
  const inputGetter = inputLock.getter;
  const usageGetter = usageSignal.getter;
  Object.assign(p.usage.node, { graph });
  p.usage.node.cachedBindings.set(p.usage.selector, inputLock as never);
  p.usage.node.cachedBindings.set(p.usage.presentationSelector, usageSignal as never);
  const views = new WeakSet();
  p.modules.load("query-snapshots", "createSnapshotView recordDerivedQueryResult", {
    n: {
      recordDerivedQueryResult() {},
      createSnapshotView(original: object, changes: object) {
        const result = { ...original, ...changes };
        views.add(result);
        return result;
      },
    },
  });
  const inputStates: boolean[] = [];
  const inputListener = inputLock.subscribe(() => inputStates.push(inputLock.get()));
  const presentations: unknown[] = [];
  const usageListener = usageSignal.subscribe(() => presentations.push(usageSignal.get()));
  assert.equal(inputLock.latest(), true);
  assert.equal(usageSignal.latest(), raw.get());
  assert.equal((await p.configure()).status, "active");
  assert.deepEqual(inputStates, [false]);
  assert.equal(usageSignal.get().data.rate_limit_upsell, undefined);
  assert.equal(views.has(presentations.at(-1) as object), true);
  assert.equal(usageSignal.get().refetch, raw.get().refetch);
  assert.equal(exhausted.get(), true);
  raw.set({ ...usageResult(), isFetching: true });
  assert.equal(usageSignal.get().isFetching, true);
  assert.equal(usageSignal.get().data.rate_limit_upsell, undefined);
  await p.configure(false);
  assert.deepEqual(inputStates, [false, true]);
  assert.equal(inputLock.getter, inputGetter);
  assert.equal(usageSignal.getter, usageGetter);
  assert.equal(usageSignal.get(), raw.get());
  inputListener();
  usageListener();
});

test("an unsupported lazy binding leaves the app's resolver usable and restores the tweak", async () => {
  const client = featureClient();
  const p = page(client.client);
  await p.configure();
  const next = usageScope();
  const selector = p.usage.selector;
  const binding = { [Symbol.for("octane.signal-handle")]: true, kind: "unknown" };
  next.node.cachedBindings.set(selector, binding as never);
  assert.equal(selector.resolve(next.node, new Map([[selector.scope.id, next.node]])), binding);
  await Promise.resolve();
  assert.equal((await p.configure()).status, "failed");
  assert.match((await p.configure()).error, /Unsupported Codex usage signal/);
  assert.equal(p.usage.store.get(p.usage.blocked), true);
  assert.equal(client.client.getLayer(layerId).get("reserve_enabled", false), true);
});

test("shared quota lock notifies mounted composers without disabling unrelated restrictions", async () => {
  const p = page(featureClient().client);
  const { store, blocked, disabled, exhausted, readOnly } = p.usage;
  const originalRead = blocked.read;
  const originalResolve = p.usage.selector.resolve;
  const observed: boolean[] = [];
  const unsubscribe = store.sub(disabled, () => observed.push(store.get(disabled)));
  assert.equal(store.get(disabled), true);
  await p.configure();
  assert.equal(store.get(blocked), false);
  assert.equal(store.get(disabled), false);
  assert.equal(store.get(exhausted), true);
  assert.deepEqual(observed, [false]);
  assert.equal("init" in blocked, false);
  assert.equal("write" in blocked, false);
  store.set(readOnly, true);
  assert.equal(store.get(disabled), true);
  store.set(readOnly, false);
  store.set(exhausted, false);
  store.set(exhausted, true);
  assert.equal(store.get(disabled), false);
  await p.configure(false);
  assert.equal(store.get(disabled), true);
  assert.equal(blocked.read, originalRead);
  assert.equal(p.usage.selector.resolve, originalResolve);
  store.set(exhausted, false);
  assert.equal(store.get(disabled), false);
  unsubscribe();
});

test("restores current usage after reset and patches newly created scopes", async () => {
  const p = page(featureClient().client);
  await p.configure();
  const next = usageScope();
  next.node.cachedBindings.set(p.usage.selector, next.blocked);
  const nextChain = new Map([[p.usage.selector.scope.id, next.node]]);
  p.usage.selector.resolve(next.node, nextChain);
  assert.equal(next.store.get(next.blocked), false);
  p.usage.store.set(p.usage.exhausted, false);
  await p.configure(false);
  assert.equal(p.usage.store.get(p.usage.blocked), false);
  assert.equal(next.store.get(next.blocked), true);
});

test("waits for an AppScope to mount and restores a captured resolver on stop", async () => {
  const p = page(featureClient().client);
  const elements = p.context.document.body.querySelectorAll;
  p.context.document.body.querySelectorAll = () => [];
  assert.equal((await p.configure()).status, "waiting");
  p.context.document.body.querySelectorAll = elements;
  p.tick();
  assert.equal((await p.configure()).status, "active");
  const captured = p.usage.selector.resolve;
  p.usage.selector.resolve = (...args: Parameters<typeof captured>) => captured(...args);
  await p.configure(false);
  const next = usageScope();
  next.node.cachedBindings.set(p.usage.selector, next.blocked);
  p.usage.selector.resolve(next.node, new Map([[p.usage.selector.scope.id, next.node]]));
  assert.equal(next.store.get(next.blocked), true);
});

test("enabling updates subscribed selectors immediately and restores current server values on disable", async () => {
  const { client, values, layer, calls } = featureClient();
  const original = client.getLayer;
  const options = { disableExposureLog: true };
  const readReserve = () => client.getLayer(layerId, options).get("reserve_enabled", false);
  let reserveActive = readReserve();
  client.on("values_updated", (event) => {
    assert.equal(event.values, values);
    reserveActive = readReserve();
  });
  const p = page(client);
  assert.equal(reserveActive, true);
  assert.equal((await p.configure()).status, "active");
  assert.equal(reserveActive, false);
  assert.equal(values.reserve_enabled, true);
  const cachedAlerts = sidebarAlertLayers.map(name => client.getLayer(name));
  for (const alertLayer of cachedAlerts) {
    assert.equal(alertLayer.get("enabled", true), false);
    assert.equal(alertLayer.get("reserve_enabled", true), false);
    assert.equal(alertLayer.get("other_setting", 0), 17);
  }
  assert.equal(values.enabled, true);
  assert.equal(client.getLayer(layerId).get("enabled", false), true);
  const unrelated = client.getLayer("unrelated");
  assert.equal(unrelated.get("enabled", false), true);
  assert.equal(unrelated.get("reserve_enabled", true), false);
  assert.equal(client.getLayer(layerId).get("other_setting", 0), 17);
  assert.equal(calls.some((call) => call[1] === options), true);
  const cached = client.getLayer(layerId);
  assert.equal(client.getLayer(layerId), cached);
  // Server refreshes still flow through, while forced reserve stays off.
  values.other_setting = 42;
  client.$emt({ name: "values_updated", values });
  assert.equal(cached.get("other_setting", 0), 42);
  assert.equal(reserveActive, false);
  await p.configure(false);
  assert.equal(client.getLayer, original);
  assert.equal(reserveActive, true);
  assert.equal(cached.get("reserve_enabled", false), true);
  for (const alertLayer of cachedAlerts) assert.equal(alertLayer.get("enabled", false), true);
  assert.equal(p.timers.size, 0);
});

test("handles delayed clients, account replacements, and repeated injection", async () => {
  const p = page();
  assert.equal((await p.configure()).status, "waiting");
  const first = featureClient(), second = featureClient();
  const original = first.client.getLayer;
  p.context.__STATSIG__ = { instances: { local: first.client }, firstInstance: first.client };
  p.tick();
  assert.equal(first.client.getLayer(layerId).get("reserve_enabled", true), false);
  await p.configure();
  assert.equal(p.timers.size, 1);
  p.context.__STATSIG__ = { instances: { local: second.client }, firstInstance: second.client };
  p.tick();
  assert.equal(first.client.getLayer, original);
  assert.equal(second.client.getLayer(layerId).get("reserve_enabled", true), false);
  await p.configure(false);
  assert.equal(second.client.getLayer(layerId).get("reserve_enabled", false), true);
});

test("an old stop cannot disable a replacement instance or another wrapper", async () => {
  const { client } = featureClient();
  const p = page(client);
  await p.configure(true, "first");
  await p.configure(true, "second");
  await p.configure(false, "first");
  assert.equal(client.getLayer(layerId).get("reserve_enabled", true), false);
  const wrapped = client.getLayer;
  const laterWrapper = function (...args: Parameters<typeof wrapped>) {
    return wrapped.apply(client, args);
  };
  client.getLayer = laterWrapper;
  await p.configure(false, "second");
  assert.equal(client.getLayer, laterWrapper);
  assert.equal(client.getLayer(layerId).get("reserve_enabled", false), true);
});

test("hooks usage modules when Codex loads them lazily", async () => {
  const { client } = featureClient();
  const p = page(client, "app://-/index.html", false);
  const waiting = await p.configure();
  assert.deepEqual([waiting.status, waiting.usageAtoms, waiting.sidebarAlertLayers], ["waiting", 0, 0]);
  assert.equal(client.getLayer(layerId).get("reserve_enabled", true), false);
  assert.equal(client.getLayer(sidebarAlertLayers[0]).get("enabled", false), true);
  assert.equal(p.usage.store.get(p.usage.blocked), true);
  p.modules.loadUsage();
  p.tick();
  assert.equal((await p.configure()).status, "active");
  assert.equal(p.usage.store.get(p.usage.blocked), false);
  for (const name of sidebarAlertLayers) assert.equal(client.getLayer(name).get("enabled", true), false);
  await p.configure(false);
  assert.equal(p.usage.store.get(p.usage.blocked), true);
  assert.equal(client.getLayer(sidebarAlertLayers[0]).get("enabled", false), true);
});

test("stops and restores the app when a second usage gate appears", async () => {
  const p = page(featureClient().client);
  await p.configure();
  p.modules.load("other", gateSource, { U: usageScope().selector });
  p.tick();
  const status = await p.configure();
  assert.equal(status.status, "failed");
  assert.match(status.error, /expected one shared usage-block selector/);
  assert.equal(p.usage.store.get(p.usage.blocked), true);
});

test("requires exactly one Rspack runtime entry in the page", async () => {
  const p = page(featureClient().client);
  p.scripts.pop();
  await assert.rejects(() => p.configure(), /Unsupported Codex module runtime/);
  p.scripts.push({ src: runtimeUrl }, { src: runtimeUrl });
  await assert.rejects(() => p.configure(), /Unsupported Codex module runtime/);
  assert.equal(p.context[key], undefined);
});

test("never runs on embedded websites and fails explicitly for unsupported clients", async () => {
  for (const url of ["https://chatgpt.com", "app://-/other.html", "app://evil/index.html", "about:blank"]) {
    assert.equal(isAppPage(url), false);
    const { client } = featureClient(), original = client.getLayer;
    assert.equal((await page(client, url).configure()).status, "skipped");
    assert.equal(client.getLayer, original);
  }
  const p = page();
  p.context.__STATSIG__ = { instances: { unsupported: {} } };
  await assert.rejects(() => p.configure(), /Unsupported/);
  assert.equal(p.timers.size, 0);
  assert.equal(p.context[key], undefined);
  assert.equal(p.usage.store.get(p.usage.blocked), true);
});

test("a client incompatibility after startup restores hooks and reports failure", async () => {
  const { client } = featureClient(), original = client.getLayer;
  const p = page(client);
  await p.configure();
  p.context.__STATSIG__.instances.unsupported = {};
  p.tick();
  assert.equal(client.getLayer, original);
  assert.equal(p.timers.size, 0);
  assert.equal((await p.configure()).status, "failed");
  assert.match((await p.configure()).error, /Unsupported/);
  assert.equal(p.errors.length, 1);
  await p.configure(false);
  assert.equal(p.context[key], undefined);
});

class Contents extends EventEmitter {
  id = 1;
  destroyed = false;
  constructor(readonly page: ReturnType<typeof page>) { super(); }
  getURL() { return this.page.context.location.href; }
  isDestroyed() { return this.destroyed; }
  noticeActive = false;
  async executeJavaScript(source: string) {
    if (source.startsWith("(function configureUsageResetNotice")) {
      const args = JSON.parse(/\)\((\{[^{}]*\})\)$/.exec(source)![1]);
      this.noticeActive = args.enabled;
      return this.noticeActive ? "active" : "stopped";
    }
    assert.match(source, /, function findUsageModules\(modules\)/);
    return this.page.configureArgs(JSON.parse(/\)\((\{[^{}]*\}), function findUsageModules/.exec(source)![1]));
  }
}

test("host lifecycle covers existing/new app windows, navigation and stop/start races", async () => {
  const first = new Contents(page(featureClient().client));
  const browser = new Contents(page(featureClient().client, "https://example.com"));
  const app = new EventEmitter();
  const host = { app, webContents: { getAllWebContents: () => [first, browser] } };
  const queues = new WeakMap();
  const errors: unknown[] = [];
  const log = { info() {}, error: (...args: unknown[]) => errors.push(args) };
  const old = createController(host, log, queues);
  await queues.get(first);
  assert.equal(first.page.timers.size, 1);
  assert.equal(first.noticeActive, true);
  assert.equal(browser.page.timers.size, 0);
  assert.equal(browser.noticeActive, false);
  const added = new Contents(page(featureClient().client, "app://-/detached-window.html?initialRoute=x"));
  app.emit("web-contents-created", {}, added);
  added.emit("dom-ready");
  await queues.get(added);
  assert.equal(added.page.timers.size, 1);
  const stopping = old.stop();
  const next = createController(host, log, queues);
  await stopping;
  await queues.get(first);
  assert.equal(first.page.timers.size, 1);
  assert.equal(added.page.timers.size, 0);
  assert.equal(first.listenerCount("dom-ready"), 1);
  await next.stop();
  assert.equal(first.page.timers.size, 0);
  assert.equal(first.noticeActive, false);
  assert.equal(added.noticeActive, false);
  assert.equal(app.listenerCount("web-contents-created"), 0);
  assert.equal(first.listenerCount("dom-ready"), 0);
  assert.deepEqual(errors, []);
});
