import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import test from "node:test";

const require = createRequire(import.meta.url);
const { FEATURES, patchSource } = require("../tweaks/codex-lb/features.js");
const { customProviders, providerUrl, defaultProviderId, fetchWhenAllowed, createRegistry, installBundlePatch } = require("../tweaks/codex-lb/index.js").__test;
const { discoverGates } = require("../tweaks/codex-lb/gates.js");
const { configureFeatureGates } = require("../tweaks/codex-lb/feature-gates.js");
const { parse } = require("../tweaks/codex-lb/vendor/smol-toml.cjs");

const REGISTRY = Symbol.for("codexdc.codex-lb.capabilities.v2");
const BUNDLE_STATE = Symbol.for("codexdc.codex-lb.bundle.v2");
// Shape of the prediction code in a Codex desktop main-process chunk: the remote
// config check behind the settings row, the run gate, and the eligibility check.
const PREDICTION_CODE = [
  'class Controller{request(e,r,n,i){return this.queries.fetchQuery({queryKey:[r,n,i],queryFn:({signal:r})=>this.runPrediction(e,r)})}}',
  "class P{constructor(c){this.controller=c}async isEnabledByRemoteConfig(){return(await this.controller.getConfig())?.is_enabled===!0}}",
  'function supports(version,capability){return capability==="threadSample"||capability==="threadSampleModelOverride"}',
  'const api={supports}',
  'async function FRe({client:e,threadId:t,latestTurnId:r,generationTrigger:n,prompt:i,promptVersion:s,configuredModel:m,configuredReasoningEffort:a,unsupportedModels:o,interruptOnCancel:l=!1}){let f=await e.resumeThread(t),b=null;if(f.collaborationMode?.mode==="plan"?b="plan_mode":"openai"!==f.modelProvider?b="unsupported_provider":o?.includes(f.model)&&(b="unsupported_model"),null!=b)return b;let g=a??f.reasoningEffort;if(!supports(e.appServerVersion,"threadSample"))return null;let v=m&&supports(e.appServerVersion,"threadSampleModelOverride")?m:void 0;const args={effort:a,threadSource:"composer_predictions",turnTrigger:"composer_predictions",responsesapiClientMetadata:{prediction_source_thread_id:t,prediction_source_turn_id:r,prediction_trigger:n},disableMcp:!0,};return e.sampleThread?e.sampleThread(args):v??"eligible"}',
  'async function run(o,thread,n="live"){if(null==o)throw Error("Prediction configuration unavailable");if(!o.is_enabled)return null;let l=("live"===n?o.live_sample_rate:o.catch_up_sample_rate)??1;if(l<1&&Math.random()>=l)return null;return FRe({client:{resumeThread:async()=>thread,sampleThread:thread.sampleThread},threadId:1,latestTurnId:2,generationTrigger:n,prompt:4,promptVersion:5,configuredModel:o.prediction_model,configuredReasoningEffort:6,unsupportedModels:o.unsupported_models,interruptOnCancel:!1})}',
].join(";");

function loadPredictionCode(source: string) {
  return new Function(source + ";return {P,run,Controller}")();
}

function logger() {
  const entries: string[] = [];
  const record = (...args: unknown[]) => entries.push(args.map(String).join(" "));
  return { entries, info: record, warn: record, error: record };
}

async function withRegistry<T>(registry: unknown, run: () => T | Promise<T>): Promise<T> {
  (globalThis as any)[REGISTRY] = registry;
  try {
    return await run();
  } finally {
    delete (globalThis as any)[REGISTRY];
  }
}

