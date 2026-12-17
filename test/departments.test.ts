import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { createSidebar } = require("../tweaks/departments/index.js").__test;
const project = JSON.stringify(["local", "project:local-folder"]);
const chat = (id: string) => JSON.stringify(["local", "local:" + id]);
const role = (role: string, title: string) => ({ role, title, route: "/local/test" });

function fixture() {
  const dom = new JSDOM('<aside data-app-action-sidebar-scroll></aside>', { pretendToBeVisual:true });
  const doc = dom.window.document;
  const aside = doc.querySelector("aside")!;
  function group(id: string) {
    const node = doc.createElement("div");
    node.dataset.sidebarProjectKind = "local";
    node.dataset.sidebarProjectContainerId = "project:" + id;
    node.innerHTML = '<div role="button" data-app-action-sidebar-project-row data-app-action-sidebar-project-label="Same name" data-app-action-sidebar-project-id="cloud-id" data-app-action-sidebar-project-collapsed="false"><span><button aria-haspopup="menu"></button></span></div><div role="list"></div>';
    aside.append(node);
    return node;
  }
  const folder = group("local-folder"), other = group("another-folder");
  function row(id: string, title: string, parent = folder) {
    const item = doc.createElement("div");
    item.setAttribute("role", "listitem");
    item.innerHTML = '<div data-app-action-sidebar-thread-row><button data-interactive-row-button><span data-thread-title></span></button></div>';
    const row = item.firstElementChild as HTMLElement;
    Object.assign(row.dataset, { appActionSidebarThreadId: "local:" + id, appActionSidebarThreadHostId: "local", appActionSidebarThreadTitle: title });
    row.querySelector("span")!.textContent = title;
    parent.querySelector("[role=list]")!.append(item);
    return row;
  }
  const primary = row("director", "A - Director"), worker = row("engineering", "S - Engineering"), none = row("chat", "Notes");
  const unrelated = row("engineering", "Independent", other);
  let settings: any;
  const calls: any[] = [];
  const api = {
    settings:{ register(section: any) { settings = section; return { unregister() {} }; } },
    ipc:{ invoke: async (...args: any[]) => { calls.push(args); return {}; }, send: (...args: any[]) => calls.push(args) },
    log: { error: assert.fail },
  };
  const start = () => createSidebar(api, doc, { version:0, projects:{}, pattern:"" });
  return { dom, doc, folder, primary, worker, none, unrelated, calls, start, settings: () => settings,
    frame: () => new Promise(resolve => dom.window.requestAnimationFrame(resolve)) };
}

test("compact role projection, statuses, native navigation, full list, collapse and cleanup", async () => {
  const f = fixture(), ui = f.start();
  try {
    assert.equal(f.doc.querySelector("[data-departments-ui]"), null);
    ui.update({version:1,pattern:"^[AS]\\s*-\\s*",projects:{[project]:{
      [chat("director")]:role("Primary","A - Director"), [chat("engineering")]:role("Worker","S - Engineering"),
      [chat("older")]:role("Primary","A - Older"),
    }}});
    f.worker.dataset.sidebarIndicator = "working";
    await f.frame();
    const tile = f.folder.querySelector<HTMLButtonElement>(".departments-worker")!;
    assert.equal(tile.hasAttribute("title"), false);
    assert.equal(tile.firstElementChild?.textContent, "Engineering");
    assert.equal(tile.getAttribute("aria-label"), "Engineering · Working");
    assert.equal(f.primary.querySelector("[data-thread-title]")?.getAttribute("data-departments-short"), "Director");
    assert.ok(f.none.parentElement!.hasAttribute("data-departments-hidden"));
    assert.ok(f.worker.parentElement!.hasAttribute("data-departments-hidden"));
    assert.equal(f.unrelated.closest("[data-departments-hidden]"), null);
    let opened = 0;
    f.worker.querySelector("button")!.onclick = () => { opened++; };
    tile.click();
    assert.equal(opened, 1);
    const old = f.folder.querySelector<HTMLButtonElement>(".departments-fallback")!;
    assert.equal(old.textContent, "Older");
    old.click();
    assert.deepEqual(f.calls.pop(), ["open",project,chat("older")]);
    for (const [indicator, expected] of [["error","Engineering · Error"],["unread","Engineering"],["needsInput","Engineering"]]) {
      f.worker.dataset.sidebarIndicator = indicator;
      await new Promise(resolve => setTimeout(resolve, 30));
      assert.equal(tile.getAttribute("aria-label"), expected);
    }
    const toggle = f.folder.querySelector<HTMLButtonElement>(".departments-toggle")!;
    toggle.click(); await f.frame();
    assert.equal(f.folder.querySelector(".departments-worker"), null);
    assert.equal(f.folder.querySelector("[data-departments-hidden]"), null);
    assert.equal(f.folder.querySelectorAll(".departments-fallback").length, 1);
    toggle.click(); await f.frame();
    f.folder.querySelector<HTMLElement>("[data-app-action-sidebar-project-row]")!.dataset.appActionSidebarProjectCollapsed = "true";
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(f.folder.querySelector(".departments-panel"), null);
    ui.update({version:2, projects:{}, pattern:""}); await f.frame();
    assert.equal(f.folder.querySelector("[data-departments-hidden],[data-departments-ui],[data-departments-short]"), null);
  } finally { ui.stop(); f.dom.window.close(); }
});

