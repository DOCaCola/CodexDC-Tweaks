"use strict";

// Access the desktop's own renderer and read-only state from its app world.
async function loadDesktop() {
  const modules = await Promise.all([...document.querySelectorAll('script[type="module"][src]')].map(script => import(script.src)));
  const loaders = new Set(modules.map(module => module.__webpack_require__).filter(loader => typeof loader === "function"));
  if (loaders.size !== 1) throw Error("Could not find the Codex renderer runtime");
  const [load] = loaders;
  const { createElement, useEffect, useState } = load("AApV");
  const { createRoot } = load("f45R");
  const { m: Tooltip } = load("JyQW");
  const { GD: routeScope } = load("tSEg");
  const { gI: conversationId } = load("V3rO");
  const { GB: scopeFor } = load("oRPZ");
  const { threadHostId$ } = load("nf3G");
  const { M: turnKeys, Ko: turnDetails, od: readTurn } = load("RzUI");
  const { u$: hostClient } = load("l00C");
  const { V: rpcForHost } = load("Dgwo");
  if (![createElement, createRoot, Tooltip, scopeFor, readTurn, rpcForHost].every(value => typeof value === "function") ||
    routeScope?.__scopeBrand !== "RouteScope" || !conversationId || !threadHostId$ || !turnKeys || !turnDetails || !hostClient) {
    throw Error("This Codex build has changed its composer or turn state");
  }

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
      const client = live.get(hostClient, hostId);
      changed({ hostId, threadId, keys, turn, client, scope });
    });
  }

  function subscribe({ hostId, threadId, scope }, methods, receive, failed) {
    // Use the same thread-scoped AppServerManager subscription as Codex itself.
    let stopped = false;
    let subscription;
    void (async () => {
      subscription = await rpcForHost(scope, hostId).subscribe({
        type: "notification", key: { hostId, threadId }, methods,
        listener: event => { if (!stopped && event.params.threadId === threadId) receive(event); },
      });
      if (stopped) subscription[Symbol.dispose]();
    })().catch(error => { if (!stopped) failed(error); });
    return () => {
      stopped = true;
      subscription?.[Symbol.dispose]();
    };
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
