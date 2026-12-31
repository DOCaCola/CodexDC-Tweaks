"use strict";

// Serialized by the host into the app page's main world. Keep self-contained.
//
// The sidebar reads one derived projection for its projects, Recents and pinned
// items, then limits each list. Filtering that projection keeps every list full,
// which hiding rows with CSS would not. Activity view has its own derived list,
// filtered the same way. Modules are found by semantic source, never by build
// hashes or minified names.
//
// The renderer half writes its settings to one document attribute and reads the
// hidden projects from another. A third names a hidden project that was opened
// from outside the sidebar, which the renderer then unhides. Project IDs are the
// app's own: the local folder project for a linked ChatGPT project, otherwise the
// project's own ID.
async function installProjectVisibility(enabled, loadModule = url => import(url)) {
  const key = "__codexdcProjectVisibility__";
  globalThis[key]?.stop();
  delete globalThis[key];
  if (!enabled) return;

  const SETTINGS = "data-codexdc-project-visibility";
  const HIDDEN = "data-codexdc-hidden-projects";
  const OPENED = "data-codexdc-opened-project";
  const LAST_USED = "codexdc-project-last-used";
  const DAY = 864e5;
  const HOUR = 36e5;
  const RETRY = 6e4;
  // Activity view reads projects from its own projection, because the project
  // list is not mounted there and may be organized differently.
  const PROJECTS = {
    mode: "project", chatGptSource: { chatTargets: [], pinnedTargets: [], projects: [], pinnedProjects: [] },
  };
  const projectOptions = new Map();
  const root = document.documentElement;
  const modules = {};
  const scanned = new Set();
  const owners = new Set();
  const states = new Map();
  const patched = new WeakMap();
  // The newest chat per project from Codex's catalog, null for a project without
  // chats. Kept across restarts so unused projects do not flash at startup.
  const lastUsed = new Map(Object.entries(JSON.parse(localStorage.getItem(LAST_USED) ?? "{}")));
  const checked = new Set();
  let settings = readSettings();
  let projects = [];
  let now = Date.now();
  let revision = 1;
  let active = true;
  let checking = false;
  let nextCheck = 0;
  let app;
  // The open chat's key or ChatGPT project ID, undefined until first read.
  let open;
  // Finds the project of a newly opened chat until Codex has loaded it.
  let findOpened;
  // What the last click in the sidebar would open.
  let clicked = [];
  let restoreResolvers;
  let timer;

  document.addEventListener("codexdc:project-visibility", onSettings);
  document.addEventListener("click", onClick, true);
  globalThis[key] = { stop };

  // Each app page loads one Rspack runtime entry. Importing the page's own,
  // already evaluated module scripts returns those instances without side effects.
  const runtimes = [];
  for (const script of document.querySelectorAll("script[type=module][src]")) {
    const module = await loadModule(script.src);
    if (typeof module.__webpack_require__ === "function") runtimes.push(module.__webpack_require__);
  }
  if (!active) return;
  const [runtime] = runtimes;
  if (runtimes.length !== 1) {
    fail(new Error("Unsupported Codex module runtime"));
    return;
  }
  timer = setInterval(tick, 1000);
  tick();

  function readSettings() {
    return JSON.parse(root.getAttribute(SETTINGS) ?? '{"hidden":[],"shown":{},"days":null,"show":false}');
  }

  // The export whose definition contains the marker.
  function member(id, source, marker, supported = value => value?.kind === "readable-family") {
    const definitions = [...source.slice(0, source.indexOf(marker)).matchAll(/([$\w]+)=[$\w]+\.[$\w]+\([$\w]+\.[$\w]+,\(/g)];
    const local = definitions.at(-1)?.[1];
    const exported = local && new RegExp("[{,]([$\\w]+):(?:\\(\\)=>)?" + local.replace(/\$/g, "\\$") + "(?![$\\w])");
    const name = exported?.exec(source.slice(source.search(/[$\w]+\.d\([$\w]+,\{/)))?.[1];
    const value = name && runtime.c[id].exports[name];
    if (!supported(value) || typeof value.resolve !== "function") {
      throw new Error("Unsupported Codex sidebar module: " + marker);
    }
    return value;
  }
  function openProjectReader(id, source) {
    const name = /([$\w]+):function\([$\w]+\)\{let [$\w]+=[$\w]+\.get\([$\w]+\.[$\w]+\)\?\.pathname;[^}]*"\/g\/:gizmoId\/\*"/.exec(source)?.[1];
    if (!name) throw new Error("Unsupported Codex project route module");
    return runtime.c[id].exports[name];
  }
  function discover() {
    function add(kind, value) {
      if (modules[kind]) throw new Error("Multiple Codex sidebar modules: " + kind);
      modules[kind] = value;
    }
    for (const id of Object.keys(runtime.c)) {
      if (scanned.has(id)) continue;
      scanned.add(id);
      const source = String(runtime.m[id]);
      if (source.includes("customSectionRecency:") && source.includes("visibleAccountPlacements")) {
        add("projection", member(id, source, "customSectionRecency:"));
      } else if (["beforeRecents:", "visibleItemCount", "relativeDay"].every(marker => source.includes(marker))) {
        add("activity", member(id, source, "beforeRecents:"));
      } else if (source.includes(".forProject(") && source.includes("SIDEBAR_PROJECT_THREAD_ORDERS")) {
        add("scopes", member(id, source, ".forProject("));
      } else if (["ambiguousConversationIds", "hasUnreadTurn", "initialized:!1"].every(marker => source.includes(marker))) {
        add("catalog", runtime.c[id].exports);
      } else if (source.includes('"sidebar-organize-mode-v1"') && source.includes("?.pathname;return null==")) {
        add("openChat", member(id, source, "?.pathname;return null==", value => value?.cache === "cached"));
      } else if (source.includes('"missing-conversation"') && source.includes("sidebar_workspace_task_groups")) {
        add("chatProject", member(id, source, '"missing-conversation"'));
      } else if (source.includes('"/g/:gizmoId/*"')) {
        add("openProject", openProjectReader(id, source));
      }
    }
  }

  function projectId(itemKey, value) {
    if (itemKey?.startsWith("codex:project:")) return itemKey.slice("codex:project:".length);
    if (!itemKey?.startsWith("chatgpt:project:")) return null;
    const id = itemKey.slice("chatgpt:project:".length);
    return value.linkedLocalProjectIdByChatGptProjectId.get(id) ?? id;
  }
  function describe(value) {
    const newest = new Map();
    for (const entry of value.entries) {
      if (entry.kind !== "conversation" || entry.projectKey == null) continue;
      const id = projectId(entry.projectKey, value);
      newest.set(id, Math.max(newest.get(id) ?? 0, entry.recencyAt));
    }
    return [
      ...value.orderedPinnedProjectGroups.map(group => ({ id: group.projectId, label: group.label, autoHide: false })),
      ...value.allCodexProjectGroups.map(group => ({
        id: group.projectId, label: group.label, autoHide: true,
        createdAt: group.projectCreatedAt, newest: newest.get(group.projectId),
      })),
      // The local chat catalog does not cover ChatGPT's own chats.
      ...value.chatGptProjectTargets.map(({ project }) => ({
        id: projectId("chatgpt:project:" + project.gizmo.id, value), label: project.gizmo.display.name, autoHide: false,
        chatGptId: project.gizmo.id,
      })),
    ];
  }
  // The latest known use, or -Infinity. Unhiding a project counts as using it.
  function latestUse(project) {
    return Math.max(...[project.newest, project.createdAt, settings.shown[project.id], lastUsed.get(project.id)]
      .filter(Number.isFinite));
  }
  function cutoff() {
    return now - settings.days * DAY;
  }
  function hiddenProjects(candidates) {
    const hidden = new Map();
    for (const project of candidates) {
      if (settings.hidden.includes(project.id)) {
        hidden.set(project.id, { label: project.label, auto: false });
        continue;
      }
      // Without a catalog answer, chats missing from the sidebar may be newer.
      if (settings.days === null || !project.autoHide || !lastUsed.has(project.id)) continue;
      const used = latestUse(project);
      if (used > -Infinity && used < cutoff()) hidden.set(project.id, { label: project.label, auto: true });
    }
    return hidden;
  }
  function filter(value, hidden) {
    const visible = itemKey => !hidden.has(projectId(itemKey, value));
    const hiddenChats = new Set(value.entries
      .filter(entry => entry.kind === "conversation" && !entry.pinned && !visible(entry.projectKey))
      .map(entry => entry.key));
    const visibleGroup = group => !hidden.has(group.projectId);
    // Custom sections keep their item lists, which Codex writes back after a
    // drag. As with its own hidden projects, items without a project are skipped.
    return {
      ...value,
      orderedPinnedProjectGroups: value.orderedPinnedProjectGroups.filter(visibleGroup),
      allCodexProjectGroups: value.allCodexProjectGroups.filter(visibleGroup),
      codexProjectGroups: value.codexProjectGroups.filter(visibleGroup),
      chatGptProjectTargets: value.chatGptProjectTargets
        .filter(({ project }) => visible("chatgpt:project:" + project.gizmo.id)),
      hasFilteredProjects: true,
      layout: {
        ...value.layout,
        projectKeys: value.layout.projectKeys.filter(visible),
        pinnedKeys: value.layout.pinnedKeys.filter(visible),
        chatKeys: value.layout.chatKeys.filter(chat => !hiddenChats.has(chat)),
        projectChatKeys: value.layout.projectChatKeys.filter(chat => !hiddenChats.has(chat)),
      },
    };
  }

  function fail(error) {
    if (!active) return;
    console.error("[project-manager] Hiding projects stopped", error);
    stop();
    root.setAttribute(HIDDEN, JSON.stringify({ error: String(error) }));
    document.dispatchEvent(new Event("codexdc:hidden-projects"));
  }
  function report() {
    const state = JSON.stringify({ projects: Object.fromEntries(hiddenProjects(projects)) });
    if (!active || root.getAttribute(HIDDEN) === state) return;
    root.setAttribute(HIDDEN, state);
    document.dispatchEvent(new Event("codexdc:hidden-projects"));
  }
  function present(value, options) {
    // Only the mounted sidebar passes this option.
    const mounted = "getSavedArtifact" in options;
    if (value.mode !== "project") {
      // Other ways to organize the sidebar list every chat.
      if (mounted) setProjects([]);
      return value;
    }
    const described = describe(value);
    if (mounted) setProjects(described);
    const hidden = hiddenProjects(described);
    return settings.show || hidden.size === 0 ? value : filter(value, hidden);
  }
  function setProjects(described) {
    projects = described;
    queueMicrotask(() => { report(); void check(); });
  }

  // The value is null while Activity view is off.
  function presentActivity(value, sidebarMode, node, chain) {
    if (value === null) return value;
    if (!projectOptions.has(sidebarMode)) projectOptions.set(sidebarMode, { ...PROJECTS, sidebarMode });
    const projection = modules.projection.resolve(node, chain, projectOptions.get(sidebarMode)).get();
    // This projection has no ChatGPT projects. Keep those the sidebar listed.
    setProjects([...describe(projection), ...projects.filter(project => project.chatGptId)]);
    const hidden = new Set([...settings.hidden, ...hiddenProjects(projects).keys()]);
    return settings.show || hidden.size === 0 ? value : filterActivity(value, hidden, projection, node, chain);
  }
  function filterActivity(value, hidden, projection, node, chain) {
    const pinned = new Set(projection.entries.filter(entry => entry.pinned).map(entry => entry.key));
    function visible(item) {
      if (item.kind === "task") {
        const { key, conversationId } = item.threadEntry;
        if (pinned.has("codex:thread:" + key)) return true;
        // A chat created since the app started keeps its temporary ID in the key.
        const threadId = key.slice("local:".length);
        const project = modules.chatProject.resolve(node, chain, { conversationId, threadId }).get();
        return !hidden.has(project?.projectId);
      }
      // A chat that is still being created has no server entry yet.
      if (item.source !== "server" || pinned.has("chatgpt:conversation:" + item.conversation.id)) return true;
      const id = item.conversation.gizmo_id;
      return !hidden.has(projection.linkedLocalProjectIdByChatGptProjectId.get(id) ?? id);
    }
    // Codex cuts the sections off at the page size. Fill the freed places from
    // the complete list, and keep the counts it loads further pages by in step.
    const limit = value.visibleItems.length;
    const sections = [];
    const visibleItems = [];
    let { beforeRecents } = value;
    for (const section of value.sections) {
      if (section.kind === "recent") continue;
      const items = section.kind === "priority" ? section.items.filter(visible) : section.items;
      beforeRecents -= section.items.length - items.length;
      // A collapsed section lists its items without showing them.
      visibleItems.push(...items.filter(item => value.visibleItems.includes(item)));
      sections.push({ ...section, items });
    }
    const recent = value.recent.map(group => ({ ...group, items: group.items.filter(visible) }));
    for (const group of recent) {
      const items = group.items.slice(0, limit - visibleItems.length);
      if (items.length === 0) continue;
      visibleItems.push(...items);
      sections.push({ ...group, kind: "recent", items });
    }
    const loadedCount = recent.reduce((count, group) => count + group.items.length, beforeRecents);
    return { ...value, sections, visibleItems, beforeRecents, recent, loadedCount };
  }

  function patch(family, signal, options, node, chain, initial) {
    // Reordering needs the complete list. The search palette and usage
    // statistics read the projection without the sidebar's chat filters.
    if (family === modules.projection && (options.includeAllProjects || !("recentChatFilters" in options))) return false;
    if (patched.has(signal)) return false;
    if (signal.kind !== "derived" || typeof signal.getter !== "function" || typeof signal.latest !== "function") {
      throw new Error("Unsupported Codex sidebar signal");
    }
    const { graph } = node;
    if (!states.has(graph)) states.set(graph, graph.signal$(null, initial));
    const state = states.get(graph);
    const original = signal.getter;
    function getter(...args) {
      const current = state.get();
      const value = Reflect.apply(original, this, args);
      if (!active || current === 0) return value;
      try { return family === modules.activity ? presentActivity(value, options, node, chain) : present(value, options); }
      catch (error) {
        queueMicrotask(() => fail(error));
        return value;
      }
    }
    signal.getter = getter;
    patched.set(signal, { getter, original });
    return true;
  }
  function publish() {
    revision++;
    for (const [graph, state] of states) {
      if (graph.retired) states.delete(graph);
      else graph.batch(() => state.set(revision));
    }
    report();
  }

  function dirtyFlag(graph) {
    const probe = graph.derived$(null, () => false);
    const unread = probe.flags;
    probe.latest();
    const flag = unread & ~probe.flags;
    probe.getter = () => true;
    probe.flags |= flag;
    if (!flag || (flag & (flag - 1)) !== 0 || probe.latest() !== true) throw new Error("Unsupported Codex signal invalidation");
    return flag;
  }
  // A sidebar mounted before this bridge already holds its lists. Give
  // them a dependency on the settings, then change it to notify their readers.
  function patchMounted() {
    const { projection, activity } = modules;
    const visited = new Set();
    for (const element of document.querySelectorAll("[data-app-action-sidebar-scroll]")) {
      const fiberKey = Object.getOwnPropertyNames(element).find(name => name.startsWith("__reactFiber$"));
      for (let fiber = element[fiberKey]; fiber && !visited.has(fiber); fiber = fiber.return) {
        visited.add(fiber);
        const chain = fiber.memoizedProps?.value;
        if (!(chain instanceof Map)) continue;
        const node = chain.get(projection.scope.id);
        // Providers also carry a map of scope IDs to React contexts.
        if (node?.token !== projection.scope || owners.has(node)) continue;
        app = { node, chain };
        owners.add(node);
        const dirty = dirtyFlag(node.graph);
        for (const family of [projection, activity]) {
          for (const [options, { value: signal }] of node.familyBindings.get(family) ?? []) {
            if (!patch(family, signal, options, node, chain, 0)) continue;
            signal.flags |= dirty;
            signal.latest();
          }
        }
      }
    }
  }
  function hook(family) {
    const symbol = Object.getOwnPropertySymbols(family)
      .find(({ description }) => description === "maitai.resolveFamilyMemberInternal");
    if (!symbol) throw new Error("Unsupported Codex sidebar list");
    const original = family[symbol];
    function resolve(node, chain, options, ...rest) {
      const entry = Reflect.apply(original, this, [node, chain, options, ...rest]);
      if (!active) return entry;
      let owner = node;
      while (owner && owner.token !== family.scope) owner = owner.parent;
      owner ??= chain.get(family.scope.id);
      app = { node: owner, chain };
      owners.add(owner);
      // Resolution can run inside React. Never fail its render.
      try { patch(family, entry.value, options, owner, chain, revision); }
      catch (error) { queueMicrotask(() => fail(error)); }
      return entry;
    }
    family[symbol] = resolve;
    return () => { if (family[symbol] === resolve) family[symbol] = original; };
  }
  function hookSidebar() {
    patchMounted();
    restoreResolvers = [modules.projection, modules.activity].map(hook);
    publish();
  }

  function chatCatalog() {
    for (const value of Object.values(modules.catalog)) {
      if (value?.cache !== "signal") continue;
      const reader = value.resolve(app.node, app.chain).latest();
      if (typeof reader?.service?.readPage === "function" && Array.isArray(reader.hostIds)) return reader;
    }
    return null;
  }
  // Milliseconds, null for a project without chats, undefined when unknown.
  async function readLastUse(reader, id) {
    const scope = modules.scopes.resolve(app.node, app.chain, id).latest();
    if (!scope?.hostIds.every(hostId => reader.hostIds.includes(hostId))) return undefined;
    const pages = await Promise.all([scope, ...(scope.materializationScopes ?? [])].flatMap(({ hostIds, filter }) => hostIds
      .filter(hostId => reader.hostIds.includes(hostId))
      .map(hostId => reader.service.readPage({ hostId, filter, limit: 1, sortKey: "updated_at" }))));
    if (pages.some(page => page.entries.length === 0 && page.hasSourceMore)) return undefined;
    const times = pages.flatMap(page => page.entries.map(entry => entry.sourceRecencyAt * 1000));
    return times.length ? Math.max(...times) : null;
  }
  async function check() {
    if (!active || checking || !app || !modules.scopes || !modules.catalog
      || settings.days === null || Date.now() < nextCheck) return;
    const due = projects.filter(project => project.autoHide && !checked.has(project.id)
      && Math.max(...[project.newest, project.createdAt, settings.shown[project.id]].filter(Number.isFinite)) < cutoff());
    const reader = due.length > 0 && chatCatalog();
    if (!reader) return;
    checking = true;
    try {
      await reader.waitForInitialMaterialization();
      const answers = await Promise.all(due.map(async ({ id }) => [id, await readLastUse(reader, id)]));
      if (!active) return;
      for (const [id, time] of answers) {
        if (time === undefined) continue;
        lastUsed.set(id, time);
        checked.add(id);
      }
      // A disconnected host has no answer yet.
      if (answers.some(([, time]) => time === undefined)) nextCheck = Date.now() + RETRY;
      localStorage.setItem(LAST_USED, JSON.stringify(Object.fromEntries(lastUsed)));
      publish();
    } catch (error) {
      nextCheck = Date.now() + RETRY;
      console.error("[project-manager] Could not read when projects were last used", error);
    } finally { checking = false; }
  }

  function onClick({ target }) {
    const row = target.closest("[data-app-action-sidebar-thread-row]");
    const header = target.closest("[data-sidebar-project-kind]")?.querySelector("[data-app-action-sidebar-project-row]");
    clicked = [row?.getAttribute("data-app-action-sidebar-thread-id"),
      header?.getAttribute("data-app-action-sidebar-project-id")];
  }
  // Search, links and shortcuts can open a chat or project the sidebar hides.
  // A click in the sidebar itself, on a pinned chat or while hidden projects are
  // shown, leaves it hidden.
  function followOpened() {
    const { openChat, chatProject, openProject } = modules;
    const { node, chain } = app;
    const chat = openChat.resolve(node, chain).latest();
    const chatGptId = openProject({ get: (value, ...args) => value.resolve(node, chain, ...args).latest() });
    const current = chat ?? chatGptId ?? null;
    if (current !== open) {
      const first = open === undefined;
      open = current;
      findOpened = undefined;
      // The chat that was already open has not just been chosen.
      if (!first && current !== null && !clicked.includes(current)) {
        if (chat?.startsWith("local:")) {
          const id = chat.slice("local:".length);
          const group = chatProject.resolve(node, chain, { conversationId: id, threadId: id });
          findOpened = () => {
            const project = group.latest();
            return project && project.projectId;
          };
        } else if (chatGptId) {
          findOpened = () => projects.find(project => project.chatGptId === chatGptId)?.id ?? chatGptId;
        }
      }
      clicked = [];
    }
    const id = findOpened?.();
    // Undefined until Codex knows the chat, null for a chat without a project.
    if (id === undefined) return;
    findOpened = undefined;
    if (id !== null && isHidden(id)) {
      root.setAttribute(OPENED, id);
      document.dispatchEvent(new Event("codexdc:project-opened"));
    }
  }
  function isHidden(id) {
    return settings.hidden.includes(id) || hiddenProjects(projects).has(id);
  }

  function tick() {
    try {
      if (Object.keys(modules).length < 7) discover();
      if (modules.projection && modules.activity && modules.chatProject && !restoreResolvers) hookSidebar();
      // A sidebar can mount without resolving either list again.
      if (restoreResolvers && !app) patchMounted();
      if (app && modules.openChat && modules.chatProject && modules.openProject) followOpened();
    } catch (error) { fail(error); return; }
    if (Date.now() - now >= HOUR) {
      // Projects age while the app runs. Pinned chats and other devices do not
      // show up in the sidebar's project entries, so ask the catalog again.
      now = Date.now();
      checked.clear();
      publish();
    }
    void check();
  }
  function onSettings() {
    settings = readSettings();
    now = Date.now();
    publish();
    void check();
  }
  function stop() {
    if (!active) return;
    active = false;
    clearInterval(timer);
    document.removeEventListener("codexdc:project-visibility", onSettings);
    document.removeEventListener("click", onClick, true);
    for (const restore of restoreResolvers ?? []) restore();
    for (const node of owners) {
      for (const family of [modules.projection, modules.activity]) {
        for (const { value: signal } of node.familyBindings.get(family)?.values() ?? []) {
          const entry = patched.get(signal);
          if (entry && signal.getter === entry.getter) signal.getter = entry.original;
        }
      }
    }
    publish();
    root.removeAttribute(HIDDEN);
    root.removeAttribute(OPENED);
  }
}

module.exports = { installProjectVisibility };
