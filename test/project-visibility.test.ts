import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { installProjectVisibility } = require("../tweaks/project-manager/project-visibility.js");
const DAY = 864e5;
const DIRTY = 4;
const RESOLVE = Symbol("maitai.resolveFamilyMemberInternal");

// The parts of Codex's signal graph that the sidebar projection relies on.
function createGraph() {
  let reader: any;
  let depth = 0;
  const pending = new Set<() => void>();
  const track = (signal: any) => { if (reader) signal.subs.add(reader); };
  function changed(signal: any) {
    for (const sub of signal.subs) {
      if (typeof sub === "function") pending.add(sub);
      else if (!(sub.flags & DIRTY)) { sub.flags |= DIRTY; changed(sub); }
    }
    if (depth === 0) flush();
  }
  function flush() { for (const run of [...pending]) { pending.delete(run); run(); } }
  return {
    signal$: (_key: unknown, value: any) => ({
      kind: "signal", subs: new Set(),
      get() { track(this); return value; }, latest: () => value,
      set(next: any) { if (next !== value) { value = next; changed(this); } },
    }),
    derived$: (_key: unknown, getter: () => unknown) => ({
      kind: "derived", subs: new Set(), flags: DIRTY, getter, last: undefined as unknown,
      get() { track(this); return this.latest(); },
      latest() {
        if (this.flags & DIRTY) {
          this.flags &= ~DIRTY;
          const outer = reader;
          reader = this;
          try { this.last = this.getter(); } finally { reader = outer; }
        }
        return this.last;
      },
    }),
    batch(run: () => void) { depth++; try { run(); } finally { if (--depth === 0) flush(); } },
  };
}

const now = Date.now();
const ago = (days: number) => now - days * DAY;
const local = (id: string, createdAt: number | null = ago(100)) =>
  ({ projectKind: "local", projectId: id, label: "Name " + id, threadKeys: [], projectCreatedAt: createdAt });
const chat = (id: string, projectKey: string | null, recencyAt: number, pinned = false) =>
  ({ key: "codex:thread:" + id, kind: "conversation", projectKey, recencyAt, pinned });
const cloud = (id: string) => ({ project: { gizmo: { id, display: { name: "Cloud " + id } } } });

function sidebarValue() {
  const projectKeys = ["fresh", "old", "unloaded", "empty", "new", "offline"].map(id => "codex:project:" + id);
  const chats = [
    chat("a", "codex:project:fresh", ago(1)), chat("b", "codex:project:old", ago(20)),
    chat("c", null, ago(50)), chat("d", "chatgpt:project:g-p-linked", ago(60)), chat("e", "codex:project:unloaded", ago(40)),
  ];
  return {
    mode: "project",
    orderedPinnedProjectGroups: [local("pinned")],
    allCodexProjectGroups: [local("fresh"), local("old"), local("unloaded"), local("empty"), local("new", ago(2)), local("offline")],
    codexProjectGroups: [local("fresh"), local("old"), local("unloaded"), local("empty"), local("new", ago(2)), local("offline")],
    chatGptProjectTargets: [cloud("g-p-linked"), cloud("g-p-cloud")],
    linkedLocalProjectIdByChatGptProjectId: new Map([["g-p-linked", "linked"]]),
    visibleCustomSections: [{ id: "one", itemKeys: ["codex:project:old", "codex:thread:b"] }],
    hasFilteredProjects: false,
    entries: [...chats, chat("p", null, ago(70), true), chat("local:p", null, ago(70), true)],
    layout: {
      projectKeys: [...projectKeys, "chatgpt:project:g-p-linked", "chatgpt:project:g-p-cloud"],
      pinnedKeys: ["codex:project:pinned", "codex:thread:p"],
      chatKeys: chats.map(entry => entry.key), projectChatKeys: ["codex:thread:a", "codex:thread:b"],
    },
  };
}

