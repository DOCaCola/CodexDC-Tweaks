"use strict";

async function install({ key, owner, enabled }, loadDesktop, createTurnClock) {
  if (!/^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(location.href)) return;
  const previous = globalThis[key];
  if (!enabled) {
    if (previous?.owner === owner) previous.stop();
    return;
  }
  if (previous?.owner === owner) return;
  previous?.stop();

  const footerSelector = "[data-composer-leading-controls]";
  const permissionsSelector = '[data-composer-navigation-target="permissions"]';
  const hiddenSelector = '[data-app-shell-active-page="false"], [inert], [hidden]';
  const marker = "data-codexdc-turn-activity";
  const bindings = new Map();
  let observer;
  let style;
  let scheduled = false;
  const instance = { owner, stop };
  globalThis[key] = instance;
  let desktop;
  let loading;

  style = document.createElement("style");
  style.textContent = `
    [${marker}] {
      display: inline-flex; align-items: center; justify-content: center;
      flex: 0 0 auto; gap: 3px; inline-size: 24px; block-size: 24px;
      color: var(--color-text-secondary, CanvasText); border-radius: 6px;
    }
    [${marker}] > span {
      inline-size: 4px; block-size: 4px; border-radius: 50%;
      background: currentColor; opacity: 0.8;
    }
    [${marker}] > span:nth-child(2) { animation-delay: 0.16s; }
    [${marker}] > span:nth-child(3) { animation-delay: 0.32s; }
    [${marker}]:focus-visible { outline: 2px solid currentColor; outline-offset: -2px; }
  `;
  document.head.append(style);

  function indicator(footer, read) {
    const german = document.documentElement.lang.split("-")[0] === "de";
    const duration = new Intl.DurationFormat(document.documentElement.lang || undefined, {
      style: "short", secondsDisplay: "always",
    });
    const text = german ? {
      active: "Aktiver Durchlauf", request: "Letzte Anfrage", activity: "Letzte Agentenaktivität", unknown: "Unbekannt",
    } : {
      active: "Active turn", request: "Last request", activity: "Last agent activity", unknown: "Unknown",
    };
    function elapsed(at, now) {
      if (at === null) return text.unknown;
      const total = Math.floor(Math.max(0, now - at) / 1000);
      return duration.format({ days: Math.floor(total / 86400), hours: Math.floor(total / 3600) % 24,
        minutes: Math.floor(total / 60) % 60, seconds: total % 60 });
    }
    const slot = document.createElement("span");
    slot.style.display = "contents";
    const unmount = desktop.mountIndicator(slot, {
      marker, label: text.active,
      lines() {
        const { requestAt, activityAt } = read();
        const now = Date.now();
        return [`${text.request}: ${elapsed(requestAt, now)}`, `${text.activity}: ${elapsed(activityAt, now)}`];
      },
    });
    return {
      place() {
        // The responsive layout gives permissions and its neighbors an
        // expanding slot. Its inner row stays snug around the left controls.
        const row = footer.querySelector(":scope > .grow-2 > .flex.w-max") ?? footer;
        if (row.lastElementChild !== slot) row.append(slot);
      },
      remove() { slot.remove(); queueMicrotask(unmount); },
    };
  }

  function bind(footer, located) {
    let state;
    let clock;
    let unsubscribe;
    let activeIndicator;
    let seededTurn;
    let seededDetails;
    let pending = false;
    let disposed = false;
    function draw() {
      pending = false;
      if (disposed) return;
      const turn = state?.turn;
      const active = turn?.status === "inProgress" && (!turn.turnId || turn.turnId !== clock.read().finishedTurnId);
      if (active) {
        const turnKey = state.keys.at(-1)?.entityKey ?? turn.turnId;
        const { requestAt, activityAt } = clock.read();
        if (seededTurn !== turnKey || (seededDetails !== turn && (requestAt === null || activityAt === null))) {
          clock.seed(state.keys, key => desktop.readTurn(state.scope, key));
          seededTurn = turnKey;
          seededDetails = turn;
        }
      }
      const permissions = active && footer.querySelector(permissionsSelector);
      if (permissions && permissions.checkVisibility({ visibilityProperty: true })) {
        activeIndicator ??= indicator(footer, () => clock.read());
        activeIndicator.place();
      } else if (activeIndicator) {
        activeIndicator.remove();
        activeIndicator = undefined;
      }
    }
    function scheduleDraw() {
      if (!pending) {
        pending = true;
        queueMicrotask(draw);
      }
    }
    const unwatch = desktop.watchRoute(located, next => {
      const chatChanged = state?.threadId !== next?.threadId || state?.hostId !== next?.hostId;
      const clientChanged = state?.client !== next?.client;
      state = next;
      if (chatChanged) {
        activeIndicator?.remove();
        activeIndicator = undefined;
        clock = createTurnClock();
        seededTurn = undefined;
      }
      if (chatChanged || clientChanged) {
        unsubscribe?.();
        unsubscribe = next?.client ? desktop.subscribe(next, clock.methods, event => {
          if (event.method === "turn/completed" && event.params.turn.id !== state?.turn?.turnId) return;
          clock.receive(event);
          if (event.method === "turn/completed") scheduleDraw();
        }, error => console.error("[Turn Activity Indicator] Could not follow agent activity", error)) : undefined;
      }
      scheduleDraw();
    });
    return {
      route: located.route,
      scheduleDraw,
      stop() { disposed = true; unwatch(); unsubscribe?.(); activeIndicator?.remove(); },
    };
  }

  function reconcile() {
    scheduled = false;
    const footers = [...document.querySelectorAll(footerSelector)].filter(footer => !footer.closest(hiddenSelector));
    if (!desktop) {
      if (footers.length === 0) return;
      // The desktop registers its composer and transcript modules lazily.
      loading ??= loadDesktop().then(native => {
        if (globalThis[key] !== instance) return;
        desktop = native;
        reconcile();
      }).catch(error => {
        if (globalThis[key] !== instance) return;
        stop();
        console.error("[Turn Activity Indicator] Could not attach to the Codex composer", error);
      });
      return loading;
    }
    for (const [footer, binding] of bindings) {
      if (!footer.isConnected || footer.closest(hiddenSelector)) {
        binding.stop();
        bindings.delete(footer);
      }
    }
    for (const footer of footers) {
      const located = desktop.findRoute(footer);
      const prior = bindings.get(footer);
      if (prior?.route === located?.route) {
        prior?.scheduleDraw();
        continue;
      }
      prior?.stop();
      bindings.delete(footer);
      if (located) bindings.set(footer, bind(footer, located));
    }
  }
  function schedule() {
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(() => { if (globalThis[key] === instance) reconcile(); });
    }
  }
  function containsFooter(element) {
    return element instanceof Element && (element.matches(footerSelector) || element.querySelector(footerSelector));
  }
  observer = new MutationObserver(records => {
    if (records.some(record => record.target.closest?.(footerSelector) ||
      (record.type === "attributes" && containsFooter(record.target)) ||
      [...record.addedNodes, ...record.removedNodes].some(containsFooter))) schedule();
  });
  observer.observe(document.body, {
    childList: true, subtree: true,
    attributeFilter: ["data-app-shell-active-page", "data-composer-navigation-target", "hidden", "inert", "class", "style"],
  });
  window.addEventListener("popstate", schedule);
  window.addEventListener("resize", schedule);
  await reconcile();

  function stop() {
    observer?.disconnect();
    window.removeEventListener("popstate", schedule);
    window.removeEventListener("resize", schedule);
    for (const binding of bindings.values()) binding.stop();
    bindings.clear();
    style?.remove();
    if (globalThis[key] === instance) delete globalThis[key];
  }
}

module.exports = { install };
