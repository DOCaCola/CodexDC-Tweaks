import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { createPreferences, importProjectColors } = require("../tweaks/project-manager/preferences.js");
const tweak = require("../tweaks/project-manager/index.js");
const key = JSON.stringify(["local", "folder-id"]);

function diskStore(data: Record<string, unknown> = {}) {
  let flushed = 0;
  return {
    data,
    get: (name: string, fallback?: unknown) => data[name] ?? fallback,
    set: (name: string, value: unknown) => { data[name] = value; },
    flush() { flushed++; },
    flushed: () => flushed,
  };
}

test("Project Colors settings are imported once and their file is discarded", async () => {
  const dir = mkdtempSync(join(tmpdir(), "project-manager-"));
  const file = join(dir, "local.project-colors.json");
  try {
    writeFileSync(file, JSON.stringify({ projectColors: { [key]: "#1256ab" }, tintBackgrounds: false }));
    const disk = diskStore();
    assert.equal(importProjectColors(disk, file), true);
    assert.deepEqual(disk.data, { projectColors: { [key]: "#1256ab" }, tintBackgrounds: false });
    assert.equal(disk.flushed(), 1, "The new file is written before the old one goes");
    assert.equal(existsSync(file), false);
    assert.equal(importProjectColors(disk, file), false);

    writeFileSync(file, JSON.stringify({ projectColors: { [key]: "red" }, tintBackgrounds: true }));
    importProjectColors(disk, file);
    assert.deepEqual(disk.data, { projectColors: { [key]: "#1256ab" }, tintBackgrounds: false }, "Newer choices win");
    assert.equal(existsSync(file), false);

    writeFileSync(file, "{ broken");
    assert.throws(() => importProjectColors(diskStore(), file));
    assert.equal(existsSync(file), true, "An unreadable file is kept");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a fresh renderer paints a linked folder from the disk store", async () => {
  const store = createPreferences(diskStore({ projectColors: { [key]: "#1256ab" }, tintBackgrounds: false }));
  const dom = new JSDOM('<aside data-app-action-sidebar-scroll><div data-sidebar-project-kind="local" data-sidebar-project-container-id="project:folder-id"><div data-app-action-sidebar-project-id="cloud-id" data-app-action-sidebar-project-row></div></div></aside>', { pretendToBeVisual: true });
  const savedDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: dom.window.document, configurable: true });
  let unsubscribed = false;
  try {
    await tweak.start({
      process: "renderer",
      ipc: {
        on: () => () => { unsubscribed = true; },
        invoke: (channel: string) => {
          assert.equal(channel, "load");
          return Promise.resolve(store.load());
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

test("per-project edits from separate windows merge", () => {
  const store = createPreferences(diskStore());
  const other = JSON.stringify(["local", "other"]);
  store.edit({ key: other, color: "auto" });
  assert.deepEqual(store.edit({ key, color: "blue" }).projectColors, { [key]: "blue", [other]: "auto" });
  store.edit({ key, color: "none" });
  store.edit({ key: other, color: "none" });
  const state = store.edit({ tintBackgrounds: false });
  assert.deepEqual(state.projectColors, {});
  assert.equal(state.tintBackgrounds, false);
  assert.throws(() => store.edit({ key, color: "url(x)" }), /Invalid project color/);
});

test("hiding is manual by default, and unhiding remembers when it happened", () => {
  const store = createPreferences(diskStore());
  const initial = store.load();
  assert.equal(initial.autoHide, false);
  assert.equal(initial.autoHideDays, 14);
  assert.deepEqual(store.edit({ hide: { id: "one", label: "One" } }).hiddenProjects, { one: "One" });
  const before = Date.now();
  const shown = store.edit({ show: { id: "one" } });
  assert.deepEqual(shown.hiddenProjects, {});
  assert.ok(shown.shownProjects.one >= before);
  assert.equal(store.edit({ hide: { id: "one", label: "One" } }).hiddenProjects.one, "One");
  assert.equal(store.edit({ autoHide: true }).autoHide, true);
  assert.equal(store.edit({ autoHideDays: 30 }).autoHideDays, 30);
  for (const days of [0, 1.5, "14", 4000]) assert.throws(() => store.edit({ autoHideDays: days }), /Invalid number of days/);
});

test("chat icons are emojis that can be set and cleared per chat", () => {
  const store = createPreferences(diskStore());
  assert.deepEqual(store.load().chatIcons, {});
  store.edit({ chatIcon: { chat: "local:one", emoji: "👩‍💻" } });
  assert.deepEqual(store.edit({ chatIcon: { chat: "local:two", emoji: "❤️" } }).chatIcons, { "local:one": "👩‍💻", "local:two": "❤️" });
  assert.deepEqual(store.edit({ chatIcon: { chat: "local:one", emoji: null } }).chatIcons, { "local:two": "❤️" });
  for (const emoji of ["", "text", '"; color: red', 1, undefined]) {
    assert.throws(() => store.edit({ chatIcon: { chat: "local:one", emoji } }), /Invalid chat icon/);
  }
  assert.throws(() => store.edit({ chatIcon: { chat: "", emoji: "🚀" } }), /Invalid chat/);
});