function setup({ projectionSource }: { projectionSource?: string } = {}) {
  const dom = new JSDOM('<head><script type="module" src="https://app.test/entry.js"></script></head><body><aside data-app-action-sidebar-scroll></aside></body>',
    { runScripts: "outside-only", url: "https://app.test/index.html" });
  const win = dom.window as any;
  const doc = win.document as Document;
  const graph = createGraph();
  const scope = { __scopeBrand: "AppScope", id: Symbol() };
  const node = { token: scope, graph, familyBindings: new Map() };
  const chain = new win.Map([[scope.id, node]]);
  const source = graph.signal$(null, sidebarValue());
  const family = (create: (options: any) => any) => {
    const self: any = {
      kind: "readable-family", scope,
      resolve: (owner: any, scopes: any, options: any) => self[RESOLVE](owner, scopes, options).value,
      [RESOLVE](owner: any, _scopes: any, options: any) {
        if (!owner.familyBindings.has(self)) owner.familyBindings.set(self, new Map());
        const members = owner.familyBindings.get(self);
        if (!members.has(options)) members.set(options, { value: create(options) });
        return members.get(options);
      },
    };
    return self;
  };
  const projection = family(({ chatGptSource }) => graph.derived$(null, () =>
    chatGptSource?.projects.length === 0 ? { ...source.get(), chatGptProjectTargets: [] } : source.get()));
  const activitySource = graph.signal$(null, null as any);
  const activity = family(() => graph.derived$(null, () => activitySource.get()));
  // Newest chats by project. "unloaded" has one the sidebar has not loaded.
  const newest: Record<string, number | null> = {
    fresh: ago(1), old: ago(20), unloaded: ago(3), empty: null, new: null, offline: ago(90),
  };
  const requests: any[] = [];
  const scopes = family(id => graph.signal$(null, { hostIds: [id === "offline" ? "ssh" : "local"], filter: { id } }));
  const reader = {
    hostIds: ["local"], waitForInitialMaterialization: async () => {},
    service: { async readPage(request: any) {
      requests.push(request);
      const time = newest[request.filter.id];
      return { entries: time ? [{ sourceRecencyAt: time / 1000 }] : [], nextCursor: null };
    } },
  };
  const catalog = { C: { cache: "signal", resolve: () => graph.signal$(null, reader) }, z: { cache: "cached" }, k() {} };
  // The open chat, the open ChatGPT project, and the projects of loaded chats.
  const openChat = graph.signal$(null, "local:start");
  const route = graph.signal$(null, undefined);
  const chatProjects = graph.signal$(null, {});
  const current = { cache: "cached", scope, resolve: () => openChat };
  const pathname = { cache: "signal", scope, resolve: () => route };
  const chatProject = family(({ threadId }) => graph.derived$(null, () => chatProjects.get()[threadId]));
  const runtime: any = Object.assign(() => {}, { m: {
    projection: projectionSource ?? "(e,t,n){let eP=r.Q(F.u,(e,t)=>1),eN=r.Q(F.u,(e,t,{get:n})=>({customSectionRecency:1,visibleAccountPlacements:2}));n.d(t,{},{C:eP,O:eN})}",
    activity: "(e,t,n){n.d(t,{Q:()=>eU,I:()=>eO});let eF=f.i(z.u,(e,{get:t})=>[]),eO=f.i(z.u,(e,{get:t})=>({beforeRecents:1,relativeDay:2})),eU=f.i(z.u,(e,{get:t})=>t(Y).visibleItemCount)}",
    scopes: "(e,t,n){n.d(t,{q:()=>w});let w=a.i(d.u,(e,{get:t})=>t.forProject(e)),T=SIDEBAR_PROJECT_THREAD_ORDERS}",
    catalog: "(e,t,n){ambiguousConversationIds;hasUnreadTurn;({initialized:!1})}",
    openChat: '(e,t,n){let S=E.m("sidebar-organize-mode-v1",void 0),Q=r.l(g.u,(e,{get:t})=>e.derived$(null,()=>{let e=t(h.x)?.pathname;return null==e?null:t(Y,e)}));n.d(t,{},{S:S,o:Q})}',
    chatProject: '(e,t,n){let q=r.Q(_.u,(e,t,{get:n})=>e.derived$(null,()=>n(H,S.z(r??u.uL("missing-conversation"))))),B="sidebar_workspace_task_groups_task_dirs";n.d(t,{},{f:q})}',
    openProject: '(e,t,n){n.d(t,{},{D:c,H:function(e){let t=e.get(s.x)?.pathname;if(null==t)return;let n=i.Q7("/g/:gizmoId/*",t)?.params.gizmoId}})}',
  }, c: {
    projection: { exports: { O: projection } }, activity: { exports: { I: activity } },
    scopes: { exports: { q: scopes } }, catalog: { exports: catalog },
    openChat: { exports: { o: current } }, chatProject: { exports: { f: chatProject } },
    openProject: { exports: { H: (store: any) => store.get(pathname) } },
  } });
  const install = win.eval("(" + installProjectVisibility + ")");
  const configure = (settings: object) => {
    doc.documentElement.setAttribute("data-codexdc-project-visibility",
      JSON.stringify({ hidden: [], shown: {}, days: null, show: false, ...settings }));
    doc.dispatchEvent(new win.Event("codexdc:project-visibility"));
  };
  const mountedOptions = { recentChatFilters: null, getSavedArtifact: undefined };
  return {
    win, doc, graph, node, chain, source, projection, newest, requests, configure, mountedOptions,
    openChat, route, chatProjects, activity, activitySource,
    install: (enabled = true) => install(enabled, async () => ({ __webpack_require__: runtime })),
    read: (options: object = mountedOptions) => projection.resolve(node, chain, options).latest() as ReturnType<typeof sidebarValue>,
    readActivity: () => activity.resolve(node, chain, "codex").latest(),
    hidden: () => JSON.parse(doc.documentElement.getAttribute("data-codexdc-hidden-projects") ?? "null"),
    opened: () => {
      const id = doc.documentElement.getAttribute("data-codexdc-opened-project");
      doc.documentElement.removeAttribute("data-codexdc-opened-project");
      return id;
    },
    tick: () => new Promise(resolve => setTimeout(resolve, 1050)),
    settle: () => new Promise(resolve => setTimeout(resolve, 5)),
    async cleanup() { await install(false); win.close(); },
  };
}

