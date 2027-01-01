import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { createProjectManager, automaticColor } = require("../tweaks/project-manager/index.js").__test;
const { createPreferences } = require("../tweaks/project-manager/preferences.js");
const colorAttr = "data-codexdc-project-color";
const titleAttr = "data-codexdc-project-color-header";
const key = (id: string, kind = "local") => JSON.stringify([kind, id]);

function project(doc: Document, id: string, name = "Same name", kind = "local") {
  const group = doc.createElement("div");
  group.setAttribute("role", "listitem");
  group.setAttribute("data-sidebar-project-kind", kind);
  const header = doc.createElement("div");
  header.setAttribute("role", "button");
  header.setAttribute("tabindex", "0");
  header.setAttribute("data-app-action-sidebar-project-row", "");
  header.setAttribute("data-app-action-sidebar-project-id", id);
  header.setAttribute("data-app-action-sidebar-project-label", name);
  header.innerHTML = `<span data-sidebar-project-drop-zone="project-icon"><svg></svg></span><span id="project-label-${kind}-${id}"><span class="min-w-0 flex-1 truncate select-none"></span></span><button class="Button-native" aria-label="More" aria-haspopup="menu"><span class="ButtonInner-native"></span></button>`;
  header.querySelector(".select-none")!.textContent = name;
  group.append(header);
  return { group, header };
}

function setup(stored: Record<string, unknown> = {}, runAnimationFrames = true) {
  const dom = new JSDOM("<!doctype html><html><head></head><body><aside data-app-action-sidebar-scroll></aside></body></html>", { pretendToBeVisual: true });
  const { document: doc } = dom.window;
  // jsdom has no native Popover implementation; test lifecycle separately from
  // the browser integration checks for positioning, light dismiss and Escape.
  function togglePopover(node: HTMLElement, state: string) {
    const event = new dom.window.Event("beforetoggle");
    Object.defineProperty(event, "newState", { value: state });
    node.dispatchEvent(event);
    node.toggleAttribute("data-test-popover-open", state === "open");
  }
  (dom.window.HTMLElement.prototype as any).showPopover = function() { togglePopover(this, "open"); };
  (dom.window.HTMLElement.prototype as any).hidePopover = function() { togglePopover(this, "closed"); };
  // A regression that reads layout while handling sidebar mutations fails here.
  dom.window.getComputedStyle = () => { throw new Error("Unexpected style measurement"); };
  dom.window.Element.prototype.getBoundingClientRect = () => { throw new Error("Unexpected layout measurement"); };
  let section: any;
  let unregistered = false;
  let scheduled = 0;
  const raf = dom.window.requestAnimationFrame.bind(dom.window);
  dom.window.requestAnimationFrame = callback => { scheduled++; return runAnimationFrames ? raf(callback) : scheduled; };
  // Emulate the main-world page bridge, which answers from live React state.
  let bridge = true;
  doc.addEventListener("codexdc:project-color-thread", event => {
    const row = event.target as any;
    if (bridge) row.setAttribute("data-codexdc-project-thread", JSON.stringify(row.testProject ?? null));
  }, true);
  const api = {
    log: { error() {} },
    storage: {
      get: (name: string, fallback: unknown) => stored[name] ?? fallback,
      set: (name: string, value: unknown) => { stored[name] = value; },
    },
    settings: {
      register: (value: any) => { section = value; return { unregister() { unregistered = true; } }; },
    },
  };
  const sidebar = doc.querySelector("aside")!;
  const first = project(doc, "/work/one");
  sidebar.append(first.group);
  const preferences = createPreferences(api.storage);
  const controller = createProjectManager(api, doc, preferences.load({}), (change: unknown) => preferences.edit(change));
  const sync = () => controller.update(preferences.load({}));
  const settle = () => new Promise(resolve => dom.window.setTimeout(resolve, 30));
  const settings = () => {
    const root = doc.createElement("section");
    section.render(root);
    // The settings page renders sections before attaching their row.
    doc.body.append(root);
    return root;
  };
  const selectColor = (root: Element, color: string, index = 0) => {
    const select = root.querySelectorAll("[data-codexdc-color-select]")[index] as HTMLElement;
    select.setAttribute("data-codexdc-color-value", color);
    select.dispatchEvent(new dom.window.Event("codexdc:project-color-selection"));
  };
  const cleanup = () => { controller.stop(); dom.window.close(); };
  const setBridge = (value: boolean) => { bridge = value; };
  return { dom, doc, sidebar, first, controller, stored, sync, settle, settings, selectColor, cleanup, setBridge, scheduled: () => scheduled, unregistered: () => unregistered };
}

function tintCheckbox(root: Element) {
  return [...root.querySelectorAll("label")].find(label => label.textContent === "Tint project backgrounds")!.querySelector("input")!;
}

function activityThread(doc: Document, id: string, projectId: string | null, kind = "local") {
  const node = doc.createElement("div");
  node.setAttribute("data-app-action-sidebar-thread-row", "");
  node.setAttribute("data-app-action-sidebar-thread-id", id);
  node.innerHTML = '<span data-thread-title>Conversation</span><span>Running</span>';
  (node as any).testProject = projectId == null ? null : [kind, projectId];
  return node;
}

// Recents and pinned rows sit outside project lists. The bridge reports only
// the bare ID of the thread's home project.
function recentThread(doc: Document, id: string, projectId: string | null, { pinned = false } = {}) {
  const node = activityThread(doc, id, null);
  node.setAttribute("data-app-action-sidebar-thread-pinned", String(pinned));
  (node as any).testProject = projectId == null ? null : [null, projectId];
  return node;
}