test("short titles preserve the native chat title layout and its original text", async () => {
  const f = fixture();
  const viewport = f.primary.querySelector("[data-thread-title]")!;
  viewport.innerHTML = '<span><span data-marquee-content><span dir="auto"><span>A - Director</span></span></span></span>';
  const label = viewport.querySelector("[dir]")!;
  const ui = f.start();
  try {
    const projects = { [project]: { [chat("director")]: role("Primary", "A - Director") } };
    ui.update({version:1, pattern:"^[AS]\\s*-\\s*", projects});
    await f.frame();
    assert.equal(viewport.hasAttribute("data-departments-short"), false);
    assert.equal(label.getAttribute("data-departments-short"), "Director");
    assert.equal(label.textContent, "A - Director");
    ui.update({version:2, pattern:"", projects});
    await f.frame();
    assert.equal(label.hasAttribute("data-departments-short"), false);
    assert.equal(label.textContent, "A - Director");
  } finally { ui.stop(); f.dom.window.close(); }
});

test("compact workers remove native list padding and the whole pagination row until expanded", async () => {
  const f = fixture();
  const list = f.folder.querySelector('[role="list"]')!;
  const wrapper = f.doc.createElement("div"), body = f.doc.createElement("div");
  wrapper.style.paddingBottom = "8px";
  body.dataset.appActionSidebarProjectListId = "local-folder";
  list.replaceWith(wrapper);
  wrapper.append(body);
  body.append(list);
  const pager = f.doc.createElement("div");
  pager.dataset.sidebarProjectDropZone = "project-pagination";
  pager.innerHTML = "<button>Show more</button>";
  list.append(pager);
  const ui = f.start();
  try {
    ui.update({version:1, pattern:"", projects:{[project]:{
      [chat("director")]:role("Primary","A - Director"), [chat("engineering")]:role("Worker","S - Engineering"),
    }}});
    await f.frame();
    assert.ok(wrapper.hasAttribute("data-departments-list-end"));
    assert.ok(pager.hasAttribute("data-departments-hidden"));
    f.folder.querySelector<HTMLButtonElement>(".departments-toggle")!.click();
    await f.frame();
    assert.equal(wrapper.hasAttribute("data-departments-list-end"), false);
    assert.equal(wrapper.style.paddingBottom, "8px");
    assert.equal(pager.hasAttribute("data-departments-hidden"), false);
  } finally { ui.stop(); f.dom.window.close(); }
});

test("assignments use chat and project IDs from the row, via settings or the native context gesture", () => {
  const f = fixture(), ui = f.start();
  try {
    const root = f.doc.createElement("section");
    f.settings().render(root);
    const roleField = [...root.querySelectorAll("label")].find(l => l.textContent?.startsWith("A - Director"))!.querySelector("select")!;
    roleField.value = "Primary";
    roleField.dispatchEvent(new f.dom.window.Event("change"));
    const target = {project, chat:chat("director"), title:"A - Director"};
    assert.deepEqual(f.calls.pop(), ["assign",target,"Primary"]);
    f.primary.dispatchEvent(new f.dom.window.MouseEvent("contextmenu", { bubbles:true, clientX:5, clientY:8 }));
    assert.deepEqual(f.calls.pop(), ["context",{target,x:5,y:8}]);
    root.querySelector("input")!.value = "[";
    root.querySelector("button")!.click();
    assert.ok(root.textContent!.includes("Invalid regular expression"));
  } finally { ui.stop(); f.dom.window.close(); }
});

