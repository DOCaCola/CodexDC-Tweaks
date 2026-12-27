// Exercise installed bundles without starting Desktop. With a CLI path, also test against a loopback mock.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { runInNewContext, Script } from "node:vm";
import test from "node:test";
import { extractFile, listPackage } from "@electron/asar";
import { QueryClient } from "@tanstack/query-core";
import { mockPredictionServer, routed } from "./prediction-wire.js";

const require = createRequire(import.meta.url);
const { FEATURES, patchSource } = require("../tweaks/codex-lb/features.js");
const { predictionBindings } = require("../tweaks/codex-lb/prediction-native.js");
const resources = process.argv[2] ?? join(homedir(), "Applications/CodexDC.app/Contents/Resources");
function* assets(archive: string, extension = ".js") {
  const path = join(resources, archive + ".asar");
  for (const file of listPackage(path)) {
    if (file.endsWith(extension)) yield extractFile(path, file.slice(1));
  }
}

test("the installed theme provides hover, pressed and focus colors for Predict", () => {
  const states = [
    ".enabled\\:hover\\:bg-primary-ghost-hover:enabled:hover",
    ".enabled\\:active\\:bg-primary-ghost-active:enabled:active",
    ".focus-visible\\:bg-primary-ghost-hover:focus-visible",
  ];
  for (const css of assets("webview", ".css")) {
    if (states.every(rule => css.includes(rule + "{background-color:"))) return;
  }
  assert.fail("Desktop composer button state styles changed");
});

test("all renderer call sites agree and prediction bindings resolve uniquely", async () => {
  const factories: Record<string, Function> = {};
  const sites: Set<string>[] = FEATURES[0].gate.patterns.map(() => new Set());
  for (const bytes of assets("webview")) {
    if (bytes.includes("cumberbatch")) {
      const source = bytes.toString();
      FEATURES[0].gate.patterns.forEach((pattern: RegExp, index: number) => {
        for (const match of source.matchAll(pattern)) sites[index].add(match.groups!.gate);
      });
    }
    if (!["cumberbatch-has-accepted-prediction", "readCachedUserMessagePrediction", "resolveSubscriberSignal:", "transactionEventPlugin", "composer.slashCommands.dialogTitle", "clearReplacementRange", "releaseOnHide:"]
      .some(marker => bytes.includes(marker))) continue;
    const source = bytes.toString();
    const prefix = "export const __webpack_modules__=";
    const start = source.indexOf(prefix);
    assert.ok(start >= 0);
    // Evaluate the table of functions only. Never boot the chunk.
    Object.assign(factories, runInNewContext(source.slice(start + prefix.length).replace(/^/, "const table=") + "\ntable", { Event, CustomEvent }));
  }
  assert.ok(sites.every(site => site.size === 1));
  assert.equal(new Set(sites.flatMap(site => [...site])).size, 1);
  const bindings = predictionBindings(factories);
  assert.equal(bindings.services[1], "appServices");
  assert.equal(bindings.turnKeys[0], bindings.turnDetails[0]);
  assert.notEqual(bindings.turnKeys[1], bindings.turnDetails[1]);
  assert.ok(Object.values(factories).some(factory => String(factory).includes("releaseOnHide:") && String(factory).includes("TriggerDecorator")));
  const [id, field] = bindings.onTransaction;
  const exports: Record<string, any> = {};
  const registry = Object.assign(() => ({ h: class { getState(state: object) { return state; } } }), {
    d: (_: object, _getters: object, values: object) => Object.assign(exports, values),
  });
  factories[id]({}, exports, registry);
  const eventTarget = new EventTarget();
  const changes: boolean[] = [];
  const stop = exports[field]({ state: { eventTarget } }, (changed: boolean) => changes.push(changed));
  const dispatch = () => eventTarget.dispatchEvent(new CustomEvent("prosemirrorDispatchTransaction", { detail: true }));
  dispatch();
  stop();
  dispatch();
  assert.deepEqual(changes, [true]);
  // Run Desktop's own action path with a mock selection, without starting
  // a prediction. A slash action must see an already cleared query.
  const actions = Object.values(factories).filter(factory =>
    String(factory).includes("clearReplacementRange") && String(factory).includes('case"query-completion"'));
  assert.equal(actions.length, 1);
  const actionExports: Record<string, Function> = {};
  actions[0]({}, actionExports, { d: (_: object, getters: object, values: object) => Object.assign(actionExports, getters, values) });
  const [select] = Object.values(actionExports);
  let draft = "/pre";
  let invoked = false;
  await select({ type: "action", run: () => { assert.equal(draft, ""); invoked = true; } },
    { replacementRange: { from: 0, to: draft.length } },
    { clearReplacementRange: ({ from, to }: any) => { draft = draft.slice(0, from) + draft.slice(to); } });
  assert.equal(invoked, true);
  assert.notEqual(bindings.enabled[1], bindings.target[1]);
  assert.notEqual(bindings.target[1], bindings.dismissed[1]);
});

