import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { QueryCache, QueryClient, QueryObserver, skipToken } from "@tanstack/query-core";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { rememberPredictions } = require("../tweaks/remember-predictions/cache.js");
const key = ["cumberbatch", "account", "user", { hostId: "local", threadId: "director", latestTurnId: "turn1" }];
const prediction = { text: "Try the preview", sourceTurnId: "turn1", requestedAt: "2026-12-01T10:00:00Z", responseId: "response" };
const options = { queryKey: key, staleTime: Infinity, queryFn: async () => null };

function install() {
  const window = new JSDOM("", { url: "https://app.example" }).window;
  const storage = window.localStorage;
  let stop = rememberPredictions(QueryCache, storage);
  return {
    storage,
    restart() { stop(); stop = rememberPredictions(QueryCache, storage); return new QueryClient(); },
    close() { stop(); window.close(); },
  };
}

test("the first composer observer after restart sees the exact live suggestion without fetching", t => {
  const app = install();
  t.after(() => app.close());
  new QueryClient().setQueryData(key, prediction);
  const client = app.restart();
  let calls = 0;
  const observer = new QueryObserver(client, { ...options, queryFn: async () => { calls++; return null; } });
  const unsubscribe = observer.subscribe(() => {});
  assert.deepEqual(observer.getCurrentResult().data, prediction);
  assert.equal(calls, 0);
  unsubscribe();
});

test("native catch-up results persist and a disabled observer waits for the composer to become eligible", async t => {
  const app = install();
  t.after(() => app.close());
  await new QueryClient().fetchQuery({ ...options, queryFn: async () => prediction });
  const client = app.restart();
  const paused = new QueryObserver(client, { ...options, queryFn: skipToken });
  assert.equal(paused.getCurrentResult().data, undefined);
  let calls = 0;
  paused.setOptions({ ...options, queryFn: async () => { calls++; return null; } });
  assert.deepEqual(paused.getCurrentResult().data, prediction);
  assert.equal(calls, 0);
});

test("another account, user, host, chat, turn or unauthenticated query uses the native fetch", async t => {
  const app = install();
  t.after(() => app.close());
  new QueryClient().setQueryData(key, prediction);
  const client = app.restart();
  const target = key[3] as Record<string, string>;
  const different = [
    ["cumberbatch", "other", "user", target], ["cumberbatch", "account", "other", target],
    ["cumberbatch", null, "user", target], ["other", ...key.slice(1)],
    ...["hostId", "threadId", "latestTurnId"].map(field => [...key.slice(0, 3), { ...target, [field]: "other" }]),
  ];
  let calls = 0;
  for (const queryKey of different) {
    assert.equal(await client.fetchQuery({ ...options, queryKey, queryFn: async () => { calls++; return null; } }), null);
  }
  assert.equal(calls, different.length);
  assert.equal(app.storage.length, 1);
});

test("a late old result cannot replace the next turn, and empty or mismatched predictions are ignored", async t => {
  const app = install();
  t.after(() => app.close());
  const client = new QueryClient();
  const next = [...key.slice(0, 3), { ...key[3] as object, latestTurnId: "turn2" }];
  const newer = { ...prediction, sourceTurnId: "turn2", requestedAt: "2026-12-01T11:00:00Z" };
  client.setQueryData(key, prediction);
  client.setQueryData(next, newer);
  client.setQueryData(key, prediction);
  client.setQueryData(key, { ...newer, text: "wrong source" });
  client.setQueryData(key, { ...prediction, text: "" });
  const after = app.restart();
  assert.equal(await after.fetchQuery(options), null);
  assert.deepEqual(await after.fetchQuery({ ...options, queryKey: next }), newer);
  assert.equal(app.storage.length, 1);
});

test("corrupt storage falls back to native behavior and disabling restores the original cache", async () => {
  const original = QueryCache.prototype.build;
  const app = install();
  try {
    new QueryClient().setQueryData(key, prediction);
    app.storage.setItem(app.storage.key(0)!, "broken");
    const client = app.restart();
    assert.equal(await client.fetchQuery(options), null);
    client.setQueryData(key, prediction);
  } finally { app.close(); }
  assert.equal(QueryCache.prototype.build, original);
  assert.equal(await new QueryClient().fetchQuery(options), null);
});