test("Desktop sidebar highlights follow theme contrast independently of project tints", () => {
  const h = setup({ tintBackgrounds: false });
  try {
    const root = h.doc.documentElement;
    root.dataset.codexWindowType = "electron";
    const nav = h.doc.createElement("nav");
    nav.setAttribute("data-sidebar-navigation-root", "");
    const shortcut = h.doc.createElement("button");
    shortcut.setAttribute("data-sidebar-destination", "plugins");
    nav.append(shortcut);
    h.doc.body.append(nav);
    const thread = recentThread(h.doc, "one", null);
    h.sidebar.append(thread);
    const sheet = h.doc.querySelector<HTMLStyleElement>("#codexdc-project-manager-style")!.sheet!;
    const rules = Array.from(sheet.cssRules);
    const media = rules.find(rule => rule instanceof h.dom.window.CSSMediaRule && rule.conditionText === "(hover: hover)") as CSSMediaRule;
    const hover = media.cssRules[0] as CSSStyleRule;
    const selected = rules.find(rule => rule instanceof h.dom.window.CSSStyleRule && rule.selectorText.includes("aria-current")) as CSSStyleRule;
    // jsdom has no pointer state, so check which rows the hover rule targets.
    assert.match(hover.selectorText, /:hover$/);
    const hoverTarget = hover.selectorText.replace(/:hover$/, "");
    assert.ok(rules.indexOf(selected) > rules.indexOf(media), "selection takes precedence over hover");
    for (const [rule, boost] of [[hover, 0.04], [selected, 0.12]] as const) {
      assert.equal(rule.style.backgroundColor, `rgb(from var(--color-background-secondary-ghost-hover) r g b / calc(alpha + ${boost}))`);
      assert.equal(rule.style.getPropertyValue("background-image"), "");
    }
    for (const row of [shortcut, h.first.header, thread]) {
      assert.ok(row.matches(hoverTarget));
      assert.equal(row.matches(selected.selectorText), false);
      row.setAttribute("aria-current", "page");
      assert.ok(row.matches(selected.selectorText));
      row.removeAttribute("aria-current");
    }
    thread.setAttribute("data-app-action-sidebar-thread-selected", "true");
    assert.ok(thread.matches(selected.selectorText));
    for (const attr of ["aria-disabled", "data-file-drop-active"]) {
      thread.setAttribute(attr, "true");
      assert.equal(thread.matches(hoverTarget), false);
      assert.equal(thread.matches(selected.selectorText), false);
      thread.removeAttribute(attr);
    }
    h.doc.body.append(thread);
    assert.equal(thread.matches(selected.selectorText), false);
    h.sidebar.append(thread);
    root.dataset.codexWindowType = "browser";
    assert.equal(thread.matches(hoverTarget), false);
    assert.equal(thread.matches(selected.selectorText), false);
  } finally { h.cleanup(); }
});

test("Recents and pinned threads inherit saved project colors without mounted project headings", async () => {
  const h = setup({ projectColors: { [key("/work/one")]: "#1256ab", [key("ssh", "remote")]: "purple" } });
  try {
    h.first.group.remove();
    const recent = recentThread(h.doc, "local:recent", "/work/one");
    const pinned = recentThread(h.doc, "local:pinned", "/work/one", { pinned: true });
    const remote = recentThread(h.doc, "remote:ssh", "ssh");
    const projectless = recentThread(h.doc, "local:projectless", null);
    h.sidebar.append(recent, pinned, remote, projectless);
    await h.settle();
    assert.equal(recent.getAttribute(colorAttr), "custom");
    assert.equal(recent.style.getPropertyValue("--codexdc-project-accent"), "#1256ab");
    assert.equal(pinned.getAttribute(colorAttr), "custom");
    assert.equal(remote.getAttribute(colorAttr), "purple");
    assert.equal(projectless.hasAttribute(colorAttr), false);
    h.stored.projectColors = { [key("/work/one")]: "auto", [key("ssh", "remote")]: "green" };
    h.sync();
    assert.equal(recent.getAttribute(colorAttr), automaticColor(key("/work/one")));
    assert.equal(remote.getAttribute(colorAttr), "green");
    assert.equal(recent.style.getPropertyValue("--codexdc-project-accent"), "");
  } finally { h.cleanup(); }
});

test("Conversations resolve once the main-world page bridge arrives after the renderer", async () => {
  const h = setup({ projectColors: { [key("/work/one")]: "green" } });
  try {
    h.setBridge(false);
    const pinned = recentThread(h.doc, "local:pinned", "/work/one", { pinned: true });
    h.sidebar.append(pinned);
    await h.settle();
    assert.equal(pinned.hasAttribute(colorAttr), false);
    assert.equal(pinned.hasAttribute("data-codexdc-project-thread"), false);
    h.setBridge(true);
    h.doc.dispatchEvent(new h.dom.window.Event("codexdc:project-manager-bridge"));
    assert.equal(pinned.getAttribute(colorAttr), "green");
    assert.equal(pinned.hasAttribute("data-codexdc-project-thread"), false, "Bridge answers are consumed");
  } finally { h.cleanup(); }
});

test("Recents acquire newly chosen colors and avoid ambiguous local/remote project IDs", async () => {
  const h = setup();
  try {
    const recent = recentThread(h.doc, "local:recent", "/work/one");
    h.sidebar.append(recent);
    await h.settle();
    const root = h.settings();
    h.selectColor(root, "blue");
    assert.equal(recent.getAttribute(colorAttr), "blue");
    h.selectColor(root, "none");
    assert.equal(recent.hasAttribute(colorAttr), false);
    const collision = recentThread(h.doc, "local:collision", "shared");
    h.stored.projectColors = { [key("shared")]: "red" };
    h.sync();
    h.sidebar.append(collision);
    await h.settle();
    assert.equal(collision.getAttribute(colorAttr), "red");
    const remoteProject = project(h.doc, "shared", "Same name", "remote");
    h.sidebar.append(remoteProject.group);
    await h.settle();
    assert.equal(collision.hasAttribute(colorAttr), false, "A bare ID cannot distinguish projects of different kinds");
    (collision as any).testProject = ["local", "shared"];
    collision.setAttribute("data-app-action-sidebar-thread-id", "local:resolved");
    await h.settle();
    assert.equal(collision.getAttribute(colorAttr), "red");
  } finally { h.cleanup(); }
});

test("Activity conversations use project identities without needing mounted project headers", async () => {
  const h = setup({ projectColors: { [key("/work/one")]: "blue", [key("same", "remote")]: "pink" } });
  try {
    const local = activityThread(h.doc, "local:one", "/work/one");
    const remote = activityThread(h.doc, "local:two", "same", "remote");
    const collision = activityThread(h.doc, "local:three", "same");
    const projectless = activityThread(h.doc, "local:four", null);
    h.first.group.remove();
    h.sidebar.append(local, remote, collision, projectless);
    await h.settle();
    assert.equal(local.getAttribute(colorAttr), "blue");
    assert.equal(remote.getAttribute(colorAttr), "pink");
    assert.equal(collision.hasAttribute(colorAttr), false);
    assert.equal(projectless.hasAttribute(colorAttr), false);
    // A virtualized/reused row changes project while retaining the same node.
    (local as any).testProject = ["remote", "same"];
    local.setAttribute("data-app-action-sidebar-thread-id", "local:new");
    await h.settle();
    assert.equal(local.getAttribute(colorAttr), "pink");
    (local as any).testProject = null;
    local.querySelector("[data-thread-title]")!.textContent = "Moved out of project";
    await h.settle();
    assert.equal(local.hasAttribute(colorAttr), false);
    h.controller.stop();
    assert.equal(remote.hasAttribute(colorAttr), false);
    assert.equal(remote.hasAttribute("data-codexdc-project-conversation-color"), false);
  } finally { h.dom.window.close(); }
});

