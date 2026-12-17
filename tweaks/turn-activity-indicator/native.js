"use strict";

// Access the desktop's own renderer and read-only state from its app world.
async function loadDesktop(loadModule = url => import(url)) {
  const modules = await Promise.all([...document.querySelectorAll('script[type="module"][src]')].map(script => loadModule(script.src)));
  const loaders = new Set(modules.map(module => module.__webpack_require__).filter(loader => typeof loader === "function"));
  if (loaders.size !== 1) throw Error("Could not find the Codex renderer runtime");
  const [load] = loaders;
  // Both module IDs and short export names change between desktop builds.
  // Search only modules already loaded by this window, once per installation.
  const loaded = Object.entries(load.c).map(([id, mod]) => ({ source: String(load.m[id]), api: mod.exports }));
  function one(values, label) {
    const matches = new Set(values);
    if (matches.size !== 1) throw Error(`Expected one Codex ${label}, found ${matches.size}`);
    return matches.values().next().value;
  }
  function component(test, label) {
    return one(loaded.map(mod => mod.api).filter(test), label);
  }
  function factory(marker) {
    return one(loaded.filter(mod => mod.source.includes(marker)), marker);
  }
  function method(marker, test) {
    const candidates = loaded.filter(mod => mod.source.includes(marker)).flatMap(mod => Object.values(mod.api));
    return one(candidates.filter(value => typeof value === "function" && test(value)), marker);
  }
  function selector(mod, local, label) {
    const exports = [...mod.source.matchAll(/([$\w]+):\(\)=>([$\w]+)(?=[,}])/g)];
    const name = one(exports.filter(m => m[2] === local).map(m => m[1]), label);
    const value = mod.api[name];
    if (!value?.resolve) throw Error(`Invalid Codex ${label}`);
    return value;
  }
  const { createElement, useEffect, useState } = component(api => api?.createElement && api.useState && api.version, "React");
  const { createRoot } = component(api => typeof api?.createRoot === "function", "React DOM client");
  const Tooltip = method("releaseOnHide:", value => value.TriggerDecorator && value.Trigger && value.Content);
  const scopeFor = method("resolveSubscriberSignal:", value => String(value).includes("getOwnValue:"));
  const { threadHostId$ } = component(api => api?.threadHostId$?.scope?.__scopeBrand === "RouteScope", "thread host");
  const routeScope = threadHostId$.scope;
  const thread = factory("getThreadScopeRouteId:()=>");
  const current = /([$\w]+)=[$\w]+\.[\w$]+\([$\w]+,\(\{get:[$\w]+,scope:[$\w]+\}\)=>\{if\(null!=[$\w]+\.value\.orbitId\)return [$\w]+\.value\.routeConversationId/.exec(thread.source);
  const conversationId = selector(thread, current?.[1], "thread conversation");

  // Follow the signal populated with {hostId, threadId, entityKey} and the
  // derived selector that looks up the corresponding turn by entityKey.
  const turns = factory(".materializedTurns.get(");
  const keys = /\.resolve\(([$\w]+),[$\w]+\)\.set\([$\w]+\.map\(([$\w]+)=>\(\{\.\.\.[$\w]+,entityKey:\2\}\)\)\)/.exec(turns.source);
  const list = /([$\w]+)=[$\w]+\(\(([$\w]+),([$\w]+)\)=>\2\(([$\w]+),\3\)\)/g;
  const keySelector = one([...turns.source.matchAll(list)].filter(m => m[4] === keys?.[1]).map(m => m[1]), "turn keys");
  const turnKeys = selector(turns, keySelector, "turn keys");
  const detailRead = /[$\w]+\(([$\w]+),\{hostId:[$\w]+\.hostId,threadId:[$\w]+\.threadId,entityKey:[$\w]+\.entityKey\}\)\?\.finalAnswerSample/.exec(turns.source);
  const turnDetails = selector(turns, detailRead?.[1], "turn details");
  const readTurn = method(".materializedTurns.get(", value => String(value).includes(".materializedTurns.get("));
  const watchHost = method(".distinguishPending", value => String(value).includes(".onRpcBroken("));

  function findRoute(element) {
    const fiberProperty = Object.keys(element).find(key => key.startsWith("__reactFiber$"));
    let fiber = element[fiberProperty];
    if (fiber?.alternate) {
      let root = fiber;
      while (root.return) root = root.return;
      if (root.stateNode?.current === root.alternate) fiber = fiber.alternate;
    }
    for (; fiber; fiber = fiber.return) {
      const chain = fiber.memoizedProps?.value;
      const route = chain instanceof Map && chain.get(routeScope.id);
      if (route?.token === routeScope) return { chain, route };
    }
    return null;
  }

  function watchRoute({ chain, route }, changed) {
    const scope = scopeFor(routeScope, chain, route);
    return scope.watch(live => {
      const kind = live.value.routeKind;
      const threadId = kind === "local-thread" ? live.value.conversationId :
        kind === "client-local-thread" ? live.get(conversationId) : null;
      if (!threadId) return changed(null);
      const hostId = live.get(threadHostId$);
      if (!hostId) return changed(null);
      const keys = live.get(turnKeys, { hostId, threadId }) ?? [];
      const key = keys.at(-1);
      const turn = key ? live.get(turnDetails, key) : null;
      changed({ hostId, threadId, keys, turn, scope });
    });
  }

  function subscribe({ hostId, threadId, scope }, methods, receive, failed) {
    // Let the desktop own reconnection and disposal when the host changes.
    return watchHost(scope, { hostId, threadId }, (client, key, listener) =>
      client.rpc.subscribe({ type: "notification", key, methods, listener }),
    event => { if (event.params.threadId === threadId) receive(event); }, () => {}, failed);
  }

  function mountIndicator(container, { marker, label, lines }) {
    function ActivityIndicator() {
      const [open, setOpen] = useState(false);
      const [, setTick] = useState(0);
      useEffect(() => {
        if (!open) return;
        const timer = setInterval(() => setTick(tick => tick + 1), 1000);
        return () => clearInterval(timer);
      }, [open]);
      return createElement(Tooltip, {
        side: "bottom", // The native composer provides this default to its controls.
        onOpenChange: setOpen,
        content: createElement("div", null, ...lines().map((line, index) =>
          createElement("div", { key: index }, line))),
      }, createElement("span", { [marker]: "", role: "img", "aria-label": label, tabIndex: 0 },
        ...[0, 1, 2].map(key => createElement("span", {
          key, "aria-hidden": true, className: "animate-pulse",
        }))));
    }
    const root = createRoot(container);
    root.render(createElement(ActivityIndicator));
    return () => root.unmount();
  }

  return { findRoute, watchRoute, subscribe, readTurn, mountIndicator };
}

module.exports = { loadDesktop };
