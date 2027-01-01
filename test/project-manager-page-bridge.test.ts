import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { installPageBridge } = require("../tweaks/project-manager/page-bridge.js");

// A page-shaped Rspack runtime: React and react-dom/client are loaded, while
// Appearance settings and the color picker arrive through a lazy import.
function fakeRuntime({ React, Client, site = true, settingLabel = false }: {
  React: any, Client: any, site?: boolean, settingLabel?: boolean,
}) {
  const labelProp = settingLabel ? "settingLabel" : '"aria-label"';
  const Menu = { Section: "Section", RadioGroup: "RadioGroup", RadioItem: "RadioItem" };
  const Picker = () => null;
  const chunks: unknown[] = [];
  const lazy = {
    settings: 'settingsId(e,t,a){a.d(t,{$I:()=>y,GeneralSettings:()=>x});var n=a("jsx"),eH=a("button"),J=a("menu"),e5=a("colorful");'
      + `function x(){(0,n.jsx)(eH.vg,{${labelProp}:c,className:"w-44",color:"outlineSurface",radius:"full",children:a});`
      + `(0,n.jsxs)(eH.vg,{${labelProp}:j,className:"w-full",color:"outlineSurface",radius:"full",children:[a,s]});`
      + '(0,n.jsx)(J.ms.RadioItem,{value:"custom",onSelect:l});(0,n.jsx)(J.Ab,{align:"end",contentWidth:"menu",triggerButton:i});'
      + '(0,n.jsx)(e5.jI,{className:"h-34 w-34",color:y,onChange:h})}}',
    colorful: 'colorful(e,t,r){var n=r("react");function o(){}var D=1,N={};".react-colorful__saturation-pointer";'
      + 'r.d(t,{},{jI:function(e){return n.createElement(D,o({},e,{colorModel:N}))}})}',
  };
  const exports: Record<string, unknown> = { button: { vg: "NativeTrigger" }, menu: { ms: Menu, Ab: "NativeDropdown" }, colorful: { jI: Picker } };
  const source = (text: string) => ({ toString: () => text });
  const runtime: any = (id: string) => exports[id];
  runtime.m = {
    unrelated: source("unrelated(e,t,n){n.e(1)}"),
    loader: source(site
      ? 'loader(e,t,n){let s=l(async()=>(await Promise.all([n.e(11),n.e("settings-chunk")]).then(()=>n("settingsId"))).GeneralSettings)}'
      : "loader(e,t,n){}"),
  };
  runtime.c = { react: { exports: React }, reactAlias: { exports: React }, client: { exports: Client }, other: { exports: {} } };
  runtime.e = async (chunk: unknown) => {
    chunks.push(chunk);
    runtime.m.settingsId = source(lazy.settings);
    runtime.m.colorful = source(lazy.colorful);
  };
  return { runtime, chunks, Menu, Picker };
}

function page(body: string) {
  const dom = new JSDOM('<head><script type="module" src="https://app.test/entry.js"></script></head><body>' + body + "</body>",
    { runScripts: "outside-only" });
  const install = dom.window.eval("(" + installPageBridge.toString() + ")");
  const settle = () => new Promise(resolve => dom.window.setTimeout(resolve, 0));
  return { dom, install, settle };
}