test("hiding a project by hand removes it and its chats, and leaves pinned chats and sections alone", async () => {
  const h = setup();
  try {
    h.configure({ hidden: ["old", "pinned", "linked"] });
    await h.install();
    const value = h.read();
    assert.deepEqual([...value.layout.projectKeys], ["codex:project:fresh", "codex:project:unloaded", "codex:project:empty",
      "codex:project:new", "codex:project:offline", "chatgpt:project:g-p-cloud"]);
    assert.deepEqual([...value.layout.pinnedKeys], ["codex:thread:p"]);
    assert.deepEqual([...value.layout.chatKeys], ["codex:thread:a", "codex:thread:c", "codex:thread:e"]);
    assert.deepEqual([...value.layout.projectChatKeys], ["codex:thread:a"]);
    assert.deepEqual(value.chatGptProjectTargets.map(target => target.project.gizmo.id), ["g-p-cloud"]);
    assert.equal(value.hasFilteredProjects, true);
    assert.deepEqual(value.visibleCustomSections[0].itemKeys, ["codex:project:old", "codex:thread:b"]);
    await h.settle();
    assert.deepEqual(h.hidden().projects, {
      pinned: { label: "Name pinned", auto: false }, old: { label: "Name old", auto: false },
      linked: { label: "Cloud g-p-linked", auto: false },
    });
    assert.equal(h.requests.length, 0, "Automatic hiding is off");

    h.configure({ hidden: ["old"], show: true });
    assert.equal(h.read(), h.source.latest(), "Showing hidden projects uses the app's own value");
    assert.deepEqual(Object.keys(h.hidden().projects), ["old"]);
  } finally { await h.cleanup(); }
});

test("reordering, search and other views keep the complete list", async () => {
  const h = setup();
  try {
    h.configure({ hidden: ["old"] });
    await h.install();
    assert.equal(h.read({ recentChatFilters: null, includeAllProjects: true }), h.source.latest());
    assert.equal(h.read({ mode: "list" }), h.source.latest());
    h.source.set({ ...sidebarValue(), mode: "list" });
    assert.equal(h.read(), h.source.latest());
    await h.settle();
    assert.deepEqual(h.hidden().projects, {}, "The button is absent where nothing is hidden");
  } finally { await h.cleanup(); }
});

// The key of a chat created since the app started differs from its conversation.
const task = (id: string) => ({ kind: "task", threadEntry: { key: "local:" + id, conversationId: "conversation-" + id } });
const cloudChat = (id: string, gizmo: string | null) =>
  ({ kind: "chatgpt", source: "server", conversation: { id, gizmo_id: gizmo } });
const names = (items: any[]) => [...items].map(item =>
  item.threadEntry?.key.slice("local:".length) ?? item.conversation?.id ?? item.conversationId);