test("custom hex colors persist, synchronize and remove their CSS when switching to a preset or None", async () => {
  const h = setup({ projectColors: { [key("/work/one")]: "#1256ab" } });
  try {
    const thread = activityThread(h.doc, "local:one", "/work/one");
    h.sidebar.append(thread);
    await h.settle();
    assert.equal(h.first.group.getAttribute(colorAttr), "custom");
    assert.equal(h.first.group.style.getPropertyValue("--codexdc-project-accent"), "#1256ab");
    assert.equal(thread.style.getPropertyValue("--codexdc-project-accent"), "#1256ab");
    const root = h.settings();
    assert.equal(root.querySelector("[data-codexdc-color-select]")!.getAttribute("data-codexdc-color-value"), "custom");
    const hex = root.querySelector(".codexdc-project-custom-hex") as HTMLInputElement;
    const picker = root.querySelector("[data-codexdc-custom-picker]")!;
    hex.value = "#AA3311";
    hex.dispatchEvent(new h.dom.window.Event("input"));
    assert.equal((h.stored.projectColors as any)[key("/work/one")], "#aa3311");
    assert.equal(root.querySelector("[data-codexdc-custom-picker]"), picker, "Dragging must keep the picker mounted");
    hex.value = "invalid";
    hex.dispatchEvent(new h.dom.window.Event("input"));
    assert.equal(hex.checkValidity(), false);
    assert.equal((h.stored.projectColors as any)[key("/work/one")], "#aa3311");
    picker.setAttribute("data-codexdc-custom-value", "#123456");
    picker.dispatchEvent(new h.dom.window.Event("codexdc:project-custom-color"));
    assert.equal(hex.value, "#123456");
    assert.equal(hex.checkValidity(), true);
    assert.equal(thread.style.getPropertyValue("--codexdc-project-accent"), "#123456");
    h.stored.projectColors = { [key("/work/one")]: "#abcdef" };
    h.sync();
    assert.equal(thread.style.getPropertyValue("--codexdc-project-accent"), "#abcdef");
    h.selectColor(root, "green");
    assert.equal(thread.getAttribute(colorAttr), "green");
    assert.equal(thread.style.getPropertyValue("--codexdc-project-accent"), "");
    h.selectColor(root, "none");
    assert.equal(thread.hasAttribute(colorAttr), false);
    assert.equal(h.first.group.style.getPropertyValue("--codexdc-project-accent"), "");
    h.selectColor(root, "custom");
    h.controller.stop();
    assert.equal(root.childElementCount, 0);
    assert.equal(root.classList.contains("codexdc-project-color-settings"), false);
  } finally { h.cleanup(); }
});

test("Custom in settings creates a picker and preserves Activity tint and Auto preferences", async () => {
  const h = setup();
  try {
    const thread = activityThread(h.doc, "local:one", "/work/one");
    h.sidebar.append(thread);
    await h.settle();
    const root = h.settings();
    h.selectColor(root, "custom");
    assert.equal(root.querySelectorAll("[data-codexdc-custom-picker]").length, 1);
    const trigger = root.querySelector(".codexdc-project-custom-trigger")!;
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    const popup = root.querySelector("[popover]")!;
    assert.equal(popup.getAttribute("role"), "dialog");
    thread.querySelector("[data-thread-title]")!.textContent = "Still running";
    await h.settle();
    assert.equal(root.querySelector("[popover]"), popup, "Activity changes must preserve the open color popup");
    assert.equal(thread.getAttribute(colorAttr), "custom");
    const checkbox = tintCheckbox(root);
    checkbox.checked = false;
    checkbox.dispatchEvent(new h.dom.window.Event("change"));
    assert.equal(thread.hasAttribute("data-codexdc-project-tint"), false);
    h.selectColor(root, "auto");
    assert.equal(thread.getAttribute(colorAttr), automaticColor(key("/work/one")));
    assert.equal(thread.style.getPropertyValue("--codexdc-project-accent"), "");
    thread.remove();
    await h.settle();
    assert.equal(thread.hasAttribute(colorAttr), false);
  } finally { h.cleanup(); }
});

test("project colors persist by identity across equal labels, renames and remounts", async () => {
  const h = setup();
  try {
    const second = project(h.doc, "/work/two");
    h.sidebar.append(second.group);
    await h.settle();
    const root = h.settings();
    assert.equal(h.first.group.hasAttribute(colorAttr), false);
    assert.equal(h.first.group.hasAttribute("data-codexdc-project-tint"), false);
    assert.equal(h.first.header.hasAttribute(titleAttr), false);
    assert.equal(root.querySelector("[data-codexdc-color-select]")!.getAttribute("data-codexdc-color-value"), "none");
    h.selectColor(root, "purple");
    assert.equal(h.first.group.getAttribute(colorAttr), "purple");
    assert.equal(second.group.hasAttribute(colorAttr), false);
    h.first.header.setAttribute("data-app-action-sidebar-project-label", "Renamed");
    await h.settle();
    assert.equal(h.first.group.getAttribute(colorAttr), "purple");
    assert.equal(root.querySelector("[data-codexdc-color-select]")!.getAttribute("aria-label"), "Color for Renamed");
    h.first.group.remove();
    const remounted = project(h.doc, "/work/one", "Renamed");
    h.sidebar.append(remounted.group);
    await h.settle();
    assert.equal(remounted.group.getAttribute(colorAttr), "purple");
    assert.equal(h.first.group.hasAttribute(colorAttr), false);
    assert.deepEqual(h.stored.projectColors, { [key("/work/one")]: "purple" });
    const local = project(h.doc, "shared-id", "Shared", "local");
    const remote = project(h.doc, "shared-id", "Shared", "remote");
    h.sidebar.append(local.group, remote.group);
    await h.settle();
    h.selectColor(root, "red", 3);
    assert.equal(remote.group.getAttribute(colorAttr), "red");
    assert.equal(local.group.hasAttribute(colorAttr), false);
  } finally { h.cleanup(); }
});