test("project context menus get native color and hide actions while the bridge is active", async () => {
  const { dom, install } = page('<div data-app-action-sidebar-project-row data-app-action-sidebar-project-id="project"><span>Folder</span></div>');
  const { document, MouseEvent, KeyboardEvent } = dom.window;
  const header = document.querySelector("[data-app-action-sidebar-project-row]")!;
  const title = header.firstElementChild!;
  const stock = [{ id: "edit-project" }, { id: "project-actions-separator" }, { id: "remove-project" }];
  const original = () => stock;
  const actionsRef = { current: { getContextMenuItems: original } };
  (header as any).__reactFiber$test = {
    memoizedProps: {},
    return: { memoizedProps: { projectId: "project", actions: { props: { actionsRef } } }, return: null },
  };
  let selected = 0;
  header.addEventListener("codexdc:open-project-color", () => { selected++; });
  try {
    await install(true);
    const click = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    const fromContextMenu = () => title.dispatchEvent(click);
    assert.equal(fromContextMenu(), true);
    assert.equal(fromContextMenu(), true);
    const items: any[] = actionsRef.current.getContextMenuItems();
    assert.deepEqual(Array.from(items, item => item.id),
      ["edit-project", "codexdc-project-color", "codexdc-project-visibility", "project-actions-separator", "remove-project"]);
    assert.equal(stock.length, 3);
    assert.equal(items[1].message.defaultMessage, "Project color…");
    assert.equal(items[1].selectAfterClose, true);
    items[1].onSelect();
    assert.equal(selected, 1);

    let toggled = 0;
    header.addEventListener("codexdc:toggle-project-visibility", () => { toggled++; });
    const visibilityLabel = () => Array.from(actionsRef.current.getContextMenuItems() as any[])
      .find(item => item.id === "codexdc-project-visibility")?.message.defaultMessage;
    assert.equal(visibilityLabel(), "Hide project");
    items[2].onSelect();
    assert.equal(toggled, 1);
    const state = (value: unknown) => document.documentElement.setAttribute("data-codexdc-hidden-projects", JSON.stringify(value));
    state({ projects: { project: { label: "Folder", auto: true } } });
    assert.equal(visibilityLabel(), "Unhide project");
    state({ error: "Unsupported" });
    assert.equal(visibilityLabel(), undefined);
    document.documentElement.removeAttribute("data-codexdc-hidden-projects");

    const oldHandle = actionsRef.current;
    actionsRef.current = { getContextMenuItems: original };
    header.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
    assert.equal(oldHandle.getContextMenuItems, original);
    assert.equal(actionsRef.current.getContextMenuItems().length, 5);
    await install(false);
    assert.equal(actionsRef.current.getContextMenuItems, original);
    items[1].onSelect();
    assert.equal(selected, 1);
  } finally { dom.window.close(); }
});

test("linked project context menu wraps only its own nested actions ref", async () => {
  const { dom, install } = page('<div data-sidebar-project-container-id="project:local-id"><div data-app-action-sidebar-project-row data-app-action-sidebar-project-id="g-p-cloud"></div></div>');
  const header = dom.window.document.querySelector("[data-app-action-sidebar-project-row]")!;
  const original = () => [{ id: "settings" }];
  const handle = { getContextMenuItems: original };
  const menuProps = { linkedLocalProjectId: "different", ref: { current: handle } };
  const fragment = (children: unknown) => ({ type: Symbol.for("react.fragment"), props: { children } });
  (header as any).__reactFiber$test = { memoizedProps: {
    projectId: "g-p-cloud", actions: { props: { menu: fragment([null, fragment({ props: menuProps })]) } },
  } };
  try {
    await install(true);
    const open = () => header.dispatchEvent(new dom.window.MouseEvent("contextmenu", { bubbles: true }));
    open();
    assert.equal(handle.getContextMenuItems, original);
    menuProps.linkedLocalProjectId = "local-id";
    open();
    assert.deepEqual(Array.from(handle.getContextMenuItems(), item => item.id),
      ["codexdc-project-color", "codexdc-project-visibility", "settings"]);
    await install(false);
    assert.equal(handle.getContextMenuItems, original);
  } finally { dom.window.close(); }
});

test("native picker bridge loads Appearance modules once, sends edits and unmounts removed or disabled controls", async () => {
  const { dom, install, settle } = page("<div data-codexdc-custom-picker data-codexdc-custom-value='#123456'></div>");
  const win = dom.window;
  let mounts = 0;
  let unmounts = 0;
  let rendered: any;
  let changed = 0;
  const { runtime, chunks, Picker } = fakeRuntime({
    React: { createElement: (type: any, props: any) => ({ type, props }), useState() {}, version: "19.2.7" },
    Client: { createRoot() {
      mounts++;
      return { render(value: any) { rendered = value; }, unmount() { unmounts++; } };
    } },
  });
  const loads: string[] = [];
  try {
    await install(true, async (url: string) => { loads.push(url); return { __webpack_require__: runtime }; });
    const picker = win.document.querySelector("[data-codexdc-custom-picker]")!;
    picker.addEventListener("codexdc:project-custom-color", () => { changed++; });
    const request = async () => {
      picker.dispatchEvent(new win.Event("codexdc:project-color-picker", { bubbles: true }));
      await settle();
    };
    await request();
    await request();
    assert.deepEqual(chunks, [11, "settings-chunk"]);
    assert.deepEqual(loads, ["https://app.test/entry.js"]);
    assert.equal(picker.getAttribute("data-codexdc-picker-state"), "ready");
    assert.equal(mounts, 1);
    assert.equal(rendered.type, Picker);
    assert.equal(rendered.props.color, "#123456");
    rendered.props.onChange("#AA33BB");
    assert.equal(changed, 1);
    assert.equal(picker.getAttribute("data-codexdc-custom-value"), "#aa33bb");
    picker.remove();
    await settle();
    assert.equal(unmounts, 1);
    win.document.body.append(picker);
    await request();
    assert.equal(mounts, 2);
    await install(false);
    assert.equal(unmounts, 2);
    await request();
    assert.equal(mounts, 2);
  } finally { dom.window.close(); }
});