function desktopController() {
  const chunks = [...assets("app")].filter(b => b.includes("Prediction configuration unavailable"));
  const matches = chunks.map(chunk => patchSource(chunk.toString())).filter(p => p.applied.length);
  assert.equal(matches.length, 1);
  const source = matches[0].source;
  new Script(source);
  const method = source.match(/request\([$\w]+,[$\w]+\)\{if\(([$\w]+)\.([$\w]+)\([$\w]+\.hostId\)\|\|!this\.settings\.getEffective\(([$\w]+)\.key\)[^}]*\}[\s\S]{1,700}?(?=getDebugLog\(\))/);
  assert.ok(method, "Desktop prediction request method changed");
  const Controller = runInNewContext("(class {" + method[0] + "})", {
    [method[1]]: { [method[2]]: () => false }, [method[3]]: { key: "enabled" },
  });
  return { controller: new Controller(), source };
}

test("installed controller retries on explicit request, deduplicates clicks and retains its master switch", async () => {
  const { controller } = desktopController();
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  let enabled = false;
  const calls: string[] = [];
  controller.settings = { getEffective: () => enabled };
  controller.queries = client;
  controller.runPrediction = async ({ generationTrigger }: any) => {
    calls.push(generationTrigger);
    return generationTrigger === "manual" ? "suggestion" : null;
  };
  const target = { hostId: "local", threadId: "chat", latestTurnId: "turn", generationTrigger: "manual" };
  assert.equal(await controller.request(target), null);
  assert.equal(calls.length, 0);
  enabled = true;
  await controller.request({ ...target, generationTrigger: "live" });
  await controller.request({ ...target, generationTrigger: "catch_up" });
  assert.deepEqual(await Promise.all([controller.request(target), controller.request(target)]), ["suggestion", "suggestion"]);
  assert.equal(await controller.request(target), "suggestion");
  assert.deepEqual(calls, ["live", "manual", "manual"]);
  await controller.request({ ...target, latestTurnId: "next" });
  assert.equal(client.getQueryCache().findAll({ queryKey: ["local", "chat", "turn"] }).length, 0);
  client.clear();
});

