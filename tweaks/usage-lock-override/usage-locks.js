"use strict";

// Serialized into the app's main JavaScript world by the Owl compatibility API.
// Keep this function self-contained; findUsageModules is serialized beside it.
async function configureUsageLocks({ key, owner, enabled }, findUsageModules, loadModule = (url) => import(url)) {
  if (!/^app:\/\/-\/index\.html(?:[?#]|$)/.test(location.href)) {
    return { status: "skipped" };
  }
  const existing = globalThis[key];
  if (!enabled) {
    if (existing?.owner === owner) {
      existing.stop();
      delete globalThis[key];
    }
    return { status: "stopped" };
  }
  if (existing?.owner === owner) return existing.status();
  existing?.stop();

  // Each app page loads one Rspack runtime entry. Importing the page's own,
  // already evaluated module scripts returns those instances without side effects.
  const runtimes = [];
  for (const script of document.querySelectorAll("script[type=module][src]")) {
    const module = await loadModule(script.src);
    if (typeof module.__webpack_require__ === "function") runtimes.push(module.__webpack_require__);
  }
  const runtime = runtimes[0];
  if (runtimes.length !== 1 || typeof runtime.m !== "object" || typeof runtime.c !== "object") {
    throw new Error("Unsupported Codex module runtime");
  }

  const selectors = [];
  const selectorModules = { gates: new Set(), presentations: new Set() };
  const scannedModules = new Set();
  const usageAtoms = new Map();
  const presentationAtoms = new Map();
  const signalDirtyFlags = new WeakMap();
  const signalHandle = Symbol.for("octane.signal-handle");
  const resolvers = new Map();
  const clients = new Map();
  let queryApi;
  let stopped = false;
  let failure;
  let timer;

  // Publish through the store's normal write path so mounted editors and send
  // buttons update immediately. The selector stays derived: its read function
  // still tracks every original dependency. Write support exists only during
  // this synchronous publication and is removed before returning.
  function publish(atom, store) {
    Object.defineProperties(atom, {
      init: { value: store.get(atom), configurable: true },
      write: {
        value: (get, set) => set(atom, atom.read(get)),
        configurable: true,
      },
    });
    try {
      store.set(atom);
    } finally {
      delete atom.init;
      delete atom.write;
    }
  }

  function patchAtom(atom, store, atoms, transform) {
    if (atoms.has(atom)) return;
    if (typeof atom.read !== "function" || "init" in atom || "write" in atom) {
      throw new Error("Unsupported Codex usage-block atom");
    }
    const originalRead = atom.read;
    // Initialize cached dependencies before replacing the read function.
    store.get(atom);
    let active = true;
    function read(...args) {
      const value = Reflect.apply(originalRead, this, args);
      return active ? present(value, transform) : value;
    }
    atom.read = read;
    atoms.set(atom, () => {
      active = false;
      if (atom.read === read) atom.read = originalRead;
      publish(atom, store);
    });
    publish(atom, store);
  }

  function fail(error, defer = true) {
    if (failure || stopped) return;
    failure = String(error);
    function stopWithError() {
      if (stopped) return;
      state.stop();
      console.error("[codexdc] Usage Lock Override stopped:", error);
    }
    // Selector resolution can run inside React. Restore hooks outside render.
    if (defer) queueMicrotask(stopWithError);
    else stopWithError();
  }

  function present(value, transform) {
    if (failure || stopped) return value;
    try { return transform(value); }
    catch (error) {
      fail(error);
      return value;
    }
  }

  function dirtyFlag(graph) {
    if (signalDirtyFlags.has(graph)) return signalDirtyFlags.get(graph);
    const probe = graph.derived$(null, () => false);
    const unread = probe.flags;
    probe.latest();
    const flag = unread & ~probe.flags;
    probe.getter = () => true;
    probe.flags |= flag;
    if (!flag || (flag & (flag - 1)) !== 0 || probe.latest() !== true) {
      throw new Error("Unsupported Codex signal invalidation");
    }
    signalDirtyFlags.set(graph, flag);
    return flag;
  }

  function patchSignal(signal, graph, atoms, transform) {
    if (atoms.has(signal)) return;
    if (graph?.retired) return;
    if (signal.kind !== "derived" || typeof signal.getter !== "function" || typeof signal.latest !== "function"
      || !Number.isInteger(signal.flags) || typeof graph?.signal$ !== "function" || typeof graph.derived$ !== "function"
      || typeof graph.batch !== "function") {
      throw new Error("Unsupported Codex usage signal");
    }
    const dirty = dirtyFlag(graph);
    const originalGetter = signal.getter;
    const enabled = graph.signal$(null, false);
    function getter(...args) {
      const active = enabled.get();
      const value = Reflect.apply(originalGetter, this, args);
      return active ? present(value, transform) : value;
    }
    signal.getter = getter;
    atoms.set(signal, () => {
      if (signal.getter === getter) signal.getter = originalGetter;
      if (!graph.retired) enabled.set(false);
    });
    // Attach a reactive dependency before toggling it. The graph then publishes
    // the change to existing readers without replacing the binding or its observers.
    queueMicrotask(() => {
      if (stopped || failure || graph.retired || signal.getter !== getter) return;
      try {
        graph.batch(() => {
          signal.flags |= dirty;
          signal.latest();
          enabled.set(true);
          // Validate the transformed result even without a mounted subscriber.
          signal.latest();
        });
      } catch (error) { fail(error); }
    });
  }

  function suppressUsageNotices() {
    const results = new WeakMap();
    return (result) => {
      const data = result?.data;
      if (data == null) return result;
      // Current Codex gets sidebar warnings from the usage presentation.
      // Remove only notice copy and preserve the underlying quota and credits.
      const hideUpsell = data.rate_limit?.allowed === false && data.rate_limit_upsell != null
        && data.rate_limit_upsell.banner_type !== "image_generation_limit_reached"
        && data.rate_limit_upsell.model_slug == null
        && data.rate_limit_upsell.blocked_model_slug == null;
      const ambient = data.ambient_usage?.default;
      const hideAmbientExhaustion = ambient?.source?.kind === "unavailable";
      if (!hideUpsell && !hideAmbientExhaustion && data.rate_limit_warning == null
        && data.sidebar_usage_warnings == null) return result;
      let wrapped = results.get(result);
      if (!wrapped) {
        const presentation = {
          ...data,
          ...(hideUpsell ? { rate_limit_upsell: undefined } : {}),
          // Without a source, the navigation-rail usage button shows its neutral
          // usage gauge and the profile omits the server's out-of-usage subtext.
          // The usage menu keeps its quota and credit rows and actions.
          ...(hideAmbientExhaustion ? {
            ambient_usage: { ...data.ambient_usage, default: { ...ambient, source: undefined, profile_subtext: undefined } },
          } : {}),
          ...(data.rate_limit_warning != null ? { rate_limit_warning: undefined } : {}),
          // Clear both the default and any model-specific sidebar notices.
          ...(data.sidebar_usage_warnings != null ? { sidebar_usage_warnings: { default: null } } : {}),
        };
        wrapped = new Proxy(result, {
          get(target, property, receiver) {
            // Read through the observer even for filtered data so it tracks the read.
            const value = Reflect.get(target, property, receiver);
            return property === "data" ? presentation : value;
          },
        });
        results.set(result, wrapped);
      }
      return wrapped;
    };
  }

  // Desktop can refresh a snapshot directly while reading it, without running
  // the signal getter again. Give each such read the same presentation filter.
  // The original snapshot owns tracking, suspense, errors and cache updates.
  function snapshotFilter(api, filter) {
    const views = new WeakMap();
    const sources = new WeakMap();
    function metadata(snapshot) {
      const meta = api.getMetadata(snapshot);
      if (typeof meta?.getCurrentSnapshot !== "function" || typeof meta.getChangeProperties !== "function") {
        throw new Error("Unsupported Codex usage query snapshot metadata");
      }
      return meta;
    }
    // Both subscribers and imperative reads compare the result passed to
    // createSnapshot. Keep the original metadata for the next observer read.
    function filtered(snapshot) {
      const result = present(snapshot, filter);
      sources.set(result, metadata(snapshot));
      return result;
    }
    return (snapshot) => {
      if (views.has(snapshot)) return views.get(snapshot);
      const result = filtered(snapshot);
      const meta = sources.get(result);
      const view = api.createSnapshot(result, {
        trackResult: result => result,
        getCurrentResult: (current, read) => filtered(sources.get(current).getCurrentSnapshot(read)),
        getBehavior: current => sources.get(current).behavior,
        notifyOnChangeProps: meta.getChangeProperties(),
        notifyOnError: meta.notifyOnError,
      });
      metadata(view);
      views.set(snapshot, view);
      return view;
    };
  }

  function hookSelector(selector, index) {
    if (typeof selector?.resolve !== "function" || selector.scope?.__scopeBrand !== "AppScope") {
      throw new Error("Unsupported Codex usage selector");
    }
    const originalResolve = selector.resolve;
    const atoms = index === 0 ? usageAtoms : presentationAtoms;
    const transform = index === 0 ? () => false : suppressUsageNotices();
    let signalTransform = index === 0 ? transform : null;
    function patchBindingInNode(binding, node) {
      if (!binding || failure) return;
      try {
        if (binding[signalHandle]) {
          if (!signalTransform) {
            if (!queryApi) throw new Error("Codex query snapshot API missing (createSnapshot/getMetadata)");
            signalTransform = snapshotFilter(queryApi, transform);
          }
          patchSignal(binding, node.graph, atoms, signalTransform);
        } else {
          patchAtom(binding, node.store, atoms, transform);
        }
      } catch (error) { fail(error); }
    }
    function resolve(node, chain, ...args) {
      const binding = Reflect.apply(originalResolve, this, [node, chain, ...args]);
      if (!stopped) {
        let scopeNode = node;
        while (scopeNode && scopeNode.token !== selector.scope) scopeNode = scopeNode.parent;
        patchBindingInNode(binding, scopeNode ?? chain.get(selector.scope.id));
      }
      return binding;
    }
    selector.resolve = resolve;
    resolvers.set(selector, () => {
      if (selector.resolve === resolve) selector.resolve = originalResolve;
    });
    selectors.push({ selector, patchBindingInNode });
  }

  // Codex loads usage modules lazily. Inspect each module once after the app
  // has executed it, and hook the exports the app itself uses.
  function discoverModules() {
    const sources = [];
    for (const id of Object.keys(runtime.c)) {
      if (scannedModules.has(id)) continue;
      scannedModules.add(id);
      sources.push([id, String(runtime.m[id])]);
    }
    if (!sources.length) return;
    for (const [id, source] of sources) {
      if (!source.includes("createSnapshot") || !source.includes("createSubscriberSignal")) continue;
      for (const api of Object.values(runtime.c[id].exports)) {
        if (typeof api?.createSnapshot !== "function" || typeof api.getMetadata !== "function"
          || typeof api.createSubscriberSignal !== "function") continue;
        if (queryApi && queryApi !== api) throw new Error("Multiple Codex query snapshot APIs");
        queryApi = api;
      }
    }
    const found = findUsageModules(sources);
    for (const [index, kind, label] of [[0, "gates", "shared usage-block selector"], [1, "presentations", "shared usage presentation query"]]) {
      for (const { id, name } of found[kind]) {
        if (selectorModules[kind].size) throw new Error(`Unsupported Codex build: expected one ${label}`);
        selectorModules[kind].add(id);
        hookSelector(runtime.c[id].exports[name], index);
      }
    }
  }

  function refreshUsageScopes() {
    // Existing readers already hold atoms. Find their AppScope provider through
    // React; new readers/scopes are handled by resolve above.
    const visited = new Set();
    for (const element of document.body.querySelectorAll("*")) {
      const fiberKey = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
      for (let fiber = element[fiberKey]; fiber && !visited.has(fiber); fiber = fiber.return) {
        visited.add(fiber);
        const chain = fiber.memoizedProps?.value;
        if (!(chain instanceof Map)) continue;
        for (const { selector, patchBindingInNode } of selectors) {
          const node = chain.get(selector.scope.id);
          // New React scope providers also carry an outer map of scope IDs to
          // React context handles. Only the inner map contains concrete nodes.
          if (node?.token !== selector.scope) continue;
          const bindings = selector.cache === "signal" ? node.signalBindings : node.cachedBindings;
          patchBindingInNode(bindings?.get(selector), node);
        }
      }
    }
  }

  function notify(client) {
    // Use the app's normal notification path to invalidate the subscribed
    // reserve selector immediately, including when enabled in an open chat.
    client.$emt({
      name: "values_updated",
      status: client.loadingStatus,
      values: client.getContext().values,
    });
  }

  function patch(client) {
    if (clients.has(client)) return;
    if (typeof client.getLayer !== "function" || typeof client.$emt !== "function"
      || typeof client.getContext !== "function") {
      throw new Error("Unsupported Codex feature client");
    }
    const original = client.getLayer;
    const descriptor = Object.getOwnPropertyDescriptor(client, "getLayer");
    const reserveLayer = "2458863263";
    const wrappedLayers = new WeakMap();
    let enabled = true;
    function getLayer(name, ...args) {
      const value = Reflect.apply(original, this, [name, ...args]);
      if (!enabled || name !== reserveLayer) return value;
      let wrapped = wrappedLayers.get(value);
      if (!wrapped) {
        wrapped = {
          ...value,
          get(parameter, ...args) {
            if (enabled && parameter === "reserve_enabled") return false;
            return Reflect.apply(value.get, value, [parameter, ...args]);
          },
        };
        wrappedLayers.set(value, wrapped);
      }
      return wrapped;
    }
    client.getLayer = getLayer;
    clients.set(client, () => {
      enabled = false;
      if (client.getLayer === getLayer) {
        if (descriptor) Object.defineProperty(client, "getLayer", descriptor);
        else delete client.getLayer;
      }
      notify(client);
    });
    notify(client);
  }

  function refresh() {
    if (stopped) return;
    discoverModules();
    if (!usageAtoms.size || !presentationAtoms.size) refreshUsageScopes();
    const registry = globalThis.__STATSIG__;
    const current = new Set(Object.values(registry?.instances ?? {}));
    if (registry?.firstInstance) current.add(registry.firstInstance);
    // Account changes can replace the feature client without navigating.
    for (const [client, restore] of clients) {
      if (!current.has(client)) {
        restore();
        clients.delete(client);
      }
    }
    for (const client of current) patch(client);
  }

  const state = {
    owner,
    status: () => ({
      status: failure ? "failed" : stopped ? "stopped" : clients.size && usageAtoms.size && presentationAtoms.size ? "active" : "waiting",
      clients: clients.size,
      usageAtoms: usageAtoms.size,
      presentationAtoms: presentationAtoms.size,
      gateSelector: selectorModules.gates.size > 0,
      presentationSelector: selectorModules.presentations.size > 0,
      snapshotApi: !!queryApi,
      ...(failure ? { error: failure } : {}),
    }),
    stop() {
      stopped = true;
      clearInterval(timer);
      for (const restore of resolvers.values()) restore();
      for (const restore of clients.values()) restore();
      clients.clear();
      for (const restore of usageAtoms.values()) restore();
      usageAtoms.clear();
      for (const restore of presentationAtoms.values()) restore();
      presentationAtoms.clear();
    },
  };
  globalThis[key] = state;
  try {
    refresh();
  } catch (error) {
    state.stop();
    delete globalThis[key];
    throw new Error(error.stack ?? String(error));
  }
  timer = setInterval(() => {
    try {
      refresh();
    } catch (error) {
      fail(error, false);
    }
  }, 1000);
  // Let the queued signal updates finish before reporting activation to the host.
  await Promise.resolve();
  return state.status();
}

module.exports = { configureUsageLocks };