test("the chat role follows a delayed or rebuilt menu and stays scoped to the opening chat", async () => {
  const f = fixture(), ui = f.start();
  const { document, MouseEvent, KeyboardEvent } = f.dom.window;
  const wait = () => new Promise(resolve => setImmediate(resolve));
  function stockMenu(state = "open") {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.dataset.state = state;
    menu.innerHTML = '<div role="menuitem"><span class="flex w-full"><span data-leading-icon-slot="menu" class="native-icon"></span><span>Rename</span></span></div>';
    document.body.append(menu);
    return menu;
  }
  const item = (menu: Element) => menu.querySelector<HTMLButtonElement>("[data-departments-ui]");
  try {
    const unrelated = stockMenu();
    f.primary.dispatchEvent(new MouseEvent("contextmenu", { bubbles:true, clientX:5, clientY:8 }));
    const menu = stockMenu("closed");
    await wait();
    assert.equal(item(unrelated), null);
    assert.equal(item(menu), null);
    menu.dataset.state = "open";
    await wait();
    assert.ok(item(menu));
    assert.equal(item(menu)!.querySelector(".native-icon svg")?.getAttribute("width"), "16");
    assert.equal(item(menu)!.querySelector(".w-full .truncate")?.textContent, "Department role…");
    menu.replaceChildren(menu.firstElementChild!);
    await wait();
    assert.ok(item(menu));
    const replacement = stockMenu();
    menu.remove();
    await wait();
    assert.equal(replacement.querySelectorAll("[data-departments-ui]").length, 1);
    item(replacement)!.click();
    assert.deepEqual(f.calls.pop(), ["choose", { project, chat:chat("director"), title:"A - Director" }]);
    replacement.remove();
    const more = document.createElement("button");
    more.setAttribute("aria-haspopup", "menu");
    f.worker.append(more);
    for (const event of [new MouseEvent("click", {bubbles:true}), new KeyboardEvent("keydown", {bubbles:true, key:"Enter"})]) {
      more.dispatchEvent(event);
      const actions = stockMenu();
      await wait();
      item(actions)!.click();
      assert.deepEqual(f.calls.pop(), ["choose", { project, chat:chat("engineering"), title:"S - Engineering" }]);
      actions.remove();
    }
    document.body.dispatchEvent(new MouseEvent("pointerdown", {bubbles:true}));
    const other = stockMenu();
    await wait();
    assert.equal(item(other), null);
  } finally { ui.stop(); f.dom.window.close(); }
});

test("native menu keeps stock actions, roles survive restart, and navigation works beyond the visible page", async () => {
  const file = require.resolve("../tweaks/departments/main.js");
  const data = new Map(), handlers = new Map(), listeners = new Map(), messages: any[] = [];
  const wc = { isDestroyed:()=>false, getURL:()=>"app://-/index.html", getZoomFactor:()=>1,
    executeJavaScript:async()=>"/local/older", send:(...args:any[])=>messages.push(args) };
  class Menu { items:any[] = []; append(i:any){this.items.push(i);} popup(_options:unknown){} }
  const nativePopup = Menu.prototype.popup;
  const electron = { Menu, MenuItem:class {constructor(item:unknown){Object.assign(this,item);}}, webContents:{getAllWebContents:()=>[wc]},
    ipcMain:{handle:handlers.set.bind(handlers),removeHandler:handlers.delete.bind(handlers),on:listeners.set.bind(listeners),removeListener:listeners.delete.bind(listeners)} };
  const mod = {exports:{} as any};
  runInNewContext(readFileSync(file,"utf8"),{module:mod,require:()=>electron});
  const api = {storage:{get:(k:string,d:any)=>data.get(k)??d,set:data.set.bind(data)},log:{error:assert.fail}};
  const channel = "codexpp:local.departments:", event = {sender:wc}, target = {project,chat:chat("older"),title:"S - Older"};
  const invoke = (name:string,...args:any[])=>handlers.get(channel+name)(event,...args);
  let main = mod.exports.start(api);
  try {
    listeners.get(channel+"context")(event,{target,x:5,y:8});
    const menu = new Menu(); menu.append({label:"Rename"});
    menu.popup({window:{webContents:wc},x:5,y:8});
    assert.equal(menu.items[0].label,"Rename");
    const choices = menu.items[2].submenu;
    assert.equal(choices.find((r:any)=>r.label==="None").checked,true);
    choices.find((r:any)=>r.label==="Worker").click();
    await new Promise(resolve=>setImmediate(resolve));
    main.stop(); main=mod.exports.start(api);
    assert.equal(invoke("load").projects[project][target.chat].role,"Worker");
    invoke("open",project,target.chat);
    assert.equal(messages.at(-1)[1].path,"/local/older");
    await invoke("assign",target,"None");
    assert.equal(Object.keys(invoke("load").projects).length,0);
    assert.throws(()=>invoke("pattern","["));
  } finally { main.stop(); assert.equal(Menu.prototype.popup,nativePopup); }
});