test("linked headers save the local project color and preview the linked icon", async () => {
  const h = setup();
  try {
    const linked = project(h.doc, "g-p-cloud", "Linked project");
    linked.group.removeAttribute("role");
    linked.group.setAttribute("data-sidebar-project-container-id", "project:local-id");
    const icon = linked.header.querySelector("svg")!.parentElement!;
    icon.removeAttribute("data-sidebar-project-drop-zone");
    icon.className = "text-codex-icon";
    h.sidebar.append(linked.group);
    await h.settle();
    const settings = h.settings();
    h.selectColor(settings, "purple", 1);
    assert.deepEqual(h.stored.projectColors, { [key("local-id")]: "purple" });
    assert.equal(linked.group.getAttribute(colorAttr), "purple");
    assert.equal(h.first.group.hasAttribute(colorAttr), false);
    h.dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    linked.header.dispatchEvent(new h.dom.window.Event("codexdc:open-project-color", { bubbles: true }));
    assert.ok(h.doc.querySelector("dialog .codexdc-project-color-preview-row svg"));
    assert.equal(h.doc.querySelector("dialog [data-codexdc-color-select]")!.getAttribute("data-codexdc-color-value"), "purple");
  } finally { h.cleanup(); }
});

test("explicit Auto, None, background preference and cross-window storage preserve other projects", async () => {
  const h = setup();
  try {
    await h.settle();
    const root = h.settings();
    h.stored.projectColors = { [key("/other")]: "green" };
    h.selectColor(root, "blue");
    assert.deepEqual(h.stored.projectColors, { [key("/other")]: "green", [key("/work/one")]: "blue" });
    h.selectColor(root, "auto");
    assert.deepEqual(h.stored.projectColors, { [key("/other")]: "green", [key("/work/one")]: "auto" });
    assert.equal(h.first.group.getAttribute(colorAttr), automaticColor(key("/work/one")));
    h.selectColor(root, "none");
    assert.deepEqual(h.stored.projectColors, { [key("/other")]: "green" });
    assert.equal(h.first.group.hasAttribute(colorAttr), false);
    assert.equal(h.first.group.hasAttribute("data-codexdc-project-tint"), false);
    assert.equal(h.first.header.hasAttribute(titleAttr), false);
    h.selectColor(root, "auto");
    const checkbox = tintCheckbox(root);
    checkbox.checked = false;
    checkbox.dispatchEvent(new h.dom.window.Event("change"));
    assert.equal(h.first.group.hasAttribute("data-codexdc-project-tint"), false);
    assert.equal(h.stored.tintBackgrounds, false);
    h.stored.projectColors = { [key("/work/one")]: "pink" };
    h.sync();
    assert.equal(h.first.group.getAttribute(colorAttr), "pink");
    assert.equal(root.querySelector("[data-codexdc-color-select]")!.getAttribute("data-codexdc-color-value"), "pink");
  } finally { h.cleanup(); }
});

test("animation churn and conversation inserts schedule no color work or layout reads", async () => {
  const h = setup({ projectColors: { [key("/work/one")]: "auto" } });
  try {
    await h.settle();
    const initial = h.scheduled();
    for (let i = 0; i < 100; i++) {
      h.first.group.style.height = `${i}px`;
      h.first.header.className = `animation-${i}`;
      h.first.header.setAttribute("aria-expanded", String(i % 2 === 0));
      h.first.header.setAttribute("data-app-action-sidebar-project-collapsed", String(i % 2 === 0));
      const thread = h.doc.createElement("div");
      thread.setAttribute("data-app-action-sidebar-thread-row", "");
      h.first.group.append(thread);
    }
    await h.settle();
    assert.equal(h.scheduled(), initial);
    assert.equal(h.first.header.hasAttribute(titleAttr), true);
  } finally { h.cleanup(); }
});

test("sidebar replacement, changing identity and stop clean up all owned DOM", async () => {
  const h = setup({ projectColors: { [key("/work/one")]: "red", [key("/new")]: "yellow" } });
  try {
    await h.settle();
    h.first.header.setAttribute("data-app-action-sidebar-project-id", "/new");
    await h.settle();
    assert.equal(h.first.group.getAttribute(colorAttr), "yellow");
    h.sidebar.remove();
    const root = h.doc.createElement("aside");
    root.setAttribute("data-app-action-sidebar-scroll", "");
    const next = project(h.doc, "/work/one");
    root.append(next.group);
    h.doc.body.append(root);
    await h.settle();
    assert.equal(h.first.group.hasAttribute(colorAttr), false);
    assert.equal(next.group.getAttribute(colorAttr), "red");
    h.controller.stop();
    assert.equal(h.unregistered(), true);
    assert.equal(next.group.hasAttribute(colorAttr), false);
    assert.equal(next.header.hasAttribute(titleAttr), false);
    assert.equal(h.doc.querySelector("#codexdc-project-manager-style"), null);
    const later = project(h.doc, "/later");
    root.append(later.group);
    await h.settle();
    assert.equal(later.group.hasAttribute(colorAttr), false);
  } finally { h.dom.window.close(); }
});

// Stands in for the page's project-visibility.js.
function reportHidden(h: ReturnType<typeof setup>, projects: object) {
  h.doc.documentElement.setAttribute("data-codexdc-hidden-projects", JSON.stringify({ projects }));
  h.doc.dispatchEvent(new h.dom.window.Event("codexdc:hidden-projects"));
}
const requested = (h: ReturnType<typeof setup>) =>
  JSON.parse(h.doc.documentElement.getAttribute("data-codexdc-project-visibility")!);