test("predictions run for models codex-lb confirms and keep OpenAI's decision for openai threads", async () => {
  const { source, applied, skipped } = patchSource(PREDICTION_CODE);
  assert.deepEqual(applied.map((feature: any) => feature.capability), ["composer_predictions"]);
  assert.deepEqual(skipped, []);
  const { run } = loadPredictionCode(source);
  const disabled = { is_enabled: false, unsupported_models: ["old"] };
  const enabled = { is_enabled: true, unsupported_models: ["old"] };
  const registry = {
    isNativePredictionModel: () => true,
    has: (provider: string, capability: string, model: string) =>
      provider === "codex-lb" && capability === "composer_predictions" && ["gpt-6.1-sol", "old"].includes(model),
    offers: (capability: string) => capability === "composer_predictions",
  };

  await withRegistry(registry, async () => {
    assert.equal(await run(disabled, { modelProvider: "codex-lb", model: "gpt-6.1-sol" }), "eligible");
    assert.equal(await run(disabled, { modelProvider: "codex-lb", model: "anthropic/claude-opus-5-5" }), "unsupported_provider");
    assert.equal(await run(disabled, { modelProvider: "other", model: "gpt-6.1-sol" }), "unsupported_provider");
    assert.equal(await run(disabled, { modelProvider: "codex-lb", model: "old" }), "unsupported_model");
    assert.equal(await run(disabled, { modelProvider: "codex-lb", collaborationMode: { mode: "plan" } }), "plan_mode");
    assert.equal(await run(disabled, { modelProvider: "openai", model: "gpt-6.1-sol" }), "unsupported_provider");
    assert.equal(await run(enabled, { modelProvider: "openai", model: "gpt-6.1-sol" }), "eligible");
    const override = { ...enabled, prediction_model: "openai-sampling-model" };
    assert.equal(await run(override, { modelProvider: "openai", model: "gpt-6.1-sol" }), "openai-sampling-model");
    assert.equal(await run(override, { modelProvider: "codex-lb", model: "gpt-6.1-sol" }), "eligible");
    assert.equal(await run({ ...disabled, live_sample_rate: 0 }, { modelProvider: "codex-lb", model: "gpt-6.1-sol" }), null);
    await assert.rejects(run(null, { modelProvider: "codex-lb", model: "gpt-6.1-sol" }), /Prediction configuration unavailable/);
  });
  assert.equal(await run(disabled, { modelProvider: "codex-lb", model: "gpt-6.1-sol" }), null);
  assert.equal(await run(enabled, { modelProvider: "openai", model: "gpt-6.1-sol" }), "eligible");
  assert.equal(await run(enabled, { modelProvider: "codex-lb", model: "gpt-6.1-sol" }), "unsupported_provider");
});

test("imported capability calls preserve the provider-specific sampling model", async () => {
  for (const call of ["api.supports(", "(0,api.supports)("]) {
    const { source, applied } = patchSource(PREDICTION_CODE.replaceAll("supports(e.", call + "e."));
    assert.equal(applied.length, 1);
    const { run } = loadPredictionCode(source);
    const config = { is_enabled: true, prediction_model: "remote" };
    await withRegistry({ isNativePredictionModel: () => true, has: (id: string) => id === "confirmed" }, async () => {
      assert.equal(await run(config, { modelProvider: "confirmed" }), "eligible");
      assert.equal(await run(config, { modelProvider: "openai" }), "remote");
      assert.equal(await run(config, { modelProvider: "other" }), "unsupported_provider");
    });
  }
});

test("the predictions setting is offered while codex-lb offers predictions", async () => {
  const { P } = loadPredictionCode(patchSource(PREDICTION_CODE).source);
  const remote = (is_enabled: boolean) => new P({ getConfig: async () => ({ is_enabled }) });
  assert.equal(await remote(false).isEnabledByRemoteConfig(), false);
  assert.equal(await remote(true).isEnabledByRemoteConfig(), true);
  await withRegistry({ offers: () => true }, async () => {
    assert.equal(await remote(false).isEnabledByRemoteConfig(), true);
  });
  await withRegistry({ offers: () => false }, async () => {
    assert.equal(await remote(false).isEnabledByRemoteConfig(), false);
  });
});

test("features stay unchanged unless their check matches exactly once", () => {
  assert.equal(patchSource("function D(){}").skipped.length, 1);
  const duplicated = PREDICTION_CODE + ";" + PREDICTION_CODE.replace("async function FRe", "async function GRe");
  const result = patchSource(duplicated);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.source, duplicated);
  const partial = PREDICTION_CODE.replace("isEnabledByRemoteConfig", "isEnabled");
  assert.equal(patchSource(partial).source, partial);
});

