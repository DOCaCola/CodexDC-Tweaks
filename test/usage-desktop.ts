import assert from "node:assert/strict";
import { createContext, SourceTextModule } from "node:vm";
import { normalize } from "node:path";
import { extractFile, listPackage } from "@electron/asar";

// Only run against a trusted local Desktop release. Evaluate the Rspack module
// tables, then load the graph and query libraries without starting the app.
export async function desktopRuntime(archive: string) {
  const read = (file: string) => extractFile(archive, normalize(file)).toString();
  const context = createContext({ console, queueMicrotask });
  const factories: Record<string, Function> = {};
  const html = read("webview/index.html");
  const runtimeIds = [...html.matchAll(/src="\/(assets\/(\d+)\.[^"]+\.js)"/g)]
    .filter(([, file]) => read("webview/" + file).includes(" as __webpack_require__}"));
  assert.equal(runtimeIds.length, 1, "Expected one Desktop runtime entry");

  for (const entry of listPackage(archive)) {
    const file = entry.replaceAll("\\", "/");
    if (!file.startsWith("/webview/assets/") || !file.endsWith(".js")) continue;
    const source = read(file.slice(1));
    if (!/createSignalReadTracker|stopEffectsAndRetire|\.windowMinutes===|usage-settings|reserve_enabled/.test(source)) continue;
    if (!source.includes("export const __webpack_modules__")) continue;
    const chunk = new SourceTextModule(source, { context, identifier: file });
    await chunk.link((name) => { throw new Error("Unexpected Desktop chunk import: " + name); });
    await chunk.evaluate();
    Object.assign(factories, chunk.namespace.__webpack_modules__);
  }
  const modules = Object.entries(factories).map(([id, factory]) => [id, String(factory)] as const);
  function unique(...markers: string[]) {
    const matches = modules.filter(([, source]) => markers.every(marker => source.includes(marker)));
    assert.equal(matches.length, 1, "Expected one Desktop module containing " + markers.join(", "));
    return matches[0];
  }
  const cache = new Map<string, Record<string, any>>();
  function load(id: string) {
    if (cache.has(id)) return cache.get(id)!;
    const exports = {};
    cache.set(id, exports);
    factories[id]({ exports }, exports, load);
    return exports as Record<string, any>;
  }
  load.j = runtimeIds[0][2];
  load.d = (target: object, getters: Record<string, () => unknown>, values: object) => {
    for (const [name, get] of Object.entries(getters)) Object.defineProperty(target, name, { get, enumerable: true });
    Object.assign(target, values);
  };
  const [queryId, querySource] = unique("createSubscriberSignal", "createSignalReadTracker", "getMetadata");
  const [graphId] = unique("stopEffectsAndRetire", "derived$(", "scopeKey");
  const createGraph = Object.values(load(graphId)).find(fn => String(fn).includes("scopeKey") && !String(fn).startsWith("class"));
  assert.ok(createGraph, "Missing Desktop graph factory");
  const queryExports = load(queryId);
  const api = Object.values(queryExports).find(value => typeof value?.createSnapshot === "function");
  assert.ok(api, "Missing Desktop query API");
  return { modules, queryId, querySource, queryExports, api, graph: createGraph({ scopeKey: "AppScope" }) };
}
