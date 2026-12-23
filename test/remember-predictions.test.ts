import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import Module, { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { QueryCache, QueryClient, QueryObserver, skipToken } from "@tanstack/query-core";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { rememberPredictions } = require("../tweaks/remember-predictions/cache.js");
const { configure, start, stop } = require("../tweaks/remember-predictions/index.js");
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

test("cold startup restores the first prediction when the cache chunk registers after DOM ready", async t => {
  const window = new JSDOM("", {url:"https://app.example"}).window;
  t.after(() => window.close());
  const storage = window.localStorage;
  const stop = rememberPredictions(QueryCache, storage);
  try { new QueryClient().setQueryData(key, prediction); } finally { stop(); }

  class ComposerCache extends QueryCache {}
  const original = ComposerCache.prototype.build;
  // Match the minified TanStack factory events used for module discovery.
  const factory = runInNewContext('(mod) => { const query = {queryHash:"fixture"}; const events = [{type:"added",query:query},{type:"removed",query:query}]; mod.exports.Cache = ComposerCache; }', { ComposerCache });
  const factories: Record<string, Function> = {};
  const runtime = Object.assign(() => assert.fail("Unexpected module execution"), {
    m:factories, c:{} as Record<string, {exports:Record<string, unknown>}>,
  });
  const run = runInNewContext("(" + configure + ")", {
    location:{href:"app://-/index.html"}, document:{querySelectorAll:()=>[{src:"app://-/runtime.js"}]}, localStorage:storage,
  });
  const toggle = (enabled:boolean) => run(enabled, rememberPredictions, async () => ({__webpack_require__:runtime}));

  // Disabling while waiting must also cancel installation in a later chunk.
  assert.equal(await toggle(true), "waiting");
  await toggle(false);
  assert.equal(runtime.m, factories);
  assert.equal(await toggle(true), "waiting");
  runtime.m.unrelated = () => {};
  runtime.m.cache = factory;
  assert.equal(runtime.m, factories);
  assert.notEqual(factories.cache, factory);
  await toggle(false);
  assert.equal(factories.cache, factory);

  // Re-enabling between registration and execution must also be reversible.
  assert.equal(await toggle(true), "waiting");
  assert.notEqual(factories.cache, factory);
  await toggle(false);
  assert.equal(factories.cache, factory);

  // Cold boot: registration and the composer's first require run in one tick.
  delete factories.cache;
  assert.equal(await toggle(true), "waiting");
  runtime.m.cache = factory;
  const mod = runtime.c.cache = {exports:{}};
  factories.cache(mod);
  try {
    assert.equal(factories.cache, factory);
    const client = new QueryClient({queryCache:new ComposerCache()});
    const data = await client.fetchQuery({...options, queryFn:async () => assert.fail("unexpected fetch")});
    assert.deepEqual(data, prediction);
  } finally { await toggle(false); }
  assert.equal(ComposerCache.prototype.build, original);
  assert.equal(await toggle(true), "installed");
  await toggle(false);
});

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

test("a spare window for popped-out tabs cannot hold up stopping the tweak", async t => {
  let scripts = 0;
  const spare = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getURL: () => "app://-/detached-window.html?initialRoute=%2Fdetached-window",
    // Its entry module settles only once Codex shows a tab in the window.
    executeJavaScript() { scripts++; return new Promise(() => {}); },
  });
  const host = { app: new EventEmitter(), webContents: { getAllWebContents: () => [spare] } };
  const loader = Module as unknown as { _load(request: string, ...args: unknown[]): unknown };
  const load = loader._load;
  t.mock.method(loader, "_load", (request: string, ...args: unknown[]) =>
    request === "electron" ? host : load.call(loader, request, ...args));
  start({ log: { info() {}, error() {} } });
  spare.emit("dom-ready");
  const stopped = stop().then(() => true);
  assert.equal(await Promise.race([stopped, new Promise(resolve => setTimeout(resolve, 200, false))]), true);
  assert.equal(scripts, 0);
});

test("a manual prediction persists without a second request and a newer manual abstention retires it", async t => {
  const app = install();
  t.after(() => app.close());
  const { predict } = require("../tweaks/codex-lb/prediction-page.js");
  const manual = { ...prediction, generationTrigger: "manual" };
  let reply: any = manual;
  const state = {
    editor: {}, account: "account", user: "user", target: key[3], client: new QueryClient(),
    service: { requestUserMessagePrediction: async () => reply },
  };
  assert.equal(await predict(() => state), "suggested");
  state.client = app.restart();
  assert.deepEqual(await state.client.fetchQuery({ ...options, queryFn: () => assert.fail("unexpected fetch") }), manual);
  reply = { ...manual, text: null, requestedAt: "2026-12-01T09:00:00Z" };
  new QueryClient().setQueryData(key, reply);
  assert.equal(app.storage.length, 1);
  reply.requestedAt = "2026-12-01T11:00:00Z";
  assert.equal(await predict(() => state), "empty");
  assert.equal(app.storage.length, 0);
  assert.equal(await app.restart().fetchQuery(options), null);
});