test("custom providers are probed with the credentials Codex sends", () => {
  const config = parse([
    "[model_providers.codex-lb]",
    'base_url = "https://lb.example/backend-api/codex/"',
    'experimental_bearer_token = "secret"',
    'http_headers = { "X-Static" = "1" }',
    'env_http_headers = { "X-Env" = "LB_HEADER" }',
    'query_params = { "api-version" = "1" }',
    "[model_providers.keyed]",
    'base_url = "https://other.example/v1"',
    'env_key = "OTHER_KEY"',
    "[model_providers.nameonly]",
    'name = "No URL"',
  ].join("\n"));
  const providers = customProviders(config, { LB_HEADER: "env", OTHER_KEY: "other" });
  assert.deepEqual(providers, [
    {
      id: "codex-lb",
      baseUrl: "https://lb.example/backend-api/codex",
      query: { "api-version": "1" },
      headers: { "X-Static": "1", "X-Env": "env", Authorization: "Bearer secret" },
    },
    { id: "keyed", baseUrl: "https://other.example/v1", query: {}, headers: { Authorization: "Bearer other" } },
  ]);
  assert.equal(
    providerUrl(providers[0], "/codex-lb/usage", { since: "2026-11-07T00:00:00.000Z" }),
    "https://lb.example/backend-api/codex/codex-lb/usage?api-version=1&since=2026-11-07T00%3A00%3A00.000Z",
  );
  assert.deepEqual(customProviders({}, {}), []);
});

test("new threads use the active profile's provider, else the top-level one", () => {
  assert.equal(defaultProviderId(parse('model_provider = "codex-lb"')), "codex-lb");
  assert.equal(defaultProviderId(parse('model_provider = "codex-lb"\nprofile = "work"\n[profiles.work]\nmodel_provider = "other"')), "other");
  assert.equal(defaultProviderId(parse('profile = "work"\n[profiles.work]\nmodel = "gpt-6.1-sol"')), "openai");
  assert.equal(defaultProviderId({}), "openai");
});

function response(status: number, body?: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => {
      if (body === undefined) throw new SyntaxError("not json");
      return body;
    },
  };
}

test("requests wait while Codex loads its network policy", async () => {
  const blocked = new Error("net::ERR_BLOCKED_BY_CLIENT");
  let calls = 0;
  const signal = AbortSignal.timeout(10_000);
  const answer = await fetchWhenAllowed(async (url: string, init: any) => {
    assert.equal(url, "https://lb.example/usage");
    assert.equal(init.signal, signal);
    if (++calls === 1) throw blocked;
    return "allowed";
  }, "https://lb.example/usage", { signal });
  assert.equal(answer, "allowed");
  assert.equal(calls, 2);

  // A policy that never admits the request reports the block when time is up.
  await assert.rejects(
    fetchWhenAllowed(async () => { throw blocked; }, "https://lb.example/usage", { signal: AbortSignal.timeout(50) }),
    blocked,
  );

  calls = 0;
  const offline = new Error("net::ERR_NAME_NOT_RESOLVED");
  await assert.rejects(fetchWhenAllowed(async () => { calls++; throw offline; }, "https://lb.example/usage", { signal }), offline);
  assert.equal(calls, 1);
});

test("only providers that identify as codex-lb gain capabilities, per model", async () => {
  const document = {
    object: "codex_lb.capabilities",
    service: "codex-lb",
    capabilities: [{ id: "composer_predictions", models: ["gpt-6.1-sol", "gpt-6-astra"] }],
  };
  const answers = new Map<string, () => unknown>([
    ["https://lb.example/v1/codex-lb/capabilities", () => response(200, document)],
    ["https://lb.example/v1/models?client_version=1", () => response(200, { models: document.capabilities[0].models.map(slug => ({ slug })) })],
    ["https://other.example/v1/codex-lb/capabilities", () => response(404)],
  ]);
  const log = logger();
  const registry = createRegistry({
    clientVersion: "1",
    fetch: async (url: string) => answers.get(url)!(),
    readConfig: () => [
      "[model_providers.codex-lb]",
      'base_url = "https://lb.example/v1"',
      "[model_providers.other]",
      'base_url = "https://other.example/v1"',
    ].join("\n"),
    env: {},
    log,
  });

  await registry.refresh();
  assert.equal(registry.has("codex-lb", "composer_predictions", "gpt-6.1-sol"), true);
  assert.equal(registry.has("codex-lb", "composer_predictions", "anthropic/claude-opus-5-5"), false);
  assert.equal(registry.has("codex-lb", "unknown", "gpt-6.1-sol"), false);
  assert.equal(registry.has("other", "composer_predictions", "gpt-6.1-sol"), false);

  answers.set("https://lb.example/v1/codex-lb/capabilities", () => response(503));
  await registry.refresh();
  assert.equal(registry.has("codex-lb", "composer_predictions", "gpt-6.1-sol"), true);

  answers.set("https://lb.example/v1/codex-lb/capabilities", () => {
    throw new TypeError("fetch failed");
  });
  await registry.refresh();
  assert.equal(registry.has("codex-lb", "composer_predictions", "gpt-6.1-sol"), true);

  answers.set("https://lb.example/v1/codex-lb/capabilities", () =>
    response(200, { ...document, capabilities: [{ id: "composer_predictions", models: ["gpt-6-astra"] }] }),
  );
  await registry.refresh();
  assert.equal(registry.has("codex-lb", "composer_predictions", "gpt-6.1-sol"), false);
  assert.equal(registry.has("codex-lb", "composer_predictions", "gpt-6-astra"), true);

  answers.set("https://lb.example/v1/codex-lb/capabilities", () =>
    response(200, { ...document, capabilities: ["composer_predictions"] }),
  );
  await registry.refresh();
  assert.equal(registry.has("codex-lb", "composer_predictions", "gpt-6-astra"), false);

  answers.set("https://lb.example/v1/codex-lb/capabilities", () => response(200, { object: "list", data: [] }));
  await registry.refresh();
  assert.equal(registry.has("codex-lb", "composer_predictions", "gpt-6-astra"), false);
  assert.ok(log.entries.some((entry) => entry.includes("provider codex-lb: composer_predictions (gpt-6-astra, gpt-6.1-sol)")));
  assert.ok(log.entries.some((entry) => entry.includes("provider codex-lb: not codex-lb")));
});