test("native picker bridge reports an unsupported build without a lazy Appearance import", async () => {
  const { dom, install, settle } = page("<div data-codexdc-custom-picker></div>");
  const { runtime } = fakeRuntime({
    React: { createElement() {}, useState() {}, version: "19.2.7" }, Client: { createRoot() {} }, site: false,
  });
  const error = dom.window.console.error;
  dom.window.console.error = () => {};
  try {
    await install(true, async () => ({ __webpack_require__: runtime }));
    const picker = dom.window.document.querySelector("div")!;
    picker.dispatchEvent(new dom.window.Event("codexdc:project-color-picker", { bubbles: true }));
    await settle();
    await settle();
    assert.equal(picker.getAttribute("data-codexdc-picker-state"), "error");
  } finally { dom.window.console.error = error; dom.window.close(); }
});

test("native picker bridge does not mount after an async load is disabled", async () => {
  const { dom, install, settle } = page("<div data-codexdc-custom-picker></div>");
  let finish: any;
  const pending = new Promise(resolve => { finish = resolve; });
  let mounts = 0;
  const { runtime } = fakeRuntime({
    React: { createElement() {}, useState() {}, version: "19.2.7" }, Client: { createRoot() { mounts++; } },
  });
  try {
    await install(true, () => pending);
    const picker = dom.window.document.querySelector("div")!;
    picker.dispatchEvent(new dom.window.Event("codexdc:project-color-picker", { bubbles: true }));
    await install(false);
    finish({ __webpack_require__: runtime });
    await settle();
    await settle();
    assert.equal(mounts, 0);
    assert.equal(picker.hasAttribute("data-codexdc-picker-state"), false);
  } finally { dom.window.close(); }
});

test("native dropdown bridge supports settingLabel, sends selections and uses the dialog portal", async () => {
  const { dom, install, settle } = page('<dialog><div data-codexdc-color-select data-codexdc-color-value="none" aria-label="Project color"></div></dialog>');
  const node = dom.window.document.querySelector("[data-codexdc-color-select]")!;
  node.setAttribute("data-codexdc-color-options", JSON.stringify([["none", "None", null], ["custom", "Custom…", null]]));
  let mounts = 0;
  let unmounts = 0;
  let tree: any;
  let selections = 0;
  const { runtime } = fakeRuntime({
    settingLabel: true,
    React: {
      createElement(type: any, props: any, ...children: any[]) {
        if (typeof type === "function") return type(props);
        return { type, props, children };
      },
      useState: (value: any) => [value, () => {}],
      useEffect: (callback: any) => callback(),
      version: "19.2.7",
    },
    Client: { createRoot() {
      mounts++;
      return { render(value: any) { tree = value; }, unmount() { unmounts++; } };
    } },
  });
  try {
    await install(true, async () => ({ __webpack_require__: runtime }));
    node.addEventListener("codexdc:project-color-selection", () => { selections++; });
    async function request() {
      node.dispatchEvent(new dom.window.Event("codexdc:project-color-select", { bubbles: true }));
      await settle();
    }
    await request();
    assert.equal(node.getAttribute("data-codexdc-picker-state"), "ready");
    assert.equal(tree.type, "NativeDropdown");
    assert.equal(tree.props.triggerButton.type, "NativeTrigger");
    assert.equal(tree.props.triggerButton.props.radius, "full");
    assert.equal(tree.props.portalContainer, node.closest("dialog"));
    const custom = tree.children[0].children[0].children[0][1];
    assert.equal(custom.type, "RadioItem");
    custom.props.onSelect();
    assert.equal(node.getAttribute("data-codexdc-color-value"), "custom");
    assert.equal(selections, 0, "Dispatch after the native menu restores focus");
    await settle();
    assert.equal(selections, 1);
    await request();
    assert.equal(mounts, 1);
    assert.equal(tree.children[0].children[0].props.value, "custom");
    await install(false);
    assert.equal(unmounts, 1);
  } finally { dom.window.close(); }
});