const layout = (value: any) => [...value.sections].map((section: any) => [section.kind, ...names(section.items)]);
// As Codex builds it, with every section cut off at the page size.
function activityValue({ priority, pinned, days, limit, collapsed = false }:
  { priority: any[]; pinned: any[]; days: any[][]; limit: number; collapsed?: boolean }) {
  const visibleItems: any[] = [];
  const take = (items: any[]) => {
    const taken = items.slice(0, limit - visibleItems.length);
    visibleItems.push(...taken);
    return taken;
  };
  const recent = days.map((items, index) => ({ dayStart: index, relativeDay: null, items }));
  const sections: any[] = [{ kind: "priority", dayStart: null, items: take(priority) },
    { kind: "pinned", dayStart: null, items: collapsed ? pinned : take(pinned) }];
  for (const group of recent) {
    const items = take(group.items);
    if (items.length) sections.push({ ...group, kind: "recent", items });
  }
  const beforeRecents = priority.length + (collapsed ? 0 : pinned.length);
  return { sections, visibleItems, beforeRecents, recent, loadedCount: beforeRecents + days.flat().length };
}

test("Activity view leaves out chats of hidden projects and fills the page", async () => {
  const h = setup();
  try {
    h.chatProjects.set({
      a: { projectId: "fresh" }, a2: { projectId: "fresh" }, b: { projectId: "old" }, b2: { projectId: "old" },
      b3: { projectId: "old" }, p: { projectId: "old" }, c: null, d: { projectId: "linked" },
    });
    h.configure({ hidden: ["old", "linked", "g-p-cloud"] });
    await h.install();
    assert.equal(h.readActivity(), null, "Activity view is off");
    h.read();
    const optimistic = { kind: "chatgpt", source: "optimistic", conversationId: "x" };
    const value = activityValue({
      priority: [task("b"), task("a")], pinned: [task("p")], limit: 5,
      days: [[task("b2"), task("c"), cloudChat("g1", "g-p-cloud")], [task("b3")],
        [cloudChat("g2", "g-p-linked"), cloudChat("g3", null), task("d"), optimistic, task("a2")]],
    });
    h.activitySource.set(value);
    const filtered = h.readActivity();
    assert.deepEqual(layout(filtered), [["priority", "a"], ["pinned", "p"], ["recent", "c"], ["recent", "g3", "x"]]);
    assert.deepEqual(names(filtered.visibleItems), ["a", "p", "c", "g3", "x"]);
    assert.equal(filtered.beforeRecents, 2);
    assert.equal(filtered.loadedCount, 6, "One more chat is available for the next page");
    await h.settle();
    assert.deepEqual(Object.keys(h.hidden().projects), ["old", "linked", "g-p-cloud"], "ChatGPT projects the sidebar listed still count");

    h.configure({ hidden: ["old"], show: true });
    assert.equal(h.readActivity(), value);
    h.configure({});
    assert.equal(h.readActivity(), value);
  } finally { await h.cleanup(); }
});

test("Activity view keeps a pinned chat that needs attention, and a collapsed pinned section", async () => {
  const h = setup();
  try {
    h.chatProjects.set({ p: { projectId: "old" }, q: { projectId: "old" }, a: { projectId: "fresh" }, b: { projectId: "old" } });
    h.configure({ hidden: ["old"] });
    await h.install();
    h.activitySource.set(activityValue({ priority: [task("p"), task("b")], pinned: [task("q")], days: [[task("a")]], limit: 10, collapsed: true }));
    const value = h.readActivity();
    assert.deepEqual(layout(value), [["priority", "p"], ["pinned", "q"], ["recent", "a"]]);
    assert.deepEqual(names(value.visibleItems), ["p", "a"]);
    assert.equal(value.loadedCount, 2);
  } finally { await h.cleanup(); }
});

test("Activity view hides unused projects when the sidebar is organized as a list", async () => {
  const h = setup();
  try {
    h.chatProjects.set({ a: { projectId: "fresh" }, b: { projectId: "old" } });
    h.configure({ days: 14 });
    await h.install();
    h.activitySource.set(activityValue({ priority: [], pinned: [], days: [[task("a"), task("b")]], limit: 10 }));
    assert.deepEqual(names(h.readActivity().visibleItems), ["a", "b"], "Nothing hides before the catalog answers");
    // Only a projection that asks for projects returns them in this layout.
    assert.ok([...h.node.familyBindings.get(h.projection).keys()].every((options: any) => options.mode === "project"));
    await h.settle();
    assert.deepEqual(names(h.readActivity().visibleItems), ["a"]);
  } finally { await h.cleanup(); }
});