test("the registry reports offered capabilities and notifies on changes", async () => {
  let models = ["gpt-6.1-sol"];
  const registry = createRegistry({
    clientVersion: "1",
    fetch: async (url: string) => url.includes("/models?") ? response(200, { models: models.map(slug => ({ slug })) }) : response(200, {
      object: "codex_lb.capabilities",
      service: "codex-lb",
      capabilities: [{ id: "composer_predictions", models }],
    }),
    readConfig: () => '[model_providers.codex-lb]\nbase_url = "https://lb.example/v1"',
    env: {},
    log: logger(),
  });
  let notified = 0;
  const unsubscribe = registry.subscribe(() => notified++);
  assert.equal(registry.offers("composer_predictions"), false);

  await registry.refresh();
  assert.equal(registry.offers("composer_predictions"), true);
  assert.equal(registry.offers("unknown"), false);
  assert.equal(notified, 1);

  await registry.refresh();
  assert.equal(notified, 1);

  models = [];
  await registry.refresh();
  assert.equal(registry.offers("composer_predictions"), false);
  assert.equal(notified, 2);

  unsubscribe();
  models = ["gpt-6-astra"];
  await registry.refresh();
  assert.equal(notified, 2);
});

test("each feature gate is discovered from the renderer chunks and kept for the current build", async () => {
  const root = mkdtempSync(join(tmpdir(), "codex-lb-gates-"));
  const assets = join(root, "webview", "assets");
  const settings = 'let p=make(()=>({queryKey:["cumberbatch-availability",a,b],queryFn:()=>{const x=1;return x}})),m=(0,s.i1)(i.u,(e,{get:t})=>{if(!t("search"===e?d.P:c.JW,"4290031608"))return null;let{data:a,isError:s}=t(p);return!0!==a||s?null:h});';
  const composer = 'h=(0,o.un)(c.u,({get:e})=>e(m.JW,"4290031608")&&(0,u.CN)(e,(0,l.W)().enabled)&&null!=s.appServices.cumberbatch),f=1;';
  const background = 'async function zN(e,t,n,a,s){let o=H.appServices?.cumberbatch;if(!(null==o||"failed"===n.status||null!=n.automationKind||(0,i.qP)(n.hostId)||!s()||!(0,ej.i)(e,"4290031608")||null!=a&&(0,tQ.k)(a)))try{}finally{}}';
  const write = (files: Record<string, string>) => {
    rmSync(assets, { recursive: true, force: true });
    mkdirSync(join(assets, "async"), { recursive: true });
    for (const [name, source] of Object.entries(files)) writeFileSync(join(assets, name), source);
  };
  const store = new Map<string, unknown>();
  const storage = {
    get: (key: string, fallback: unknown) => (store.has(key) ? store.get(key) : fallback),
    set: (key: string, value: unknown) => store.set(key, value),
  };
  const discover = (build: string, log = logger()) => discoverGates({ webviewRoot: join(root, "webview"), build, features: FEATURES, storage, log });
  try {
    const log = logger();
    write({
      "async/553834.a.js": settings,
      "async/16389.b.js": composer,
      "async/39017.c.js": "let unrelated=1;",
      "182735.d.js": background,
    });
    assert.deepEqual([...await discover("1", log)], [["composer_predictions", "4290031608"]]);
    assert.deepEqual(log.entries, []);

    // The same build reuses the stored gates without reading the chunks again.
    rmSync(assets, { recursive: true, force: true });
    assert.deepEqual([...await discover("1")], [["composer_predictions", "4290031608"]]);

    // A new build replaces the stored gates.
    const changed = logger();
    write({
      "async/553834.a.js": settings,
      "async/16389.b.js": composer.replace("4290031608", "1"),
      "182735.d.js": background,
    });
    assert.deepEqual([...await discover("2", changed)], []);
    assert.deepEqual(changed.entries, ["codex-lb: unsupported Codex build, cannot enable the Composer predictions interface"]);
    assert.deepEqual([...store.keys()], ["gates"]);

    write({
      "async/553834.a.js": settings,
      "async/386413.e.js": settings.replaceAll("d.P", "q.T"),
      "async/16389.b.js": composer,
      "182735.d.js": background,
    });
    assert.deepEqual([...await discover("3")], [["composer_predictions", "4290031608"]]);

    write({
      "async/553834.a.js": settings,
      "async/386413.e.js": settings.replace("4290031608", "2"),
      "async/16389.b.js": composer,
      "182735.d.js": background,
    });
    assert.deepEqual([...await discover("4")], []);

    write({ "async/16389.b.js": composer, "182735.d.js": background });
    assert.deepEqual([...await discover("5")], []);
    const direct = (code: string) => code.replace(/\(0,([$\w]+\.[\w$]+)\)/g, "$1");
    write({ "settings.js": settings, "composer.js": direct(composer), "background.js": direct(background) });
    assert.deepEqual([...await discover("6")], [["composer_predictions", "4290031608"]]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function featureClientPage() {
  const events: unknown[] = [];
  class Client {
    loadingStatus = "Ready";
    values = { gates: {} };
    getFeatureGate(name: string) {
      return { name, value: name === "on", details: { reason: "Network:Recognized" } };
    }
    checkGate(name: string) {
      return this.getFeatureGate(name).value;
    }
    getContext() {
      return { values: this.values };
    }
    $emt(event: unknown) {
      events.push(event);
    }
  }
  const client = new Client();
  const timers: Array<() => void> = [];
  const context = createContext({
    location: { href: "app://-/index.html" },
    __STATSIG__: { instances: { key: client }, firstInstance: client },
    setInterval: (callback: () => void) => timers.push(callback),
    clearInterval: () => {},
    console,
  });
  const configure = (args: object) =>
    JSON.parse(JSON.stringify(
      runInContext("(" + configureFeatureGates + ")(" + JSON.stringify({ key: "__gates", ...args }) + ")", context),
    ));
  return { client, Client, context, events, timers, configure };
}

test("feature gates are turned on in the page and restored when disabled", () => {
  const page = featureClientPage();
  const { client, events } = page;
  assert.deepEqual(page.configure({ owner: "a", gates: ["4290031608"] }), { status: "active", clients: 1, gates: ["4290031608"] });
  assert.equal(client.checkGate("4290031608"), true);
  assert.equal(client.getFeatureGate("4290031608").details.reason, "Network:Recognized");
  assert.equal(client.checkGate("other"), false);
  assert.equal(events.length, 1);

  page.configure({ owner: "a", gates: ["other"] });
  assert.equal(client.checkGate("4290031608"), false);
  assert.equal(client.checkGate("other"), true);
  assert.equal(events.length, 2);

  // A replaced feature client is patched and the old one restored.
  const replacement = new page.Client();
  runInContext("__STATSIG__", page.context).instances = { key: replacement };
  runInContext("__STATSIG__", page.context).firstInstance = replacement;
  page.timers[0]();
  assert.equal(replacement.checkGate("other"), true);
  assert.equal(Object.hasOwn(client, "getFeatureGate"), false);

  assert.deepEqual(page.configure({ owner: "a", gates: [] }), { status: "stopped" });
  assert.equal(Object.hasOwn(replacement, "getFeatureGate"), false);
  assert.equal(replacement.checkGate("other"), false);
  assert.equal(runInContext("globalThis.__gates", page.context), undefined);
});

test("a new tweak instance replaces the previous page override", () => {
  const page = featureClientPage();
  page.configure({ owner: "a", gates: ["x"] });
  page.configure({ owner: "b", gates: ["y"] });
  assert.equal(page.client.checkGate("x"), false);
  assert.equal(page.client.checkGate("y"), true);
  assert.equal(runInContext("globalThis.__gates.owner", page.context), "b");
  page.configure({ owner: "a", gates: [] });
  assert.equal(page.client.checkGate("y"), true);
  page.configure({ owner: "b", gates: [] });
  assert.equal(page.client.checkGate("y"), false);
});

test("the main-process chunk with a feature's code is patched once while it loads", async () => {
  const root = mkdtempSync(join(tmpdir(), "codex-lb-"));
  const original = (Module.prototype as any)._compile;
  delete (globalThis as any)[BUNDLE_STATE];
  try {
    const build = join(root, ".vite", "build");
    mkdirSync(build, { recursive: true });
    const chunk = join(build, "early-bootstrap-747-a.js");
    const other = join(build, "early-bootstrap-12-b.js");
    writeFileSync(chunk, PREDICTION_CODE + ";module.exports=run;");
    writeFileSync(other, "module.exports=1;");

    const log = logger();
    let applied = 0;
    installBundlePatch(log, build, () => applied++, {});
    assert.equal(require(other), 1);
    assert.notEqual((Module.prototype as any)._compile, original);
    assert.equal(applied, 0);
    const patched = require(chunk);
    assert.equal((Module.prototype as any)._compile, original);
    assert.equal(applied, 1);

    const registry = { isNativePredictionModel: () => true, has: () => true, offers: () => true };
    const config = { is_enabled: false, unsupported_models: [] };
    await withRegistry(registry, async () => {
      assert.equal(await patched(config, { modelProvider: "codex-lb" }), "eligible");
    });
    assert.ok(log.entries.some((entry) => entry.includes("Composer predictions available")));

    const restarted = logger();
    installBundlePatch(restarted, build, () => applied++, {});
    assert.equal((Module.prototype as any)._compile, original);
    assert.deepEqual(restarted.entries, []);
  } finally {
    (Module.prototype as any)._compile = original;
    delete (globalThis as any)[BUNDLE_STATE];
    rmSync(root, { recursive: true, force: true });
  }
});

test("a feature whose code is not in exactly one chunk stays unchanged", () => {
  const build = mkdtempSync(join(tmpdir(), "codex-lb-"));
  const original = (Module.prototype as any)._compile;
  delete (globalThis as any)[BUNDLE_STATE];
  try {
    writeFileSync(join(build, "early-bootstrap-1-a.js"), PREDICTION_CODE);
    writeFileSync(join(build, "early-bootstrap-2-b.js"), PREDICTION_CODE);
    const log = logger();
    installBundlePatch(log, build, () => assert.fail("nothing is applied"), {});
    assert.equal((Module.prototype as any)._compile, original);
    assert.deepEqual(log.entries, ["codex-lb: unsupported Codex build, Composer predictions stay limited to the OpenAI provider"]);
  } finally {
    delete (globalThis as any)[BUNDLE_STATE];
    rmSync(build, { recursive: true, force: true });
  }
});

test("enabling after the chunk loaded asks for a restart", () => {
  const build = realpathSync(mkdtempSync(join(tmpdir(), "codex-lb-")));
  delete (globalThis as any)[BUNDLE_STATE];
  try {
    const chunk = join(build, "early-bootstrap-747-a.js");
    writeFileSync(chunk, PREDICTION_CODE);
    const log = logger();
    const original = (Module.prototype as any)._compile;
    installBundlePatch(log, build, () => assert.fail("nothing is applied"), { [chunk]: {} });
    assert.equal((Module.prototype as any)._compile, original);
    assert.deepEqual(log.entries, ["codex-lb: restart Codex to enable Composer predictions"]);
  } finally {
    delete (globalThis as any)[BUNDLE_STATE];
    rmSync(build, { recursive: true, force: true });
  }
});

test("manual-only models never sample on completion or catch-up and inherit the parent's settings", async () => {
  const { run, P } = loadPredictionCode(patchSource(PREDICTION_CODE).source);
  const registry = createRegistry({
    clientVersion: "1",
    fetch: async (url: string) => url.includes("/models?") ? response(200, { models: [{ slug: "native" }] }) : response(200, {
      object: "codex_lb.capabilities", service: "codex-lb",
      capabilities: [{ id: "composer_predictions_manual", models: ["claude", "openrouter", "antigravity"] }],
    }),
    readConfig: () => '[model_providers.lb]\nbase_url = "https://lb.example/v1"\nexperimental_bearer_token = "private"',
    env: {}, log: logger(),
  });
  await registry.refresh();
  assert.deepEqual(registry.predictionModels(), [["lb", ["antigravity", "claude", "openrouter"]]]);
  const config = { is_enabled: false, prediction_model: "remote" };
  const samples: any[] = [];
  await withRegistry(registry, async () => {
    assert.equal(await new P({ getConfig: async () => config }).isEnabledByRemoteConfig(), true);
    for (const model of ["claude", "openrouter", "antigravity"]) {
      const thread = { model, modelProvider: "lb", sampleThread: (args: unknown) => samples.push(args) };
      for (const trigger of ["live", "catch_up"]) {
        assert.equal(await run(config, thread, trigger), "unsupported_provider");
      }
      assert.equal(await run({ ...config, unsupported_models: [model] }, thread, "manual"), "unsupported_model");
      assert.equal(await run(config, { ...thread, collaborationMode: { mode: "plan" } }, "manual"), "plan_mode");
      assert.equal(await run(config, { ...thread, modelProvider: "other" }, "manual"), "unsupported_provider");
      await run({ ...config, live_sample_rate: 0, catch_up_sample_rate: 0 }, thread, "manual");
    }
  });
  assert.equal(samples.length, 3);
  for (const args of samples) assert.deepEqual(args, {
    threadSource: "composer_predictions", turnTrigger: "composer_predictions",
    responsesapiClientMetadata: { prediction_source_thread_id: 1, prediction_source_turn_id: 2, prediction_trigger: "manual" },
  });
});

test("on demand includes native codex-lb models and leaves built-in predictions alone", async () => {
  const { run } = loadPredictionCode(patchSource(PREDICTION_CODE).source);
  const config = { is_enabled: true };
  const thread = { modelProvider: "lb", model: "native" };
  const registry = { automatic: false, isNativePredictionModel: () => true, has: (id: string, cap: string) => id === "lb" && cap === "composer_predictions" };
  await withRegistry(registry, async () => {
    for (const trigger of ["live", "catch_up"]) {
      assert.equal(await run(config, thread, trigger), "unsupported_provider");
      assert.equal(await run(config, { modelProvider: "openai" }, trigger), "eligible");
    }
    assert.equal(await run(config, thread, "manual"), "eligible");
    assert.equal(await run(config, { modelProvider: "openai" }, "manual"), "unsupported_provider");
    registry.automatic = true;
    const args = await run(config, { ...thread, sampleThread: (p: unknown) => p });
    assert.equal(args.disableMcp, true);
    assert.equal(args.effort, 6);
  });
});

test("manual grants follow the union on every refresh, including older servers and empty lists", async () => {
  const { run } = loadPredictionCode(patchSource(PREDICTION_CODE).source);
  let manual: string[] | undefined;
  const registry = createRegistry({
    clientVersion: "1",
    fetch: async (url: string) => url.includes("/models?") ? response(200, { models: [{ slug: "native" }] }) : response(200, {
      object: "codex_lb.capabilities", service: "codex-lb",
      capabilities: [
        { id: "composer_predictions", models: ["native"] },
        { id: "usage", models: ["routed", "unrelated"] },
        ...(manual ? [{ id: "composer_predictions_manual", models: manual }] : []),
      ],
    }),
    readConfig: () => '[model_providers.lb]\nbase_url = "https://lb.example/v1"',
    env: {}, log: logger(),
  });
  const request = (model: string, trigger = "manual") => run({ is_enabled: false }, { modelProvider: "lb", model }, trigger);
  await withRegistry(registry, async () => {
    for (manual of [undefined, [], ["native", "routed"], [], ["routed"], undefined]) {
      await registry.refresh();
      const grantsRouted = manual?.includes("routed");
      assert.deepEqual(registry.predictionModels(), [["lb", grantsRouted ? ["native", "routed"] : ["native"]]]);
      assert.equal(await request("native"), "eligible");
      assert.equal(await request("native", "live"), "eligible");
      assert.equal(await request("routed"), grantsRouted ? "eligible" : "unsupported_provider");
      assert.equal(await request("routed", "live"), "unsupported_provider");
      assert.equal(await request("unrelated"), "unsupported_provider");
    }
  });
});

test("a failed refresh cannot transfer manual eligibility to a different API key", async () => {
  const env = { LB_KEY: "first" };
  let online = true;
  const registry = createRegistry({
    clientVersion: "1",
    fetch: async () => online ? response(200, {
      object: "codex_lb.capabilities", service: "codex-lb",
      capabilities: [{ id: "composer_predictions_manual", models: ["routed"] }],
    }) : response(503),
    readConfig: () => '[model_providers.lb]\nbase_url = "https://lb.example/v1"\nenv_key = "LB_KEY"',
    env, log: logger(),
  });
  await registry.refresh();
  online = false;
  await registry.refresh();
  assert.deepEqual(registry.predictionModels(), [["lb", ["routed"]]]);
  env.LB_KEY = "second";
  await registry.refresh();
  assert.deepEqual(registry.predictionModels(), []);
  assert.equal(registry.has("lb", "composer_predictions_manual", "routed"), false);
});

test("operator lists control all triggers, while the serving model controls sampling settings across redirects", async () => {
  const { run } = loadPredictionCode(patchSource(PREDICTION_CODE).source);
  const automatic = ["gpt-redirect", "anthropic/claude", "openrouter/model", "antigravity/model", "gpt-native"];
  const manual = ["gpt-manual"];
  const off = ["gpt-off", "anthropic/off"];
  const catalog = [...automatic, ...manual, ...off].map(slug =>
    slug === "gpt-native" || manual.includes(slug) ? { slug } : { slug, model_provider: "codex-lb" });
  let online = true;
  const log = logger();
  const requests: string[] = [];
  const registry = createRegistry({
    clientVersion: "26.1218.42203",
    fetch: async (url: string, init: any) => {
      requests.push(url + " " + init.headers.Authorization);
      if (url.includes("/models?")) return online ? response(200, { models: catalog }) : response(503);
      return response(200, {
        object: "codex_lb.capabilities", service: "codex-lb",
        capabilities: [
          { id: "composer_predictions", models: automatic },
          { id: "composer_predictions_manual", models: manual },
        ],
      });
    },
    readConfig: () => '[model_providers.lb]\nbase_url = "https://lb.example/v1"\nenv_key = "KEY"\nquery_params = { region = "eu" }',
    env: { KEY: "mock" }, log,
  });
  const samples: any[] = [];
  const request = (model: string, trigger: string) => run({ is_enabled: true }, {
    modelProvider: "lb", model, sampleThread: (args: object) => samples.push(args),
  }, trigger);
  await registry.refresh();
  assert.deepEqual(requests, [
    "https://lb.example/v1/codex-lb/capabilities?region=eu Bearer mock",
    "https://lb.example/v1/models?region=eu&client_version=26.1218.42203 Bearer mock",
  ]);
  assert.deepEqual(registry.predictionModels(), [["lb", [...automatic, ...manual].sort()]]);
  await withRegistry(registry, async () => {
    for (const trigger of ["live", "catch_up", "manual"]) {
      for (const model of [...automatic, ...manual, ...off]) {
        samples.length = 0;
        await request(model, trigger);
        if (off.includes(model) || (manual.includes(model) && trigger !== "manual")) {
          assert.equal(samples.length, 0, model + " " + trigger);
          continue;
        }
        const overrides = model === "gpt-native" && trigger !== "manual" ? { effort: 6, disableMcp: true } : {};
        assert.deepEqual(samples, [{
          ...overrides, threadSource: "composer_predictions", turnTrigger: "composer_predictions",
          responsesapiClientMetadata: { prediction_source_thread_id: 1, prediction_source_turn_id: 2, prediction_trigger: trigger },
        }], model + " " + trigger);
      }
    }
    // A redirect can change without altering either eligibility list.
    catalog[0] = { slug: "gpt-redirect" };
    await registry.refresh();
    await request("gpt-redirect", "live");
    assert.equal(samples.at(-1).disableMcp, true);
    online = false;
    await registry.refresh();
    samples.length = 0;
    await request("gpt-redirect", "live");
    assert.equal(samples.length, 1);
    assert.equal("disableMcp" in samples[0], false);
    assert.equal("effort" in samples[0], false);
    assert.ok(log.entries.some(entry => entry.includes("inheriting parent settings")));
  });
});