// Fiber chains as React builds them above sidebar rows: Activity rows carry
// their project group; Recents and pinned rows reach the sidebar provider's
// home container map above their entry, beyond isolated-world snapshots.
test("page bridge answers thread projects from Activity groups and the sidebar's home containers", async () => {
  const { dom, install } = page("");
  const doc = dom.window.document;
  function row(id: string, fiber: any) {
    const node = doc.createElement("div");
    node.setAttribute("data-app-action-sidebar-thread-row", "");
    node.setAttribute("data-app-action-sidebar-thread-id", id);
    (node as any)["__reactFiber$test"] = fiber;
    doc.body.append(node);
    return node;
  }
  const homes = new dom.window.Map([
    ["pinned-id", "project:dokiq"], ["remote-id", "project:ssh"], ["chat-id", "chats"],
  ]);
  const provider = { memoizedProps: { homeContainerIdByThreadId: homes }, return: null };
  const below = (entry: any) => {
    let fiber: any = { memoizedProps: { homeContainerIdByThreadId: homes }, return: null };
    for (let depth = 0; depth < 80; depth++) fiber = { memoizedProps: { depth }, return: fiber };
    return { memoizedProps: {}, return: { memoizedProps: { entry }, return: fiber } };
  };
  const ask = (node: Element) => {
    node.dispatchEvent(new dom.window.Event("codexdc:project-color-thread"));
    return JSON.parse(node.getAttribute("data-codexdc-project-thread")!);
  };
  try {
    let announced = 0;
    doc.addEventListener("codexdc:project-manager-bridge", () => { announced++; });
    await install(true, async () => { throw new Error("Thread lookups load no modules"); });
    assert.equal(announced, 1);
    const activity = row("local:a", { memoizedProps: { secondaryContent: { props: { projectGroup: { projectId: "p", projectKind: "remote" } } } }, return: provider });
    const pinned = row("local:pinned", below({ kind: "local", key: "local:pinned", conversationId: "pinned-id" }));
    const remote = row("remote:r", below({ kind: "remote", key: "remote:r", task: { id: "remote-id" } }));
    const chat = row("local:chat", below({ kind: "local", key: "local:chat", conversationId: "chat-id" }));
    const pending = row("local:pending", below({ kind: "local", key: "local:pending", conversationId: null }));
    assert.deepEqual(ask(activity), ["remote", "p"]);
    assert.deepEqual(ask(pinned), [null, "dokiq"]);
    assert.deepEqual(ask(remote), [null, "ssh"]);
    assert.equal(ask(chat), null);
    assert.equal(ask(pending), null);
    await install(false);
    pinned.removeAttribute("data-codexdc-project-thread");
    pinned.dispatchEvent(new dom.window.Event("codexdc:project-color-thread"));
    assert.equal(pinned.hasAttribute("data-codexdc-project-thread"), false);
  } finally { dom.window.close(); }
});

const chatRow = '<div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="local:one"><span>Chat</span></div>';

test("page bridge finds a chat's ID without reading its neighbors", async () => {
  const title = '<button class="conversation-header-control text-conversation-title">Chat</button>';
  const { dom, install } = page('<div role="list">' + chatRow + chatRow + "</div>" + title + title);
  const list = dom.window.document.querySelector("[role='list']")!;
  const [named, pending] = list.children as any;
  const above = { stateNode: list, memoizedProps: {}, return: { memoizedProps: { conversationId: "open-chat" }, return: null } };
  named.__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { entry: { conversationId: "real" } }, return: above } };
  pending.__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { entry: { conversationId: null } }, return: above } };
  const [open, starting] = dom.window.document.querySelectorAll("button") as any;
  const outside = { memoizedProps: { conversationId: "other" }, return: null };
  open.__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { conversationId: "open-chat" }, return: outside } };
  starting.__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { conversationId: null }, return: outside } };
  try {
    await install(true);
    for (const node of [named, pending, open, starting]) node.dispatchEvent(new dom.window.Event("codexdc:chat-id"));
    assert.equal(named.getAttribute("data-codexdc-chat-id"), "real");
    assert.equal(pending.hasAttribute("data-codexdc-chat-id"), false);
    assert.equal(open.getAttribute("data-codexdc-chat-id"), "open-chat");
    assert.equal(starting.hasAttribute("data-codexdc-chat-id"), false);
  } finally { await install(false); dom.window.close(); }
});