test("a sidebar button left of Activity view and Search shows hidden projects while there are any", async () => {
  const h = setup({ hiddenProjects: { "/work/two": "Two" } });
  try {
    const nav = h.doc.createElement("nav");
    nav.innerHTML = '<div class="ms-auto gap-toolbar-action"><div class="flex"><button aria-label="Activity view" aria-pressed="false"></button></div>'
      + '<div class="contents"><button class="Button-native" aria-label="Search" aria-haspopup="dialog" data-state="closed" data-pill="" data-color="secondary" data-variant="ghost"><span class="ButtonInner-native"><svg></svg></span></button></div></div>';
    h.doc.body.append(nav);
    await h.settle();
    const toolbar = nav.firstElementChild!;
    assert.equal(toolbar.children.length, 3);
    const button = toolbar.firstElementChild as HTMLButtonElement;
    assert.equal(button.className, "Button-native");
    assert.equal(button.firstElementChild!.className, "ButtonInner-native");
    assert.equal(button.hasAttribute("aria-haspopup"), false);
    assert.equal(button.style.display, "none", "Nothing to show yet");
    assert.deepEqual(requested(h), { hidden: ["/work/two"], shown: {}, days: null, show: false });

    reportHidden(h, { "/work/two": { label: "Two", auto: false }, "/work/one": { label: "One", auto: true } });
    assert.equal(button.style.display, "");
    assert.equal(button.getAttribute("aria-label"), "Show 2 hidden projects");
    assert.equal(h.first.group.hasAttribute("data-codexdc-project-hidden"), true);
    button.click();
    assert.equal(requested(h).show, true);
    assert.equal(button.getAttribute("aria-pressed"), "true");
    assert.equal(button.dataset.variant, "soft");
    button.click();
    assert.equal(requested(h).show, false);

    button.click();
    reportHidden(h, {});
    assert.equal(requested(h).show, false, "Later hidden projects start out hidden");
    assert.equal(button.style.display, "none");
    assert.equal(h.first.group.hasAttribute("data-codexdc-project-hidden"), false);
    h.controller.stop();
    assert.equal(toolbar.children.length, 2);
    assert.equal(h.doc.documentElement.hasAttribute("data-codexdc-project-visibility"), false);
  } finally { h.dom.window.close(); }
});

test("shown chats of hidden projects are dimmed in Activity view, except pinned ones", async () => {
  const h = setup();
  try {
    const dimmed = (node: Element) => node.hasAttribute("data-codexdc-project-hidden");
    const chat = activityThread(h.doc, "local:one", "/work/hidden");
    const pinned = activityThread(h.doc, "local:two", "/work/hidden");
    pinned.setAttribute("data-app-action-sidebar-thread-pinned", "true");
    const other = activityThread(h.doc, "local:three", "/work/one");
    h.sidebar.append(chat, pinned, other);
    await h.settle();
    assert.equal(dimmed(chat), false);
    reportHidden(h, { "/work/hidden": { label: "Hidden", auto: false } });
    assert.deepEqual([chat, pinned, other].map(dimmed), [true, false, false]);
    reportHidden(h, {});
    assert.equal(dimmed(chat), false);
    reportHidden(h, { "/work/hidden": { label: "Hidden", auto: false } });
    h.controller.stop();
    assert.equal(dimmed(chat), false);
  } finally { h.dom.window.close(); }
});

test("the project menu hides and unhides its project", async () => {
  const h = setup();
  try {
    await h.settle();
    const toggle = () => h.first.header.dispatchEvent(new h.dom.window.Event("codexdc:toggle-project-visibility", { bubbles: true }));
    toggle();
    assert.deepEqual(h.stored.hiddenProjects, { "/work/one": "Same name" });
    h.sync();
    assert.deepEqual(requested(h).hidden, ["/work/one"]);
    reportHidden(h, { "/work/one": { label: "Same name", auto: false } });
    toggle();
    h.sync();
    assert.deepEqual(h.stored.hiddenProjects, {});
    assert.deepEqual(requested(h).hidden, []);
    assert.ok(requested(h).shown["/work/one"] > 0);
  } finally { h.cleanup(); }
});

test("a project opened from search or a link is unhidden", async () => {
  const h = setup({ hiddenProjects: { "/work/one": "One" } });
  try {
    const root = h.doc.documentElement;
    root.setAttribute("data-codexdc-opened-project", "/work/one");
    h.doc.dispatchEvent(new h.dom.window.Event("codexdc:project-opened"));
    assert.equal(root.hasAttribute("data-codexdc-opened-project"), false);
    assert.deepEqual(h.stored.hiddenProjects, {});
    h.sync();
    assert.deepEqual(requested(h).hidden, []);
    assert.ok(requested(h).shown["/work/one"] > 0);
  } finally { h.cleanup(); }
});

test("settings control automatic hiding and list hidden projects", async () => {
  const h = setup({ hiddenProjects: { gone: "Elsewhere" } });
  try {
    const root = h.settings();
    const section = root.querySelector(".codexdc-project-hidden-settings")!;
    const [auto, days] = section.querySelectorAll("input");
    const change = (input: HTMLInputElement) => input.dispatchEvent(new h.dom.window.Event("change"));
    assert.equal(auto.checked, false);
    assert.equal(days.value, "14");
    assert.equal(days.disabled, true);
    auto.checked = true;
    change(auto);
    assert.equal(h.stored.autoHide, true);
    assert.equal(days.disabled, false);
    assert.equal(requested(h).days, 14);
    days.value = "0";
    change(days);
    assert.equal(requested(h).days, 14);
    days.value = "30";
    change(days);
    assert.equal(h.stored.autoHideDays, 30);
    assert.equal(requested(h).days, 30);
    h.sync();
    assert.equal(section.isConnected, true, "Saving must not replace the control being edited");

    const rows = () => [...section.querySelectorAll(".codexdc-project-color-setting-row > span")].map(node => node.textContent);
    assert.deepEqual(rows(), ["Elsewhere"]);
    reportHidden(h, { "/work/one": { label: "One", auto: true } });
    assert.deepEqual(rows(), ["Elsewhere", "OneNot used recently"]);
    section.querySelector<HTMLButtonElement>('[aria-label="Unhide Elsewhere"]')!.click();
    h.sync();
    assert.deepEqual(h.stored.hiddenProjects, {});
    assert.deepEqual(rows(), ["OneNot used recently"]);

    h.doc.documentElement.setAttribute("data-codexdc-hidden-projects", JSON.stringify({ error: "Unsupported" }));
    h.doc.dispatchEvent(new h.dom.window.Event("codexdc:hidden-projects"));
    assert.match(section.textContent!, /does not support hiding projects/);
    assert.deepEqual(rows(), []);
  } finally { h.cleanup(); }
});

test("the project menu portal places color and hiding after Edit and opens the picker for its trigger", async () => {
  const h = setup();
  try {
    h.dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    const trigger = h.first.header.querySelector("button")!;
    trigger.id = "project-trigger";
    const menu = h.doc.createElement("div");
    menu.setAttribute("role", "menu");
    menu.dataset.state = "open";
    menu.setAttribute("aria-labelledby", trigger.id);
    h.doc.body.append(menu);
    await h.settle();
    menu.innerHTML = '<div role="menuitem">Pin</div><div role="menuitem" aria-keyshortcuts="E"><div class="row"><span class="flex w-full"><span data-leading-icon-slot="menu"></span><span>Bearbeiten</span></span></div></div><hr><div role="menuitem">Remove</div>';
    await h.settle();
    const button = menu.querySelector<HTMLButtonElement>(".codexdc-project-color-menu")!;
    assert.equal(button.previousElementSibling?.textContent, "Bearbeiten");
    assert.equal(button.nextElementSibling?.textContent, "Hide project");
    assert.equal(button.nextElementSibling?.nextElementSibling?.tagName, "HR");
    assert.ok(button.querySelector(".row .w-full [data-leading-icon-slot] svg"));
    menu.addEventListener("keydown", event => { if (event.key === "Escape") menu.remove(); });
    button.click();
    await h.settle();
    assert.equal(menu.isConnected, false);
    assert.ok(h.doc.querySelector("dialog[open]"));
  } finally { h.cleanup(); }
});