test("a mounted Activity view updates when hiding starts, changes and stops", async () => {
  const h = setup();
  try {
    h.chatProjects.set({ a: { projectId: "fresh" }, b: { projectId: "old" } });
    h.activitySource.set(activityValue({ priority: [], pinned: [], days: [[task("a"), task("b")]], limit: 10 }));
    const signal = h.activity.resolve(h.node, h.chain, "codex");
    const original = signal.getter;
    signal.latest();
    (h.doc.querySelector("aside") as any).__reactFiber$test = { memoizedProps: { value: h.chain }, return: null };
    let renders = 0;
    signal.subs.add(() => { renders++; });
    h.configure({ hidden: ["old"] });
    await h.install();
    assert.equal(renders, 1);
    assert.deepEqual(names(signal.latest().visibleItems), ["a"]);
    h.configure({ hidden: ["fresh"] });
    assert.equal(renders, 2);
    assert.deepEqual(names(signal.latest().visibleItems), ["b"]);
    await h.install(false);
    assert.equal(signal.getter, original);
    assert.equal(signal.latest(), h.activitySource.latest());
    assert.equal(renders, 3);
  } finally { await h.cleanup(); }
});

test("unused projects hide only after the chat catalog confirms their last use", async () => {
  const h = setup();
  try {
    h.configure({ days: 14 });
    await h.install();
    assert.equal(h.read(), h.source.latest(), "Nothing hides before the catalog answers");
    await h.settle();
    // fresh and new were used or created recently. unloaded has a newer chat than
    // the sidebar knows. offline has no reachable host. Pinned and cloud projects stay.
    assert.deepEqual(h.hidden().projects, {
      old: { label: "Name old", auto: true }, empty: { label: "Name empty", auto: true },
    });
    assert.deepEqual(h.requests.map(request => request.filter.id).sort(), ["empty", "old", "unloaded"]);
    assert.ok(h.requests.every(request => request.limit === 1 && request.sortKey === "updated_at" && request.hostId === "local"));
    assert.equal(h.read().layout.projectKeys.includes("codex:project:old"), false);
    assert.equal(h.read().layout.chatKeys.includes("codex:thread:b"), false);

    h.configure({ days: 30 });
    assert.deepEqual(Object.keys(h.hidden().projects), ["empty"]);
    h.configure({ days: 14, shown: { old: now } });
    assert.deepEqual(Object.keys(h.hidden().projects), ["empty"], "Unhiding counts as using the project");
    h.configure({ days: 14 });
    const value = sidebarValue();
    value.entries.push(chat("f", "codex:project:old", now));
    h.source.set(value);
    assert.equal(h.read().layout.projectKeys.includes("codex:project:old"), true, "A new chat brings the project back");
    await h.settle();
    assert.deepEqual(Object.keys(h.hidden().projects), ["empty"]);
  } finally { await h.cleanup(); }
});

test("a confirmed last use hides the project immediately after a restart", async () => {
  const h = setup();
  try {
    h.win.localStorage.setItem("codexdc-project-last-used", JSON.stringify({ old: ago(20), unloaded: ago(40) }));
    h.configure({ days: 14 });
    await h.install();
    assert.equal(h.read().layout.projectKeys.includes("codex:project:old"), false);
    assert.equal(h.read().layout.projectKeys.includes("codex:project:unloaded"), false);
    await h.settle();
    assert.equal(h.read().layout.projectKeys.includes("codex:project:unloaded"), true, "The catalog is asked again");
  } finally { await h.cleanup(); }
});

test("a mounted sidebar updates when hiding starts, changes and stops", async () => {
  const h = setup();
  try {
    const signal = h.projection.resolve(h.node, h.chain, h.mountedOptions);
    const original = signal.getter;
    signal.latest();
    (h.doc.querySelector("aside") as any).__reactFiber$test = { memoizedProps: {}, return: { memoizedProps: { value: h.chain }, return: null } };
    let renders = 0;
    signal.subs.add(() => { renders++; });
    h.configure({ hidden: ["old"] });
    await h.install();
    assert.equal(renders, 1);
    assert.equal(signal.latest().layout.projectKeys.includes("codex:project:old"), false);
    h.configure({ hidden: [] });
    assert.equal(renders, 2);
    assert.equal(signal.latest(), h.source.latest());
    h.configure({ hidden: ["fresh"] });
    assert.equal(signal.latest().layout.projectKeys.includes("codex:project:fresh"), false);
    await h.install(false);
    assert.equal(signal.getter, original);
    assert.equal(signal.latest(), h.source.latest());
    assert.equal(renders, 4);
    assert.equal(h.hidden(), null);
    assert.equal(h.read({ recentChatFilters: null }), h.source.latest());
  } finally { await h.cleanup(); }
});

