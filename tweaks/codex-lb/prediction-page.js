"use strict";

// Runs in Desktop's page world. Keep the editor, account and turn together
// across both awaits. The query key names the account, chat and turn, so a
// result that finishes after its chat was left is kept there for the return.
async function predict(read) {
  const start = read("start");
  if (!start?.target) return "unavailable";
  const { target, account, user, client, service, editor, provider, model } = start;
  const key = ["cumberbatch", account, user, target];
  function current() {
    const next = read("validate");
    if (next?.client !== client || next.account !== account || next.user !== user) return false;
    return next.left || (next.editor === editor && next.provider === provider && next.model === model &&
      next.target?.hostId === target.hostId && next.target.threadId === target.threadId &&
      next.target.latestTurnId === target.latestTurnId);
  }
  const request = service.requestUserMessagePrediction({ ...target, generationTrigger: "manual" });
  let result;
  try {
    result = await request;
  } finally {
    request[Symbol.dispose]?.();
  }
  if (!current() || (result && result.sourceTurnId !== target.latestTurnId)) return "stale";
  // A delayed catch-up can still be waiting on the main cache. Cancel that
  // renderer query before publishing, so it cannot overwrite our result.
  await client.cancelQueries({ queryKey: key, exact: true });
  if (!current()) return "stale";
  client.setQueryData(key, result);
  return result?.text ? "suggested" : "empty";
}

