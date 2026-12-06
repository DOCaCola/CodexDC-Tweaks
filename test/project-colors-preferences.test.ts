import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { createPreferences } = require("../tweaks/project-colors/preferences.js");
const tweak = require("../tweaks/project-colors/index.js");
const key = JSON.stringify(["local", "folder-id"]);

function diskStore(data: Record<string, unknown> = {}) {
  return {
    data,
    get: (name: string, fallback?: unknown) => data[name] ?? fallback,
    set: (name: string, value: unknown) => { data[name] = value; },
  };
}

test("a fresh renderer with no local settings paints a linked folder from the migrated disk store", async () => {
  const disk = diskStore();
  createPreferences(disk).load({ projectColors: { [key]: "#1256ab" }, tintBackgrounds: false });
  const reopened = createPreferences(diskStore(JSON.parse(JSON.stringify(disk.data))));
  const dom = new JSDOM('<aside data-app-action-sidebar-scroll><div data-sidebar-project-kind="local" data-sidebar-project-container-id="project:folder-id"><div data-app-action-sidebar-project-id="cloud-id" data-app-action-sidebar-project-row></div></div></aside>', { pretendToBeVisual: true });
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
  let unsubscribed = false;
  try {
    await tweak.start({
      process: "renderer", storage: diskStore(),
      ipc: {
        on: () => () => { unsubscribed = true; },
        invoke: (channel: string, legacy: unknown) => {
          assert.equal(channel, "load");
          return Promise.resolve(reopened.load(legacy));
        },
      },
      settings: { register: () => ({ unregister() {} }) },
    });
    await new Promise(resolve => dom.window.requestAnimationFrame(resolve));
    const folder = dom.window.document.querySelector<HTMLElement>("[data-sidebar-project-kind]")!;
    assert.equal(folder.getAttribute("data-codexdc-project-color"), "custom");
    assert.equal(folder.style.getPropertyValue("--codexdc-project-accent"), "#1256ab");
    assert.equal(folder.hasAttribute("data-codexdc-project-tint"), false);
  } finally {
    tweak.stop();
    if (savedDocument) Object.defineProperty(globalThis, "document", savedDocument);
    else Reflect.deleteProperty(globalThis, "document");
    dom.window.close();
  }
  assert.equal(unsubscribed, true);
});

test("per-project edits from separate windows merge and removed colors stay removed after migration", () => {
  const main = createPreferences(diskStore());
  const other = JSON.stringify(["local", "other"]);
  const stale = { projectColors: { [key]: "red" }, tintBackgrounds: true };
  main.load({});
  main.load(stale);
  main.edit({ key: other, color: "auto" });
  assert.deepEqual(main.edit({ key, color: "blue" }).projectColors, { [key]: "blue", [other]: "auto" });
  main.edit({ key, color: "none" });
  main.edit({ key: other, color: "none" });
  main.edit({ tintBackgrounds: false });
  const state = main.load(stale);
  assert.deepEqual(state.projectColors, {});
  assert.equal(state.tintBackgrounds, false);
});