test("opening a chat from search or a link reports its hidden project", async () => {
  const h = setup();
  try {
    h.chatProjects.set({ start: { projectId: "old" }, a: { projectId: "fresh" }, b: { projectId: "old" }, c: null });
    h.configure({ hidden: ["old"] });
    await h.install();
    h.read();
    await h.tick();
    assert.equal(h.opened(), null, "Hiding the project of the open chat keeps it hidden");
    h.openChat.set("local:a");
    await h.tick();
    assert.equal(h.opened(), null, "Its project is visible");
    h.openChat.set("local:c");
    await h.tick();
    assert.equal(h.opened(), null, "It has no project");
    h.openChat.set("local:b");
    await h.tick();
    assert.equal(h.opened(), "old");
    await h.tick();
    assert.equal(h.opened(), null, "Reported once, so the project can be hidden again");

    // A chat outside the sidebar's history has no project until Codex loads it.
    h.openChat.set("local:later");
    await h.tick();
    assert.equal(h.opened(), null);
    h.chatProjects.set({ later: { projectId: "old" } });
    await h.tick();
    assert.equal(h.opened(), "old");
  } finally { await h.cleanup(); }
});

test("opening a chat from the sidebar leaves its project hidden", async () => {
  const h = setup();
  try {
    h.chatProjects.set({ b: { projectId: "old" } });
    h.configure({ hidden: ["old"] });
    await h.install();
    h.read();
    h.doc.querySelector("aside")!.innerHTML = '<div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="local:b"><span></span></div>';
    h.doc.querySelector("aside span")!.dispatchEvent(new h.win.Event("click", { bubbles: true }));
    h.openChat.set("local:b");
    await h.tick();
    assert.equal(h.opened(), null);
    h.openChat.set("local:start");
    await h.tick();
    h.openChat.set("local:b");
    await h.tick();
    assert.equal(h.opened(), "old", "The click applies to one visit");
  } finally { await h.cleanup(); }
});

test("opening chats of unused projects and ChatGPT projects reports them", async () => {
  const h = setup();
  try {
    h.chatProjects.set({ a: { projectId: "fresh" }, b: { projectId: "old" } });
    h.configure({ days: 14, hidden: ["linked", "g-p-cloud"] });
    await h.install();
    h.read();
    await h.tick();
    h.openChat.set("local:b");
    await h.tick();
    assert.equal(h.opened(), "old");
    h.openChat.set("local:a");
    await h.tick();
    assert.equal(h.opened(), null);
    h.openChat.set(null);
    h.route.set("g-p-cloud");
    await h.tick();
    assert.equal(h.opened(), "g-p-cloud");
    h.route.set("g-p-linked");
    await h.tick();
    assert.equal(h.opened(), "linked", "A linked project is hidden by its local ID");
  } finally { await h.cleanup(); }
});

test("chats opened in Activity view are followed without the project list", async () => {
  const h = setup();
  try {
    h.chatProjects.set({ b: { projectId: "old" } });
    h.configure({ hidden: ["old"] });
    await h.install();
    // The sidebar mounts after the page starts and lists no projects.
    (h.doc.querySelector("aside") as any).__reactFiber$test = { memoizedProps: { value: h.chain }, return: null };
    await h.tick();
    h.openChat.set("local:b");
    await h.tick();
    assert.equal(h.opened(), "old");
  } finally { await h.cleanup(); }
});

test("an unsupported sidebar module reports the problem and changes nothing", async () => {
  const h = setup({ projectionSource: "(e,t,n){customSectionRecency:1;visibleAccountPlacements}" });
  try {
    h.win.console.error = () => {};
    h.configure({ hidden: ["old"] });
    await h.install();
    assert.match(h.hidden().error, /Unsupported Codex sidebar module/);
    assert.equal(h.read(), h.source.latest());
  } finally { await h.cleanup(); }
});