function configurePredictions({ owner, models }, discover, request, load = url => import(url)) {
  if (!/^app:\/\/-\/index\.html(?:[?#]|$)/.test(location.href)) return;
  const key = Symbol.for("codexdc.codex-lb.predictions");
  const prior = globalThis[key];
  if (!models.length) {
    if (prior?.owner === owner) prior.stop();
    return;
  }
  if (prior?.owner === owner) return prior.update(models);
  prior?.stop();

  const footerSelector = "[data-composer-leading-controls]";
  const hidden = '[data-app-shell-active-page="false"],[inert],[hidden]';
  const entries = new Map();
  // Requests outlive the composer they started in. Returning to the chat
  // shows the one still running for its latest turn.
  const pending = new Set();
  const sparkle = "M10 4Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 4Z M19 1v8M15 5h8";
  function Icon({ className }) {
    return desktop.jsx("svg", {
      className, width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
      strokeWidth: 1.7, strokeLinejoin: "round", "aria-hidden": true, children: desktop.jsx("path", { d: sparkle }),
    });
  }
  let allowed = new Map(models);
  let desktop, loading, scheduled = false, stopped = false;

  async function connect() {
    const scripts = document.querySelectorAll('script[type="module"][src]');
    const imports = await Promise.all([...scripts].map(script => load(script.src)));
    const runtimes = new Set(imports.map(m => m.__webpack_require__).filter(Boolean));
    if (runtimes.size !== 1) throw Error("Unsupported Desktop module runtime");
    const [runtime] = runtimes;
    const { scopeModule, ...refs } = discover(runtime.m);
    const api = {};
    for (const [name, [module, field]] of Object.entries(refs)) {
      api[name] = runtime.c[module]?.exports[field];
      if (!api[name]) throw Error("Missing Desktop prediction binding " + name);
    }
    const scopes = Object.values(runtime.c[scopeModule].exports)
      .filter(fn => typeof fn === "function" && String(fn).includes("getOwnValue:"));
    if (scopes.length !== 1) throw Error("Unsupported Desktop composer scope");
    api.scopeFor = scopes[0];
    const loaded = Object.entries(runtime.c);
    const roots = new Set(loaded.map(([, mod]) => mod.exports?.createRoot).filter(fn => typeof fn === "function"));
    const tooltips = new Set(loaded.filter(([id]) => String(runtime.m[id]).includes("releaseOnHide:"))
      .flatMap(([, mod]) => Object.values(mod.exports))
      .filter(fn => typeof fn === "function" && fn.TriggerDecorator && fn.Trigger && fn.Content));
    if (roots.size !== 1 || tooltips.size !== 1) throw Error("Unsupported Desktop tooltip bindings");
    [api.createRoot] = roots;
    [api.Tooltip] = tooltips;
    desktop = api;
    schedule();
  }

  function locate(footer) {
    let node = footer[Object.keys(footer).find(k => k.startsWith("__reactFiber$"))];
    if (node?.alternate) {
      let root = node;
      while (root.return) root = root.return;
      if (root.stateNode.current === root.alternate) node = node.alternate;
    }
    let props, chain;
    for (; node; node = node.return) {
      const p = node.memoizedProps;
      if (p?.composerContext?.composerController && p.prediction) props = p;
      if (p?.value instanceof Map && p.value.has(desktop.composer.id)) chain = p.value;
      if (!chain || !props) continue;
      const scope = chain.get(desktop.composer.id);
      if (scope.token !== desktop.composer || scope.value.kind !== "local" ||
        props.composerContext.threadExecutionHostId !== "local" || !props.conversationId) return;
      return { chain, scope, props, editor: props.composerContext.composerController.view };
    }
  }

  function bind(footer, initial) {
    const { scope, chain, editor } = initial;
    const context = desktop.scopeFor(desktop.composer, chain, scope);
    const control = document.createElement("span");
    const root = desktop.createRoot(control);
    const feedback = document.createElement("span");
    feedback.setAttribute("role", "status");
    feedback.className = "text-xs text-token-text-secondary";
    const slot = document.createElement("span");
    slot.className = "flex items-center gap-1";
    slot.append(control, feedback);
    // Native autocomplete owns highlighting, keyboard navigation, selection
    // and clearing the slash query before invoking this composer's action.
    const commands = context.resolve(desktop.commands);
    const command = {
      id: "predict", title: "Predict", description: "Suggest a follow-up for this chat",
      Icon, requiresEmptyComposer: true, onSelect: () => { void run(); },
    };
    let registered = false;
    function register(enabled) {
      if (registered === enabled) return;
      commands.set(items => enabled ? [...items, command] : items.filter(item => item !== command));
      registered = enabled;
    }
    let disposed = false, timer, renderedTitle;
    function latestTurn(live, threadId) {
      const thread = { hostId: "local", threadId };
      if (live.get(desktop.threadStatus, thread)?.type === "active") return;
      const key = live.get(desktop.turnKeys, thread)?.at(-1);
      if (key) return live.get(desktop.turnDetails, key);
    }
    function requestId() {
      const id = initial.props.conversationId;
      return JSON.stringify([context.get(desktop.account), context.get(desktop.user), id, latestTurn(context, id)?.turnId]);
    }
    function inspect(live, props, phase) {
      const id = props.conversationId;
      const provider = live.get(desktop.provider, id);
      const model = live.get(desktop.model, id);
      if (!allowed.get(provider)?.includes(model)) return;
      const disabled = reason => ({ reason });
      if (!live.get(desktop.enabled)) return disabled("Enable Show predictions in Desktop settings");
      if (live.get(desktop.mode, id)?.mode === "plan") return disabled("Unavailable in plan mode");
      const turn = latestTurn(live, id);
      const wait = "Wait for a completed turn";
      if (!turn?.turnId || turn.status === "inProgress" || turn.status === "failed") return disabled(wait);
      const account = live.get(desktop.account);
      const user = live.get(desktop.user);
      const service = desktop.services.cumberbatch;
      if (!account || !user || !service || !props.prediction.Component || props.prediction.inlinePrompt ||
        props.prediction.isOrbitThread || !props.prediction.props.canShowPrediction ||
        props.prediction.props.isQuestionPreview || !editor.editable || editor.composing) {
        return disabled("Predictions are unavailable in this composer");
      }
      const doc = editor.state.doc;
      if (doc.childCount !== 1 || doc.firstChild.type.name !== "paragraph" || doc.firstChild.content.size !== 0) {
        return { reason: "Clear the draft to predict a follow-up", hasDraft: true };
      }
      // Native dismissal masks the latest target until the next turn. Only
      // an explicit action can lift it, then Desktop rechecks eligibility.
      const dismissed = live.get(desktop.dismissed) === turn.turnId;
      if (phase === "start" && dismissed) live.set(desktop.dismissed, null);
      const target = live.get(desktop.target);
      if (!target && dismissed && phase === "draw") return { dismissed };
      if (!target || target.hostId !== "local" || target.threadId !== id || target.latestTurnId !== turn.turnId) return disabled(wait);
      // Desktop shares this entry across automatic, restored and manual
      // suggestions. A retry can unmask the old entry while awaiting its replacement.
      if (!dismissed && phase !== "validate") {
        const existing = live.queryClient.getQueryData(["cumberbatch", account, user, target]);
        if (existing?.text && existing.sourceTurnId === turn.turnId) return disabled("A prediction is already available");
      }
      return { provider, model, target, editor, client: live.queryClient, service, account, user };
    }
    function read(phase) {
      const now = !disposed && footer.isConnected && !footer.closest(hidden) && !editor.isDestroyed && locate(footer);
      if (now && now.scope === scope && now.editor === editor &&
        now.props.conversationId === initial.props.conversationId) return inspect(context, now.props, phase);
      // The account and master setting outlive this composer. Desktop cancels
      // the request itself when the chat starts another turn.
      if (phase === "validate" && !stopped && context.get(desktop.enabled)) {
        return { left: true, client: context.queryClient, account: context.get(desktop.account), user: context.get(desktop.user) };
      }
    }
    // Keep tracking turn transitions even while a draft hides predictions.
    const unsubscribe = context.watch(live => {
      const id = initial.props.conversationId;
      live.get(desktop.provider, id);
      live.get(desktop.model, id);
      live.get(desktop.mode, id);
      live.get(desktop.account);
      live.get(desktop.user);
      live.get(desktop.enabled);
      live.get(desktop.dismissed);
      live.get(desktop.target);
      latestTurn(live, id);
      schedule();
    });
    const unsubscribeEditor = desktop.onTransaction(editor, changed => {
      if (changed) schedule();
    });
    const unsubscribeCache = context.queryClient.getQueryCache().subscribe(({ type, query }) => {
      if ((type === "added" || type === "updated" || type === "removed") && query.queryKey[0] === "cumberbatch") schedule();
    });
    function draw(props) {
      const state = inspect(context, props, "draw");
      const running = pending.has(requestId());
      // The slash query itself is a draft. Desktop filters other drafts
      // via requiresEmptyComposer, and run() checks again before sampling.
      register(Boolean(state && (!state.reason || state.hasDraft)) && !running);
      if (!state) {
        if (renderedTitle) root.render(null);
        renderedTitle = undefined;
        return slot.remove();
      }
      const row = footer.querySelector(":scope > .grow-2 > .flex.w-max") ?? footer;
      // The activity indicator owns the last position. Never move it.
      if (slot.parentNode !== row) row.append(slot);
      const title = running ? "Predicting…" : state.reason ?? "Predict next message · /predict";
      if (title === renderedTitle) return;
      renderedTitle = title;
      const button = desktop.jsx("button", {
        type: "button", "data-codexlb-predict": "", "aria-label": title, "aria-busy": running || undefined,
        className: "flex size-7 shrink-0 items-center justify-center rounded-full text-token-text-secondary cursor-interaction enabled:hover:bg-primary-ghost-hover enabled:active:bg-primary-ghost-active focus-visible:bg-primary-ghost-hover disabled:opacity-40 disabled:pointer-events-none",
        disabled: running || Boolean(state.reason),
        onMouseDown: e => e.preventDefault(),
        onClick: () => { editor.focus(); void run(); },
        children: desktop.jsx(Icon, { className: running ? "animate-spin" : undefined }),
      });
      // Keep the native hover trigger active even when the button is disabled.
      root.render(desktop.jsx(desktop.Tooltip, {
        side: "bottom", content: title, children: desktop.jsx("span", { className: "flex", children: button }),
      }));
    }
    function show(text) {
      clearTimeout(timer);
      feedback.textContent = text;
      if (text) timer = setTimeout(() => { feedback.textContent = ""; }, 3000);
    }
    async function run() {
      const id = requestId();
      if (disposed || pending.has(id)) return;
      pending.add(id);
      show("");
      schedule();
      try {
        const outcome = await request(read);
        if (outcome === "empty") announce(id, "No suggestion");
        if (disposed) return;
        if (outcome === "unavailable") show(read("draw")?.reason ?? "Prediction unavailable");
        if (outcome === "suggested" && control.contains(document.activeElement)) editor.focus();
      } catch (error) {
        if (announce(id, "Prediction failed")) console.error("[codex-lb] Prediction failed", error);
      } finally {
        pending.delete(id);
        schedule();
      }
    }
    editor.dom.addEventListener("compositionstart", schedule);
    editor.dom.addEventListener("compositionend", schedule);
    return {
      scope, editor, draw, show, requestId, conversationId: initial.props.conversationId,
      dispose() {
        disposed = true;
        unsubscribeCache();
        unsubscribeEditor();
        unsubscribe();
        clearTimeout(timer);
        register(false);
        editor.dom.removeEventListener("compositionstart", schedule);
        editor.dom.removeEventListener("compositionend", schedule);
        root.unmount();
        slot.remove();
      },
    };
  }

  // The chat may be open in a different composer than the one that asked.
  function announce(id, text) {
    const showing = [...entries.values()].filter(entry => entry.requestId() === id);
    for (const entry of showing) entry.show(text);
    return showing.length > 0;
  }

  function reconcile() {
    const visible = new Set([...document.querySelectorAll(footerSelector)].filter(f => !f.closest(hidden)));
    if (!desktop) {
      if (visible.size && !loading) loading = connect().catch(fail);
      return;
    }
    for (const footer of new Set([...entries.keys(), ...visible])) {
      const found = visible.has(footer) && locate(footer);
      let current = entries.get(footer);
      if (current && (found?.scope !== current.scope || found?.editor !== current.editor ||
        found.props.conversationId !== current.conversationId)) {
        current.dispose();
        entries.delete(footer);
        current = null;
      }
      if (!found) continue;
      if (!current) entries.set(footer, current = bind(footer, found));
      current.draw(found.props);
    }
  }
  function schedule() {
    // Desktop pauses animation frames in background windows. A cleared
    // composer must not stay disabled until some later input wakes it up.
    if (stopped || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (stopped) return;
      try { reconcile(); } catch (error) { fail(error); }
    });
  }
  function fail(error) {
    stop();
    console.error("[codex-lb] Cannot attach prediction controls", error);
  }
  const observer = new MutationObserver(records => {
    if (records.some(r => r.type === "attributes" || r.target.closest?.(footerSelector) ||
      [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType === 1 && (n.matches(footerSelector) || n.querySelector(footerSelector))))) schedule();
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["data-app-shell-active-page", "inert", "hidden"],
  });
  function stop() {
    stopped = true;
    observer.disconnect();
    for (const entry of entries.values()) entry.dispose();
    entries.clear();
    delete globalThis[key];
  }
  globalThis[key] = { owner, stop, update(next) { allowed = new Map(next); schedule(); } };
  schedule();
}

module.exports = { predict, configurePredictions };