test("operating system chat menus get an icon action while the bridge is active", async () => {
  const { dom, install } = page(chatRow);
  const win = dom.window as any;
  const row = win.document.querySelector("[data-app-action-sidebar-thread-row]")!;
  const shown: string[][] = [];
  let answer: unknown = { id: "codexdc-chat-icon" };
  const original = async (items: any[], position: unknown) => {
    shown.push(Array.from(items, item => item.id));
    assert.deepEqual(position, { x: 1, y: 2 });
    return answer;
  };
  win.showNativeContextMenu = original;
  let chosen = 0;
  row.addEventListener("codexdc:choose-chat-icon", () => { chosen++; });
  const open = () => row.firstElementChild.dispatchEvent(new win.MouseEvent("contextmenu", { bubbles: true }));
  const show = (...ids: string[]) => win.showNativeContextMenu(ids.map(id => ({ id })), { x: 1, y: 2 });
  try {
    await install(true);
    assert.equal(win.showNativeContextMenu, original);
    open();
    assert.equal((await show("pin", "rename-thread", "archive")).id, null);
    assert.deepEqual(shown.pop(), ["pin", "rename-thread", "codexdc-chat-icon", "archive"]);
    assert.equal(chosen, 1);
    answer = { id: "archive" };
    open();
    assert.equal(await show("rename-thread", "archive"), answer);
    assert.equal(chosen, 1);
    shown.length = 0;
    await show("rename-thread");
    assert.deepEqual(shown.pop(), ["rename-thread"], "Another menu that no chat opened");
    open();
    await show("archive");
    assert.deepEqual(shown.pop(), ["archive"], "Several chats are selected");
    await install(false);
    assert.equal(win.showNativeContextMenu, original);
  } finally { dom.window.close(); }
});

test("emoji picker bridge mounts Codex's picker with the sidebar's contexts and reports choices", async () => {
  const { dom, install, settle } = page("<aside data-app-action-sidebar-scroll></aside><div data-codexdc-emoji-picker data-codexdc-emoji='🚀'></div>");
  const win = dom.window;
  const node = win.document.querySelector("[data-codexdc-emoji-picker]")!;
  const sidebar = win.document.querySelector("aside") as any;
  sidebar.__reactFiber$test = { tag: 5, memoizedProps: {}, return: {
    tag: 10, type: "Inner", memoizedProps: { value: 1 }, return: { tag: 10, type: "Outer", memoizedProps: { value: 2 }, return: null },
  } };
  const React = { version: "test", useState() {}, createElement: (type: any, props: any, ...children: any[]) => ({ type, props, children }) };
  let rendered: any;
  let unmounts = 0;
  const Client = { createRoot: () => ({ render(element: any) { rendered = element; }, unmount() { unmounts++; } }) };
  const { runtime } = fakeRuntime({ React, Client });
  const Picker = () => null;
  const load = (id: string) => id === "emoji" ? { T: Picker } : runtime(id);
  Object.assign(load, runtime);
  runtime.m.emoji = { toString: () => 'emoji(e,t,n){l(async()=>(await n.e(1)).SymbolBrowser,{suspendToParent:!0})}' };
  const choices: (string | null)[] = [];
  node.addEventListener("codexdc:emoji-selected", () => choices.push(node.getAttribute("data-codexdc-emoji")));
  const request = async () => { node.dispatchEvent(new win.Event("codexdc:emoji-picker", { bubbles: true })); await settle(); };
  try {
    await install(true, async () => ({ __webpack_require__: load }));
    await request();
    assert.equal(node.getAttribute("data-codexdc-picker-state"), "ready");
    assert.deepEqual([rendered.type, rendered.props.value], ["Outer", 2]);
    const inner = rendered.children[0];
    assert.deepEqual([inner.type, inner.props.value], ["Inner", 1]);
    const picker = inner.children[0];
    assert.equal(picker.type, Picker);
    assert.deepEqual(Array.from(picker.props.capabilities.emoji.selectedEmojis), ["🚀"]);
    picker.props.onSelect({ kind: "emoji", value: "😄" });
    picker.props.onClear();
    assert.deepEqual(choices, ["😄", ""]);
    await request();
    assert.equal(rendered.children[0].children[0].props.onClear, undefined, "Nothing to clear");
    await install(false);
    assert.equal(unmounts, 1);
  } finally { dom.window.close(); }
});

test("emoji picker bridge reports a build without the picker", async () => {
  const { dom, install, settle } = page("<aside data-app-action-sidebar-scroll></aside><div data-codexdc-emoji-picker data-codexdc-emoji=''></div>");
  const node = dom.window.document.querySelector("[data-codexdc-emoji-picker]")!;
  dom.window.console.error = () => {};
  const { runtime } = fakeRuntime({ React: { version: "test", useState() {}, createElement() {} }, Client: { createRoot() {} } });
  try {
    await install(true, async () => ({ __webpack_require__: runtime }));
    node.dispatchEvent(new dom.window.Event("codexdc:emoji-picker", { bubbles: true }));
    await settle();
    assert.equal(node.getAttribute("data-codexdc-picker-state"), "error");
  } finally { await install(false); dom.window.close(); }
});