function samplingMethod(source: string, registry: object, suppress: () => boolean) {
  const start = source.indexOf("async runPrediction({hostId:");
  const method = source.slice(start, source.indexOf("}class ", start));
  assert.ok(method.endsWith("}}"));
  const environment: Record<string | symbol, any> = { performance, AbortController };
  // Supply only dependencies of the isolated method. The real network and app
  // services are never initialized.
  const alias = (pattern: RegExp) => {
    const found = method.match(pattern);
    assert.ok(found, String(pattern));
    return found[1];
  };
  const helper = alias(/await ([$\w]+)\.[$\w]+\(this\.getConfig/);
  environment[helper] = { [alias(/await [$\w]+\.([$\w]+)\(this\.getConfig/)]: (value: any) => value };
  const versionCheck = alias(/if\(!([$\w.]+)\([$\w]+\.appServerVersion,"threadSample"/);
  const [module, field] = versionCheck.split(".");
  environment[module] = field ? { [field]: () => true } : () => true;
  const prompt = method.match(/prompt:([$\w]+)\.([$\w]+)\([$\w]+\),promptVersion:/);
  if (prompt) environment[prompt[1]][prompt[2]] = (config: any) => config.prompt_with_schema;
  environment[alias(/([$\w]+)\.parse\(JSON\.parse/)] = { parse: (value: any) => value };
  environment[alias(/([$\w]+)\.safeParse\(this\.getSafetyPolicy/)] = {
    safeParse: () => ({ success: true, data: { ubl: ["suppress"] } }),
  };
  environment[alias(/let [$\w]+=([$\w]+)\.safeParse\([$\w]+\);if\([$\w]+\.success\)for/)] = {
    safeParse: () => ({ success: true, data: { prompt: { check: { outputs: [{ results: [{ labels: suppress() ? ["suppress"] : [] }] }] } } } }),
  };
  environment[Symbol.for("codexdc.codex-lb.capabilities.v2")] = registry;
  return runInNewContext("({" + method + "}).runPrediction", environment);
}

test("Desktop's actual sampling call inherits the routed thread and preserves its safety decision", async () => {
  const { source } = desktopController();
  const samples: any[] = [];
  let suppressed = false;
  const registry = {
    offers: (cap: string) => cap === "composer_predictions_manual",
    has: (provider: string, cap: string, model: string) => provider === "lb" && cap === "composer_predictions_manual" && model === "claude",
  };
  const client = {
    hostConfig: { kind: "local" },
    registerInternalNotificationHandler: () => () => {},
    resumeThread: async () => ({ modelProvider: "lb", model: "claude", reasoningEffort: "high" }),
    sampleThread: async (args: object) => {
      samples.push(args);
      return { text: JSON.stringify({ suggestion: "Continue" }) };
    },
  };
  const controller = {
    connections: { getConnection: () => client },
    getConfig: async () => ({ is_enabled: false, prediction_model: "other", prediction_reasoning_effort: "low",
      prompt_with_schema: "test prompt", live_sample_rate: 1, catch_up_sample_rate: 1 }),
    logger: () => ({ info() {} }),
    shouldInterruptOnCancel: () => false,
    moderationMetadataBySourceTurn: new Map([[JSON.stringify(["local", "chat", "turn"]), [{}]]]),
    getSafetyPolicy: () => ({}),
  };
  const run = samplingMethod(source, registry, () => suppressed).bind(controller);
  const target = { hostId: "local", threadId: "chat", latestTurnId: "turn" };
  const sample = (generationTrigger: string) => run({ ...target, generationTrigger }, new AbortController().signal);
  for (const trigger of ["live", "catch_up"]) assert.equal(await sample(trigger), null);
  assert.equal(samples.length, 0);
  const suggestion = await sample("manual");
  assert.equal(suggestion.text, "Continue");
  assert.equal(suggestion.reasoningEffort, "high");
  assert.equal(suggestion.model, "claude");
  assert.deepEqual(structuredClone(samples[0]), {
    threadId: "chat", expectedTurnId: "turn", prompt: "test prompt",
    threadSource: "composer_predictions", turnTrigger: "composer_predictions",
    responsesapiClientMetadata: { prediction_source_thread_id: "chat", prediction_source_turn_id: "turn", prediction_trigger: "manual" },
  });
  suppressed = true;
  assert.equal(await sample("manual"), null);
});

const cli = process.argv[3];
if (cli) test("patched Desktop → CLI → mock response.create preserves the prediction contract", { timeout: 45_000 }, async t => {
  const server = await mockPredictionServer(t, cli);
  const { createRegistry } = require("../tweaks/codex-lb/index.js").__test;
  const registry = createRegistry({ fetch, clientVersion: "26.1218.42203", readConfig: () => server.config, env: {}, log: { info() {}, warn: assert.fail } });
  await registry.refresh();
  assert.deepEqual(registry.predictionModels(), [["lb", [...routed, "native-test", "native-manual"].sort()]]);
  const { controller, source } = desktopController();
  let model: string;
  const samples: any[] = [];
  const client = {
    hostConfig: { kind: "local" },
    registerInternalNotificationHandler: () => () => {},
    resumeThread: async () => ({ modelProvider: "lb", model, reasoningEffort: "high" }),
    sampleThread(args: object) {
      samples.push(args);
      return server.sampleThread(args);
    },
  };
  Object.assign(controller, {
    connections: { getConnection: () => client },
    settings: { getEffective: () => true },
    // Even if a future Desktop changes its defaults, paid calls must not retry.
    queries: new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: 2, retryDelay: 1 } } }),
    runPrediction: samplingMethod(source, registry, () => false),
    getConfig: async () => ({ is_enabled: false, prediction_model: "other", prediction_reasoning_effort: "low",
      prompt_with_schema: "test prompt", live_sample_rate: 1, catch_up_sample_rate: 1 }),
    logger: () => ({ info() {} }),
    shouldInterruptOnCancel: () => false,
    moderationMetadataBySourceTurn: new Map(),
    getSafetyPolicy: () => ({}),
  });
  t.after(() => controller.queries.clear());
  const request = (target: object, generationTrigger: string) => controller.request({ ...target, generationTrigger });
  async function checkSample(trigger: string, inherit: boolean) {
    server.frames.length = 0;
    const target = await server.parent(model);
    samples.length = 0;
    const answer = await request(target, trigger);
    assert.equal(samples.length, 1);
    const [args] = samples;
    assert.equal("model" in args, false);
    assert.equal("toolChoice" in args, false);
    assert.equal(answer.text, "Continue");
    assert.equal(answer.reasoningEffort, inherit ? "high" : "low");
    assert.equal(server.frames.length, 2, "expected exactly one parent and one generation");
    const [parent, fork] = server.frames;
    assert.equal(fork.type, "response.create");
    const metadata = JSON.parse(fork.client_metadata["x-codex-turn-metadata"]);
    assert.equal(metadata.thread_source, "composer_predictions");
    assert.equal(metadata.prediction_trigger, trigger);
    assert.equal(metadata.forked_from_thread_id, target.threadId);
    assert.equal(metadata.prediction_source_thread_id, target.threadId);
    assert.equal(metadata.prediction_source_turn_id, target.latestTurnId);
    assert.notEqual(metadata.thread_id, target.threadId);
    assert.equal(parent.model, model);
    assert.equal(parent.reasoning.effort, "high");
    assert.match(JSON.stringify(parent.tools), /mock_lookup/);
    assert.ok(parent.tool_choice);
    assert.ok(parent.prompt_cache_key);
    for (const field of ["model", "tool_choice", "prompt_cache_key"]) {
      assert.deepEqual(fork[field], parent[field], model + " changed " + field);
    }
    if (inherit) {
      assert.equal("effort" in args, false);
      assert.equal("disableMcp" in args, false);
      assert.deepEqual(fork.reasoning, parent.reasoning);
      assert.deepEqual(fork.tools, parent.tools);
      const updates = (frame: any) => frame.input.filter((item: any) => item.type === "configuration_update");
      assert.deepEqual(updates(fork), updates(parent));
    } else {
      assert.equal(args.effort, "low");
      assert.equal(args.disableMcp, true);
      // This CLI sends a native effort change as an input item, keeping
      // top-level reasoning stable. MCP suppression is a thread/sample option.
      assert.deepEqual(fork.input.at(-1), { type: "configuration_update", reasoning: { effort: "low" } });
    }
  }
  for (model of routed) {
    for (const trigger of ["live", "catch_up", "manual"]) await checkSample(trigger, true);
  }
  model = "native-test";
  await checkSample("live", false);
  await checkSample("catch_up", false);
  for (model of ["native-off", "native-manual", "native-test"]) {
    registry.automatic = model !== "native-test";
    // Use independent turns so live cannot mask catch-up through the query cache.
    for (const trigger of ["live", "catch_up", "manual"]) {
      if (trigger === "manual" && model !== "native-off") {
        await checkSample(trigger, true);
      } else {
        server.frames.length = 0;
        assert.equal(await request(await server.parent(model), trigger), null);
        assert.equal(server.frames.length, 1, model + " unexpectedly sampled on " + trigger);
      }
    }
  }
  model = routed[0];
  registry.automatic = true;
  for (const trigger of ["manual", "live"]) {
    server.frames.length = 0;
    const target = await server.parent(model);
    server.failNextSample();
    await assert.rejects(request(target, trigger), /Prediction request failed/);
    assert.equal(server.frames.length, 2, "failed prediction was retried");
  }
});