test("the inline project menu opens in place without inheriting the folder color", async () => {
  const h = setup({ projectColors: { [key("/work/one")]: "pink" } });
  try {
    // jsdom does not implement the browser's top-layer dialog and popover methods.
    h.dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    h.dom.window.HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
      this.dispatchEvent(new h.dom.window.Event("close"));
    };
    const trigger = h.first.header.querySelector("button")!;
    trigger.id = "project-overflow";
    const surface = h.doc.createElement("div");
    surface.setAttribute("popover", "auto");
    surface.setAttribute("data-native-menu-root", "");
    surface.setAttribute("data-native-menu-surface", "");
    surface.innerHTML = '<div role="menu" aria-labelledby="project-overflow"></div>';
    h.first.header.append(surface);
    const menu = surface.firstElementChild!;
    await h.settle();
    menu.setAttribute("data-state", "open");
    await h.settle();
    assert.equal(menu.querySelector(".codexdc-project-color-menu"), null);
    menu.innerHTML = '<button class="native-menu-row select-none" role="menuitem"><div class="native-menu-content" data-menu-row-content>Rename</div></button>';
    await h.settle();
    const item = menu.querySelector(".codexdc-project-color-menu") as HTMLButtonElement;
    assert.equal(item.tagName, "BUTTON");
    assert.equal(item.getAttribute("role"), "menuitem");
    assert.equal(item.classList.contains("native-menu-row"), true);
    assert.equal(item.querySelector("[data-menu-row-content]")!.className, "native-menu-content");
    const style = h.doc.querySelector<HTMLStyleElement>("#codexdc-project-manager-style")!;
    const rule = Array.from(style.sheet!.cssRules).find(rule => "selectorText" in rule && String(rule.selectorText).includes("codexdc-project-preview-title")) as CSSStyleRule;
    const label = h.first.header.querySelector("span[id]")!;
    // Codex renders the name directly, inside a RowTitle wrapper, or in a marquee.
    for (const markup of [
      '<span class="truncate select-none text-codex-description">Name</span>',
      '<span class="contents"><span draggable="false" class="truncate select-none">Name</span></span>',
      '<span class="select-none" data-marquee-text>Name</span>',
    ]) {
      label.innerHTML = markup;
      assert.ok(label.querySelector(".select-none")!.matches(rule.selectorText), markup);
    }
    assert.equal(menu.querySelector(".native-menu-row")!.matches(rule.selectorText), false);
    assert.equal(item.matches(rule.selectorText), false);

    item.click();
    assert.equal(h.doc.querySelector("dialog"), null, "Wait for Codex to close the popover");
    menu.removeAttribute("data-state");
    surface.dispatchEvent(Object.assign(new h.dom.window.Event("toggle"), { newState: "closed" }));
    await h.settle();
    assert.equal(menu.querySelector(".codexdc-project-color-menu"), null);
    const dialog = h.doc.querySelector("dialog")!;
    assert.equal(dialog.getAttribute("aria-labelledby"), "codexdc-project-color-title");
    assert.equal(dialog.getAttribute("aria-describedby"), "codexdc-project-color-description");
    assert.equal(dialog.querySelectorAll(".codex-dialog-overlay").length, 1);
    assert.equal(dialog.querySelectorAll(".codex-dialog").length, 1);
    assert.equal(dialog.querySelector("[data-codexdc-color-select]")!.getAttribute("data-codexdc-color-value"), "pink");
    const preview = dialog.querySelector(".codexdc-project-color-preview")!;
    assert.equal(preview.getAttribute("aria-label"), "Color preview");
    h.selectColor(dialog, "green");
    assert.equal(h.first.group.getAttribute(colorAttr), "pink");
    assert.equal(preview.querySelectorAll(`[${colorAttr}="green"]`).length, 2);
    const apply = [...dialog.querySelectorAll("button")].find(button => button.textContent === "Apply")!;
    assert.equal(apply.classList.contains("Button-native"), true);
    assert.equal(apply.getAttribute("data-variant"), "soft");
    apply.click();
    assert.equal(h.first.group.getAttribute(colorAttr), "green");
    assert.equal(h.doc.querySelector("dialog"), null);
    menu.setAttribute("data-state", "open");
    await h.settle();
    assert.equal(menu.querySelectorAll(".codexdc-project-color-menu").length, 1);
    h.controller.stop();
    assert.equal(menu.querySelector(".codexdc-project-color-menu"), null);
  } finally { h.dom.window.close(); }
});

test("project menu dropdown previews custom drafts in a popup and Cancel preserves the selection", async () => {
  const h = setup();
  try {
    await h.settle();
    (h.dom.window.HTMLDialogElement.prototype as any).showModal = function() { this.open = true; };
    (h.dom.window.HTMLDialogElement.prototype as any).close = function() {
      this.open = false;
      this.dispatchEvent(new h.dom.window.Event("close"));
    };
    async function open() {
      h.first.header.dispatchEvent(new h.dom.window.Event("codexdc:open-project-color", { bubbles: true }));
      const dialog = h.doc.querySelector("dialog")!;
      h.selectColor(dialog, "custom");
      return dialog;
    }
    const dialog = await open();
    const hex = dialog.querySelector(".codexdc-project-custom-hex") as HTMLInputElement;
    const popup = dialog.querySelector(".codexdc-project-custom-popup")!;
    const trigger = dialog.querySelector(".codexdc-project-custom-trigger")!;
    assert.equal(trigger.getAttribute("aria-expanded"), "true");
    assert.equal(popup.getAttribute("popover"), "auto");
    hex.value = "#7654AB";
    hex.dispatchEvent(new h.dom.window.Event("input"));
    assert.equal(h.first.group.hasAttribute(colorAttr), false, "Drafts should not save before Apply");
    const preview = dialog.querySelector(".codexdc-project-color-preview")!;
    for (const sample of preview.querySelectorAll(`[${colorAttr}]`)) {
      assert.equal(sample.getAttribute(colorAttr), "custom");
      assert.equal((sample as HTMLElement).style.getPropertyValue("--codexdc-project-accent"), "#7654ab");
    }
    ([...popup.querySelectorAll("button")].find(button => button.textContent === "Done")!).click();
    assert.equal(trigger.getAttribute("aria-expanded"), "false");
    assert.equal(h.doc.querySelector("dialog"), dialog);
    ([...dialog.querySelectorAll("button")].find(button => button.textContent === "Apply")!).click();
    assert.equal((h.stored.projectColors as any)[key("/work/one")], "#7654ab");
    assert.equal(h.doc.querySelector("dialog"), null);
    const reopened = await open();
    assert.equal((reopened.querySelector(".codexdc-project-custom-hex") as HTMLInputElement).value, "#7654ab");
    h.selectColor(reopened, "red");
    ([...reopened.querySelectorAll("button")].find(button => button.textContent === "Cancel")!).click();
    assert.equal((h.stored.projectColors as any)[key("/work/one")], "#7654ab");
  } finally { h.cleanup(); }
});

