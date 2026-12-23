"use strict";

// Runs in the composer page. The native query key carries both identity fields
// and the latest turn the composer has actually selected.
function rememberPredictions(QueryCache, storage) {
  const prefix = "codexdc:remember-predictions:v1:";
  const subscriptions = new Map();
  const original = QueryCache.prototype.build;

  function storageKey(key) {
    if (!Array.isArray(key) || key.length !== 4 || key[0] !== "cumberbatch") return null;
    const [, account, user, target] = key;
    if (typeof target?.latestTurnId !== "string" || !target.latestTurnId) return null;
    const ids = [account, user, target.hostId, target.threadId];
    return ids.every(id => typeof id === "string" && id.length > 0) ? prefix + JSON.stringify(ids) + ":" : null;
  }

  function matches(prediction, turn) {
    return prediction?.sourceTurnId === turn && typeof prediction.text === "string" && prediction.text.trim() !== "";
  }

  function read(key, turn) {
    try {
      const prediction = JSON.parse(storage.getItem(key + JSON.stringify(turn)));
      return matches(prediction, turn) ? prediction : undefined;
    } catch {
      return undefined;
    }
  }

  function save(query) {
    const prediction = query.state.data;
    const key = storageKey(query.queryKey);
    if (!key) return;
    const turn = query.queryKey[3].latestTurnId;
    // A completed manual regeneration can explicitly abstain. Retire only
    // this turn's earlier suggestion, even if a different tab finishes late.
    const abstained = prediction?.generationTrigger === "manual" &&
      prediction.sourceTurnId === turn && prediction.text === null;
    if (!abstained && !matches(prediction, turn)) return;
    const requested = Date.parse(prediction.requestedAt);
    if (!Number.isFinite(requested)) return;
    try {
      const turnKey = key + JSON.stringify(prediction.sourceTurnId);
      if (abstained) {
        const previous = read(key, turn);
        if (previous && Date.parse(previous.requestedAt) <= requested) storage.removeItem(turnKey);
        return;
      }
      const value = JSON.stringify(prediction);
      if (storage.getItem(turnKey) === value) return;
      // Separate turn keys keep a late result in another window from overwriting
      // the current turn. Drop superseded suggestions for this chat only.
      for (const other of Object.keys(storage).filter(item => item.startsWith(key))) {
        let previous;
        try { previous = JSON.parse(storage.getItem(other)); } catch {}
        if (Date.parse(previous?.requestedAt) > requested) return;
        if (other !== turnKey) storage.removeItem(other);
      }
      storage.setItem(turnKey, value);
    } catch {
      // Storage can be full or unavailable. The native query still completes.
    }
  }

  function build(client, options, state) {
    const key = storageKey(options.queryKey);
    if (!key) return original.call(this, client, options, state);
    if (!subscriptions.has(this)) {
      subscriptions.set(this, this.subscribe(event => {
        if (event.type === "updated" && event.action.type === "success") save(event.query);
      }));
      // Hot enabling can happen after the live prediction arrived.
      for (const query of this.findAll({ queryKey: ["cumberbatch"] })) save(query);
    }
    if (!state && typeof options.queryFn === "function" && options.enabled !== false && options.initialData === undefined) {
      const existing = this.get(options.queryHash);
      if (!existing || (existing.state.status === "pending" && existing.state.fetchStatus === "idle")) {
        const prediction = read(key, options.queryKey[3].latestTurnId);
        if (prediction) {
          // A disabled query can already exist while the composer is loading.
          if (existing) existing.setData(prediction, { manual: true });
          else options = { ...options, initialData: prediction };
        }
      }
    }
    return original.call(this, client, options, state);
  }

  QueryCache.prototype.build = build;
  return () => {
    if (QueryCache.prototype.build === build) QueryCache.prototype.build = original;
    for (const unsubscribe of subscriptions.values()) unsubscribe();
    subscriptions.clear();
  };
}

module.exports = { rememberPredictions };