test("the color command resolves new rows and saved colors before an animation frame", () => {
  const h = setup({ projectColors: { [key("/work/one")]: "pink", [key("/work/new")]: "green" } }, false);
  try {
    h.dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    assert.equal(h.first.group.getAttribute(colorAttr), "pink");
    const next = project(h.doc, "/work/new", "New project");
    h.sidebar.append(next.group);
    next.header.dispatchEvent(new h.dom.window.Event("codexdc:open-project-color", { bubbles: true }));
    const dialog = h.doc.querySelector("dialog")!;
    assert.equal(dialog.querySelector("#codexdc-project-color-description")!.textContent, "New project");
    assert.equal(dialog.querySelector("[data-codexdc-color-select]")!.getAttribute("data-codexdc-color-value"), "green");
  } finally { h.cleanup(); }
});

test("dialog preview shares Auto and tint styling, resets None, and blocks invalid custom input", async () => {
  const h = setup({ tintBackgrounds: false });
  try {
    h.dom.window.HTMLDialogElement.prototype.showModal = function() { this.setAttribute("open", ""); };
    h.dom.window.HTMLDialogElement.prototype.close = function() { this.dispatchEvent(new h.dom.window.Event("close")); };
    await h.settle();
    h.first.header.dispatchEvent(new h.dom.window.Event("codexdc:open-project-color", { bubbles: true }));
    const dialog = h.doc.querySelector("dialog")!;
    const preview = dialog.querySelector(".codexdc-project-color-preview")!;
    h.selectColor(dialog, "auto");
    assert.equal(preview.querySelectorAll(`[${colorAttr}="${automaticColor(key("/work/one"))}"]`).length, 2);
    assert.equal(preview.querySelector("[data-codexdc-project-tint]"), null);
    h.selectColor(dialog, "none");
    assert.equal(preview.querySelector(`[${colorAttr}]`), null);
    h.selectColor(dialog, "custom");
    const hex = dialog.querySelector(".codexdc-project-custom-hex")! as HTMLInputElement;
    hex.value = "#bad";
    hex.dispatchEvent(new h.dom.window.Event("input"));
    ([...dialog.querySelectorAll("button")].find(button => button.textContent === "Apply")!).click();
    assert.equal(h.doc.querySelector("dialog"), dialog);
    assert.equal(h.stored.projectColors, undefined);
    assert.equal(dialog.querySelector(".codexdc-project-custom-trigger")!.getAttribute("aria-expanded"), "true");
    h.controller.stop();
    assert.equal(h.doc.querySelector(".codexdc-project-custom-popup"), null);
  } finally { h.dom.window.close(); }
});

const iconAttr = "data-codexdc-chat-icon";

test("chat icons appear on every row of a chat and follow changes", async () => {
  const h = setup({ chatIcons: { "local:one": "🚀" } });
  try {
    const nested = activityThread(h.doc, "local:one", null);
    const recent = recentThread(h.doc, "local:one", null);
    const other = recentThread(h.doc, "local:two", null);
    h.first.group.append(nested);
    h.sidebar.append(recent, other);
    await h.settle();
    for (const row of [nested, recent]) {
      assert.equal(row.getAttribute(iconAttr), "🚀");
      assert.equal(row.style.getPropertyValue("--codexdc-chat-icon"), '"🚀"');
    }
    assert.equal(other.hasAttribute(iconAttr), false);

    h.stored.chatIcons = { "local:two": "🎨" };
    h.sync();
    assert.equal(nested.hasAttribute(iconAttr), false);
    assert.equal(recent.style.getPropertyValue("--codexdc-chat-icon"), "");
    assert.equal(other.getAttribute(iconAttr), "🎨");

    // Codex can reuse a row for another chat.
    other.setAttribute("data-app-action-sidebar-thread-id", "local:one");
    nested.setAttribute("data-app-action-sidebar-thread-id", "local:two");
    await h.settle();
    assert.equal(other.hasAttribute(iconAttr), false);
    assert.equal(nested.getAttribute(iconAttr), "🎨");
    h.controller.stop();
    assert.equal(nested.hasAttribute(iconAttr), false);
    assert.equal(nested.style.getPropertyValue("--codexdc-chat-icon"), "");
  } finally { h.dom.window.close(); }
});

test("a new chat's icon is saved under its real ID", async () => {
  const h = setup({ chatIcons: { "local:real": "🚀" } });
  try {
    h.doc.addEventListener("codexdc:chat-id", event => {
      const row = event.target as any;
      if (row.testChatId) row.setAttribute("data-codexdc-chat-id", row.testChatId);
    }, true);
    const named = recentThread(h.doc, "local:client-new-thread:a", null);
    (named as any).testChatId = "real";
    const pending = recentThread(h.doc, "local:client-new-thread:b", null);
    h.sidebar.append(named, pending);
    await h.settle();
    assert.equal(named.getAttribute(iconAttr), "🚀");
    assert.equal(named.hasAttribute("data-codexdc-chat-id"), false);
    assert.equal(pending.hasAttribute(iconAttr), false);
    pending.dispatchEvent(new h.dom.window.Event("codexdc:choose-chat-icon", { bubbles: true }));
    assert.equal(h.doc.querySelector(".codexdc-chat-icon-popup"), null);
  } finally { h.cleanup(); }
});

test("the chat menu offers an icon after Rename, and the picker saves or clears it", async () => {
  const h = setup();
  try {
    const row = recentThread(h.doc, "local:one", null);
    h.sidebar.append(row);
    row.getBoundingClientRect = () => ({ right: 300, top: 5000 }) as DOMRect;
    let requests = 0;
    h.doc.addEventListener("codexdc:emoji-picker", () => { requests++; });
    const item = (name: string, attributes = "") =>
      '<div role="menuitem" ' + attributes + '><span data-menu-row-content><span data-leading-icon-slot="menu"></span><span>' + name + "</span></span></div>";
    const openMenu = async (markup: string, attributes: Record<string, string> = {}) => {
      const menu = h.doc.createElement("div");
      menu.setAttribute("role", "menu");
      menu.dataset.state = "open";
      for (const [name, value] of Object.entries(attributes)) menu.setAttribute(name, value);
      menu.innerHTML = markup;
      menu.addEventListener("keydown", event => { if (event.key === "Escape") menu.remove(); });
      h.doc.body.append(menu);
      await h.settle();
      return menu;
    };
    const entry = (menu: Element) => menu.querySelector<HTMLButtonElement>(".codexdc-project-chat-icon-menu");
    const stock = item("Anheften") + item("Umbenennen", 'aria-keyshortcuts="R"') + item("Teilen");

    const unrelated = await openMenu(stock);
    assert.equal(entry(unrelated), null, "The menu does not belong to a chat");
    unrelated.remove();
    row.setAttribute("data-context-menu-open", "");
    const several = await openMenu(item("Archive"));
    assert.equal(entry(several), null, "Several chats are selected");
    several.remove();
    const submenu = await openMenu(stock, { "aria-labelledby": "trigger" });
    assert.equal(entry(submenu), null);
    submenu.remove();

    const choose = async (emoji: string) => {
      const menu = await openMenu(stock);
      assert.equal(entry(menu)!.previousElementSibling?.textContent, "Umbenennen");
      assert.equal(entry(menu)!.textContent, "Chat icon…");
      entry(menu)!.click();
      assert.equal(menu.isConnected, false);
      await h.settle();
      const popup = h.doc.querySelector<HTMLElement>(".codexdc-chat-icon-popup")!;
      assert.equal(popup.style.left, "308px");
      assert.equal(popup.style.top, h.dom.window.innerHeight - 358 + "px", "The picker stays inside the window");
      const picker = popup.querySelector("[data-codexdc-emoji-picker]")!;
      const before = picker.getAttribute("data-codexdc-emoji");
      picker.setAttribute("data-codexdc-emoji", emoji);
      picker.dispatchEvent(new h.dom.window.Event("codexdc:emoji-selected", { bubbles: true }));
      await h.settle();
      assert.equal(h.doc.querySelector(".codexdc-chat-icon-popup"), null);
      h.sync();
      return before;
    };
    assert.equal(await choose("🚀"), "");
    assert.deepEqual(h.stored.chatIcons, { "local:one": "🚀" });
    assert.equal(row.getAttribute(iconAttr), "🚀");
    assert.equal(await choose(""), "🚀");
    assert.deepEqual(h.stored.chatIcons, {});
    assert.equal(row.hasAttribute(iconAttr), false);
    assert.equal(requests, 2);

    const menu = await openMenu(stock);
    row.dispatchEvent(new h.dom.window.Event("codexdc:choose-chat-icon", { bubbles: true }));
    assert.ok(h.doc.querySelector(".codexdc-chat-icon-popup"));
    h.controller.stop();
    assert.equal(h.doc.querySelector(".codexdc-chat-icon-popup"), null);
    assert.equal(entry(menu), null);
  } finally { h.dom.window.close(); }
});

test("the title above a chat shows its icon and offers it in the title's menu", async () => {
  const h = setup({ chatIcons: { "local:one": "🚀" } });
  try {
    h.doc.addEventListener("codexdc:chat-id", event => {
      const node = event.target as any;
      if (node.testChatId) node.setAttribute("data-codexdc-chat-id", node.testChatId);
    }, true);
    const title = (chat: string, attributes = "") => {
      const box = h.doc.createElement("div");
      box.innerHTML = '<button class="conversation-header-control text-conversation-title" aria-haspopup="menu" id="title-' + chat + '" ' + attributes
        + '><span class="min-w-0 truncate"><span class="block truncate">Chat</span></span></button>';
      const button = box.firstElementChild as HTMLButtonElement;
      (button as any).testChatId = chat;
      button.getBoundingClientRect = () => ({ left: 336, bottom: 73 }) as DOMRect;
      h.doc.body.append(box);
      return button;
    };
    const one = title("one");
    const two = title("two");
    const cloud = title("one", "data-chat-title-menu");
    await h.settle();
    assert.equal(one.getAttribute(iconAttr), "🚀");
    assert.equal(two.hasAttribute(iconAttr), false);
    assert.equal(cloud.hasAttribute(iconAttr), false, "ChatGPT chats have other IDs");

    const menu = h.doc.createElement("div");
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-labelledby", two.id);
    menu.dataset.state = "open";
    menu.innerHTML = '<div role="menuitem" aria-keyshortcuts="R"><span data-menu-row-content>Umbenennen</span></div><div role="menuitem">Teilen</div>';
    menu.addEventListener("keydown", event => { if (event.key === "Escape") menu.remove(); });
    h.doc.body.append(menu);
    await h.settle();
    const entry = menu.querySelector<HTMLButtonElement>(".codexdc-project-chat-icon-menu")!;
    assert.equal(entry.previousElementSibling?.textContent, "Umbenennen");
    entry.click();
    await h.settle();
    const popup = h.doc.querySelector<HTMLElement>(".codexdc-chat-icon-popup")!;
    assert.deepEqual([popup.style.left, popup.style.top], ["336px", "77px"], "The picker opens below the title");
    const picker = popup.querySelector("[data-codexdc-emoji-picker]")!;
    picker.setAttribute("data-codexdc-emoji", "🎨");
    picker.dispatchEvent(new h.dom.window.Event("codexdc:emoji-selected", { bubbles: true }));
    h.sync();
    assert.deepEqual(h.stored.chatIcons, { "local:one": "🚀", "local:two": "🎨" });
    assert.equal(two.getAttribute(iconAttr), "🎨");
    h.controller.stop();
    assert.equal(one.hasAttribute(iconAttr), false);
    assert.equal(two.hasAttribute(iconAttr), false);
  } finally { h.dom.window.close(); }
});
