"use strict";

const SIDEBAR = "[data-app-action-sidebar-scroll]";
const HEADER = "[data-app-action-sidebar-project-row]";
const GROUP = "[data-sidebar-project-container-id^='project:'][data-sidebar-project-kind]";
const ROW = "[data-app-action-sidebar-thread-row]";
const OWN = "[data-departments-ui]";
const OPEN_MENU = '[role="menu"][data-state="open"]';
const MORE = 'button[aria-haspopup="menu"]';
const MODEL_PREFIX = "^[AS]\\s*-\\s*";

const css = `
[data-departments-hidden] { display: none !important; }
[data-departments-list-end] { padding-block-end: 0 !important; }
[data-departments-short] > * { display: none !important; }
[data-departments-short]::after { content: attr(data-departments-short); }
/* Plain-text titles have no child element to hide. Keep their native line box. */
[data-departments-short]:not(:has(> *)) { position:relative; visibility:hidden; }
[data-departments-short]:not(:has(> *))::after { position:absolute; inset:0; visibility:visible;
  align-content:center; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.departments-toggle { display:inline-grid; place-items:center; width:24px; height:24px; flex:none; border-radius:5px; color:inherit; opacity:0; }
[data-app-action-sidebar-project-row]:is(:hover,:focus-within) .departments-toggle,
.departments-toggle:focus-visible { opacity:1; }
@media (hover:none) { .departments-toggle { opacity:1; } }
.departments-toggle:hover, .departments-fallback:hover { background:var(--color-secondary-ghost-hover, #8882); }
.departments-panel { display:flex; flex-direction:column; gap:2px; min-inline-size:0;
  /* Match the native chat's cell padding, status column (w-4) and title gap (gap-2). */
  padding-inline:calc(var(--padding-row-cell-x,var(--padding-row-x,8px)) + 6 * var(--spacing,.25rem)) var(--padding-row-x,8px); }
.departments-workers { display:flex; align-items:center; flex-wrap:wrap; gap:4px; padding-block:2px 6px; container-type:inline-size; }
.departments-workers:empty { display:none; }
.departments-slot { display:flex; flex:0 0 20px; min-inline-size:0; max-inline-size:max-content; }
.departments-slot:is(:hover,:focus-within) { flex-grow:1; }
.departments-slot[data-expand-back] { justify-content:flex-end; flex-grow:0; }
.departments-worker { position:relative; display:inline-flex; flex:none; align-items:center; justify-content:center;
  box-sizing:border-box; inline-size:20px; block-size:20px; border-radius:5px;
  color:var(--codexdc-project-accent,currentColor); background:color-mix(in srgb,currentColor 16%,transparent); }
.departments-worker > span:first-child { display:none; }
.departments-worker:is(:hover,:focus-visible) { z-index:1; inline-size:max-content; min-inline-size:20px;
  max-inline-size:var(--departments-label-room,100cqi); padding-inline:6px; gap:4px;
  background:color-mix(in srgb,var(--codexdc-project-accent,currentColor) 22%,var(--color-surface-elevated,#252525)); }
.departments-worker:is(:hover,:focus-visible) > span:first-child { display:block; font-size:.75rem; line-height:1;
  color:var(--color-text,inherit); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.departments-worker .departments-status { flex:none; }
.departments-worker .departments-status[data-state=""] { display:none; }
.departments-worker[aria-current="page"]:not(:hover,:focus-visible) { background:color-mix(in srgb,currentColor 30%,transparent); }
.departments-fallback { display:flex; align-items:center; gap:6px; height:var(--height-token-row,28px);
  min-width:0; text-align:start; border-radius:5px; }
.departments-fallback > span:first-child { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; flex:1; }
[data-departments-ui] button:focus-visible, .departments-toggle:focus-visible { outline:2px solid currentColor; outline-offset:-2px; }
.departments-status[data-state="working"] { width:11px; height:11px; border:1.5px solid currentColor; border-right-color:transparent;
  border-radius:50%; animation:departments-spin 1s linear infinite; }
.departments-status[data-state="error"] { color:var(--color-text-danger,#dc675e); font-weight:bold; }
@keyframes departments-spin { to { transform:rotate(360deg); } }
@media (prefers-reduced-motion:reduce) { .departments-status[data-state="working"] { animation:none; } }
.departments-settings { display:grid; gap:8px; }
.departments-settings label { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.departments-settings :is(input,select) { max-width:65%; border:1px solid var(--color-border,#8885); border-radius:5px; padding:3px 6px; }
`;

function projectKey(group) {
  return JSON.stringify([group.dataset.sidebarProjectKind, group.dataset.sidebarProjectContainerId]);
}
function chatKey(row) {
  return JSON.stringify([row.dataset.appActionSidebarThreadHostId || "", row.dataset.appActionSidebarThreadId]);
}
function rowTarget(row, group) {
  return { project: projectKey(group), chat: chatKey(row), title: row.dataset.appActionSidebarThreadTitle || row.querySelector("[data-thread-title]")?.textContent || "" };
}
function button(doc, cls, label) {
  const b = doc.createElement("button");
  b.type = "button";
  b.className = cls;
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}

function createSidebar(api, doc, initial) {
  const win = doc.defaultView;
  const style = doc.createElement("style");
  style.textContent = css;
  doc.head.append(style);
  let state = initial;
  let pattern = initial.pattern ? new RegExp(initial.pattern) : null;
  let frame = null;
  let stopped = false;
  const expanded = new Set();
  const panels = new Map();
  const marked = new Map();
  const sections = new Set();
  const renaming = new Set();
  let gesture = null;
  let settingsRows = new Map();
  let settingsSignature;
  const short = title => pattern ? title.replace(pattern, "").trim() || title : title;
  function invoke(channel, ...args) {
    return api.ipc.invoke(channel, ...args).catch(error => api.log.error("Departments " + channel + " failed", error));
  }
  function nativeRow(project, chat) {
    return [...doc.querySelectorAll(SIDEBAR + " " + ROW)].find(row => {
      const group = row.closest(GROUP);
      return group && projectKey(group) === project && chatKey(row) === chat;
    });
  }
  function open(project, chat) {
    const row = nativeRow(project, chat);
    const control = row?.querySelector("[data-interactive-row-button],a[data-interactive-row-link]");
    if (control) control.click();
    else void invoke("open", project, chat);
  }
  function targetAt(element) {
    const synthetic = element?.closest("[data-departments-chat]");
    if (synthetic) {
      const project = synthetic.closest("[data-departments-project]").dataset.departmentsProject;
      const chat = synthetic.dataset.departmentsChat;
      const saved = state.projects[project]?.[chat];
      return saved && { project, chat, title: saved.title };
    }
    const row = element?.closest(ROW);
    const group = row?.closest(GROUP);
    return group && group.closest(SIDEBAR) ? rowTarget(row, group) : null;
  }
  // The host extends the stock system context menu. Synthetic buttons have no
  // stock chat menu, so open the role picker directly for those buttons.
  function menuGesture(event) {
    const el = event.target;
    if (!el.closest) { disarm(); return; }
    const more = el.closest(MORE);
    const keyboard = event.type === "keydown";
    if (el.closest('[role="menu"]')) {
      if (keyboard && event.key === "Escape" && gesture?.menu === el.closest('[role="menu"]')) disarm();
      return;
    }
    const contextKey = keyboard && (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"));
    const opens = event.type === "contextmenu" || contextKey ||
      (more && (keyboard ? ["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key) : event.button === 0));
    const target = opens && targetAt(el);
    if (!target) { disarm(); return; }
    if (el.closest("[data-departments-chat]")) {
      event.preventDefault();
      event.stopPropagation();
      void invoke("choose", target);
      return;
    }
    // Click follows pointerdown for More, and a contextmenu event can follow
    // the keyboard gesture. Keep the menu that the first event already opened.
    if (!gesture || gesture.origin !== (more || el) || event.type === "pointerdown" || event.type === "keydown") {
      disarm();
      gesture = { target, origin: more || el, prior: new Set(doc.querySelectorAll(OPEN_MENU)), menu: null, item: null };
    }
    const bounds = (more || el).getBoundingClientRect();
    const pointer = !keyboard && (event.clientX || event.clientY);
    api.ipc.send("context", { target, x: pointer ? event.clientX : bounds.left, y: pointer ? event.clientY : bounds.bottom });
  }
  function disarm() {
    if (!gesture) return;
    gesture.item?.remove();
    gesture = null;
    api.ipc.send("context", null);
  }
  function extendPageMenu() {
    if (!gesture) return;
    const { prior, target } = gesture;
    let menu = gesture.menu;
    if (!menu?.isConnected || !menu.matches(OPEN_MENU)) {
      menu = [...doc.querySelectorAll(OPEN_MENU)].find(m => !prior.has(m) && !m.closest(OWN) &&
        !m.parentElement?.closest('[role="menu"]'));
      if (!menu) return;
      gesture.menu = menu;
      api.ipc.send("context", null);
    }
    // Codex can replace the loading items, or the whole popover, after it
    // resolves chat actions. Reuse the same action for this opening.
    if (menu.contains(gesture.item)) return;
    const stock = [...menu.querySelectorAll('[role="menuitem"]')].find(i => i.closest('[role="menu"]') === menu);
    if (!stock) return;
    if (!gesture.item) {
      const item = button(doc, stock.className, "Department role");
      // Use the same full-width content and icon column as the native chat
      // actions. The outer menu item centers any unwrapped text.
      const slot = stock.querySelector("[data-leading-icon-slot]");
      const content = doc.createElement("span");
      content.className = slot?.parentElement.className ?? "flex w-full items-center gap-1.5";
      if (slot) {
        const icon = slot.cloneNode(false);
        icon.setAttribute("aria-hidden", "true");
        icon.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round"><rect x="6" y="1.5" width="4" height="4" rx="1"/><path d="M8 5.5V8M3.5 10.5V8h9v2.5"/><rect x="1.5" y="10.5" width="4" height="4" rx="1"/><rect x="10.5" y="10.5" width="4" height="4" rx="1"/></svg>';
        content.append(icon);
      }
      const label = doc.createElement("span");
      label.className = "truncate";
      label.textContent = "Department role…";
      content.append(label);
      item.append(content);
      item.tabIndex = -1;
      item.dataset.departmentsUi = "";
      item.setAttribute("role", "menuitem");
      item.onclick = () => {
        const owner = item.closest('[role="menu"]');
        owner?.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        disarm();
        void invoke("choose", target);
      };
      gesture.item = item;
    }
    stock.after(gesture.item);
  }
  const menuEvents = ["contextmenu", "pointerdown", "click", "keydown"];
  for (const type of menuEvents) doc.addEventListener(type, menuGesture, true);

  function makePanel(group, header, project) {
    const toggle = button(doc, "departments-toggle", "Show all chats");
    toggle.dataset.departmentsUi = "";
    toggle.innerHTML = '<svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M5.5 4h8m-8 4h8m-8 4h8M2.5 4h.1m-.1 4h.1m-.1 4h.1"/></svg>';
    toggle.addEventListener("pointerdown", e => e.stopPropagation());
    toggle.addEventListener("keydown", e => e.stopPropagation());
    toggle.addEventListener("click", e => {
      e.stopPropagation();
      if (expanded.has(project)) expanded.delete(project);
      else {
        expanded.add(project);
        if (header.dataset.appActionSidebarProjectCollapsed === "true") header.click();
        const pager = group.querySelector("[data-app-action-sidebar-project-show-all='false']");
        // This is the native list's own pagination control. Further pages
        // remain available through Codex's ordinary expanded list.
        const controls = pager && [...pager.querySelectorAll("button")].filter(b => !b.closest(ROW + "," + HEADER + "," + OWN + ",[role=menu]"));
        if (controls?.length === 1 && /^(show (more|all)|mehr anzeigen|alle anzeigen)$/i.test(controls[0].textContent.trim())) controls[0].click();
      }
      schedule();
    });
    const panel = doc.createElement("div");
    panel.className = "departments-panel";
    panel.dataset.departmentsUi = "";
    panel.dataset.departmentsProject = project;
    const workers = doc.createElement("div");
    workers.className = "departments-workers";
    panel.append(workers);
    return { header, toggle, panel, workers, buttons: new Map() };
  }
  function fitWorker(event) {
    const node = event.currentTarget, slot = node.parentElement;
    if (!slot?.classList.contains("departments-slot")) return;
    const strip = slot.parentElement.getBoundingClientRect(), box = slot.getBoundingClientRect();
    if (!strip.width) return;
    const rtl = win.getComputedStyle(slot).direction === "rtl";
    const forward = rtl ? box.right - strip.left : strip.right - box.left;
    const square = node.getBoundingClientRect().height;
    const back = square + (rtl ? strip.right - box.right : box.left - strip.left);
    // Keep the square under the pointer even at the end of a packed line.
    const labelWidth = node.firstChild.scrollWidth + node.lastChild.offsetWidth + 12 +
      (node.lastChild.offsetWidth ? 4 : 0);
    const zoom = node.currentCSSZoom || 1;
    const reverse = labelWidth * zoom > forward && back > forward;
    slot.toggleAttribute("data-expand-back", reverse);
    node.style.setProperty("--departments-label-room", (100 * (reverse ? back : forward) / strip.width) + "cqi");
  }
  function proxy(view, project, chat, info, tile, live) {
    const label = short(live?.dataset.appActionSidebarThreadTitle || info.title);
    let node = view.buttons.get(chat);
    if (!node) {
      node = button(doc, "", label);
      node.dataset.departmentsChat = chat;
      node.append(doc.createElement("span"), doc.createElement("span"));
      node.lastChild.className = "departments-status";
      node.addEventListener("pointerenter", fitWorker);
      node.addEventListener("focus", fitWorker);
      node.addEventListener("click", e => { e.stopPropagation(); open(project, chat); });
      view.buttons.set(chat, node);
    }
    const indicator = live?.dataset.sidebarIndicator;
    const status = indicator === "working" || indicator === "error" ? indicator : "";
    const accessibleName = status ? label + (status === "working" ? " · Working" : " · Error") : label;
    if (node.getAttribute("aria-label") !== accessibleName) node.setAttribute("aria-label", accessibleName);
    if (tile) node.removeAttribute("title");
    else node.title = accessibleName;
    if (node.firstChild.textContent !== label) node.firstChild.textContent = label;
    if (node.lastChild.dataset.state !== status) {
      node.lastChild.dataset.state = status;
      node.lastChild.textContent = status === "error" ? "!" : "";
    }
    if (live?.dataset.appActionSidebarThreadActive === "true") node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
    node.className = tile ? "departments-worker" : "departments-fallback text-base leading-5";
    if (tile && node.parentElement?.parentElement !== view.workers) {
      const slot = doc.createElement("div");
      slot.className = "departments-slot";
      view.workers.append(slot);
      slot.append(node);
    }
    if (!tile && node.parentElement !== view.panel) {
      if (node.parentElement?.parentElement === view.workers) node.parentElement.remove();
      view.panel.insertBefore(node, view.workers);
    }
  }
  function removePanel(view) { view.toggle.remove(); view.panel.remove(); }
  function render() {
    frame = null;
    if (stopped) return;
    if (!sections.size && !panels.size && !Object.keys(state.projects).length) return;
    const wanted = new Map(), visible = new Set(), projects = new Map(), live = new Map();
    for (const row of doc.querySelectorAll(SIDEBAR + " " + ROW)) live.set(chatKey(row), row);
    for (const header of doc.querySelectorAll(SIDEBAR + " " + HEADER)) {
      const group = header.closest(GROUP);
      if (!group || !group.contains(header)) continue;
      const project = projectKey(group);
      const roles = state.projects[project] || {};
      const active = Object.keys(roles).length > 0;
      const full = expanded.has(project);
      const folded = header.dataset.appActionSidebarProjectCollapsed === "true";
      const rows = new Map();
      for (const row of group.querySelectorAll(ROW)) if (row.closest(GROUP) === group) rows.set(chatKey(row), row);
      projects.set(project, { name: header.dataset.appActionSidebarProjectLabel || project, rows });
      if (!active) { expanded.delete(project); continue; }
      visible.add(group);
      let view = panels.get(group);
      if (!view || view.header !== header) {
        if (view) removePanel(view);
        view = makePanel(group, header, project);
        panels.set(group, view);
      }
      const actions = header.querySelector('button[aria-haspopup="menu"]')?.parentElement || header;
      if (view.toggle.parentElement !== actions) actions.prepend(view.toggle);
      view.toggle.title = full ? "Show departments" : "Show all chats";
      view.toggle.setAttribute("aria-label", view.toggle.title);
      view.toggle.setAttribute("aria-expanded", String(full));
      for (const [chat, row] of rows) {
        if (!full && roles[chat]?.role !== "Primary") {
          const item = row.closest("[role=listitem]");
          wanted.set(item && item !== group && group.contains(item) && !item.contains(header) ? item : row, ["data-departments-hidden", ""]);
        } else if (roles[chat] && pattern) {
          const title = row.dataset.appActionSidebarThreadTitle;
          const viewport = row.querySelector("[data-thread-title]");
          if (viewport && title && short(title) !== title) {
            // Keep the native scrolling track, line box and bidi wrapper in place.
            const labels = viewport.querySelectorAll("[data-marquee-content] > [dir]");
            for (const label of labels.length ? labels : [viewport]) wanted.set(label, ["data-departments-short", short(title)]);
          }
        }
      }
      if (!full) {
        for (const list of group.querySelectorAll("[data-app-action-sidebar-project-list-id]")) {
          if (list.closest(GROUP) !== group) continue;
          // Codex pads the end of some native lists. The worker strip supplies
          // the bottom spacing when it continues the list in compact view.
          if (!folded && Object.values(roles).some(info => info.role === "Worker") && !list.parentElement.contains(header)) {
            wanted.set(list.parentElement, ["data-departments-list-end", ""]);
          }
          for (const control of list.querySelectorAll('[data-sidebar-project-drop-zone="project-pagination"],button')) {
            if (!control.closest(ROW + "," + HEADER + "," + OWN + ",[role=menu]")) {
              wanted.set(control, ["data-departments-hidden", ""]);
            }
          }
        }
      }
      const keep = new Set();
      for (const [chat, info] of Object.entries(roles)) {
        const current = rows.get(chat);
        const title = current?.dataset.appActionSidebarThreadTitle;
        const renameKey = JSON.stringify([project, chat, title]);
        if (title && title !== info.title && !renaming.has(renameKey)) {
          renaming.add(renameKey);
          void invoke("rename", project, chat, info.title, title).finally(() => renaming.delete(renameKey));
        }
        const tile = !full && info.role === "Worker";
        if (!folded && (tile || !current)) {
          keep.add(chat);
          proxy(view, project, chat, info, tile, current || live.get(chat));
        }
      }
      for (const [chat, node] of view.buttons) if (!keep.has(chat)) {
        (node.parentElement?.parentElement === view.workers ? node.parentElement : node).remove();
        view.buttons.delete(chat);
      }
      if (keep.size) { if (view.panel.parentElement !== group) group.append(view.panel); }
      else view.panel.remove();
    }
    for (const [group, view] of panels) if (!visible.has(group)) { removePanel(view); panels.delete(group); }
    for (const [node, attr] of marked) if (wanted.get(node)?.[0] !== attr) { node.removeAttribute(attr); marked.delete(node); }
    for (const [node, [attr, value]] of wanted) {
      if (node.getAttribute(attr) !== value) node.setAttribute(attr, value);
      marked.set(node, attr);
    }
    settingsRows = projects;
    if (sections.size) {
      const signature = JSON.stringify([...projects].map(([id, p]) => [id, p.name, [...p.rows].map(([chat, r]) => [chat, r.dataset.appActionSidebarThreadTitle])])) + state.version;
      if (signature !== settingsSignature) { settingsSignature = signature; for (const section of sections) section.refresh(); }
    }
  }
  function schedule() { if (!stopped && frame === null) frame = win.requestAnimationFrame(render); }
  const observer = new win.MutationObserver(records => {
    if (gesture?.menu && (!gesture.menu.isConnected || !gesture.menu.matches(OPEN_MENU))) {
      extendPageMenu();
      if (!gesture.menu.isConnected || !gesture.menu.matches(OPEN_MENU)) disarm();
    } else if (gesture && records.some(r => r.target.closest?.('[role="menu"]') ||
      [...r.addedNodes].some(n => n.nodeType === 1 && (n.matches(OPEN_MENU) || n.querySelector(OPEN_MENU))))) extendPageMenu();
    for (const record of records) {
      if (record.target.closest?.(OWN)) continue;
      if (record.type === "attributes" && record.target.closest(SIDEBAR)) { schedule(); break; }
      if ([...record.addedNodes, ...record.removedNodes].some(n => n.nodeType === 1 && !n.matches(OWN) &&
        (record.target.closest?.(SIDEBAR) || n.matches(SIDEBAR) || n.querySelector(SIDEBAR)))) { schedule(); break; }
    }
  });
  observer.observe(doc.body, { childList:true, subtree:true, attributes:true, attributeFilter:[
    "data-app-action-sidebar-project-id","data-app-action-sidebar-project-collapsed","data-sidebar-project-container-id",
    "data-app-action-sidebar-thread-id","data-app-action-sidebar-thread-title","data-app-action-sidebar-thread-active","data-sidebar-indicator","data-state",
  ] });

  const settings = api.settings.register({ id:"departments", title:"Departments", render(root) {
    const section = makeSettings(doc, root, () => ({ projects:settingsRows, state }), invoke);
    sections.add(section);
    render();
    section.refresh();
    return () => sections.delete(section);
  } });
  render();
  return {
    update(next) {
      if (next.version <= state.version) return;
      state = next;
      pattern = state.pattern ? new RegExp(state.pattern) : null;
      schedule();
    },
    stop() {
      stopped = true;
      observer.disconnect();
      if (frame !== null) win.cancelAnimationFrame(frame);
      for (const type of menuEvents) doc.removeEventListener(type, menuGesture, true);
      disarm();
      for (const [node, attr] of marked) node.removeAttribute(attr);
      for (const view of panels.values()) removePanel(view);
      settings.unregister(); style.remove(); sections.clear();
    },
  };
}

function makeSettings(doc, root, read, invoke) {
  root.classList.add("departments-settings");
  const projectSelect = doc.createElement("select"), roles = doc.createElement("div");
  const input = doc.createElement("input"), error = doc.createElement("span");
  input.placeholder = MODEL_PREFIX;
  input.maxLength = 200;
  const apply = button(doc, "", "Save display pattern");
  apply.textContent = "Save";
  function field(text, control) {
    const label = doc.createElement("label");
    label.append(text, control);
    return label;
  }
  const example = doc.createElement("small");
  example.textContent = "Leave blank for full titles. To hide A - and S - prefixes, use " + MODEL_PREFIX;
  apply.onclick = async () => {
    try { if (input.value) new RegExp(input.value); }
    catch { error.textContent = "Invalid regular expression."; return; }
    const result = await invoke("pattern", input.value);
    error.textContent = result ? "Saved" : "Could not save this pattern.";
  };
  root.replaceChildren(field("Project", projectSelect), roles, field("Hide matching title text", input), example, apply, error);
  let previousPattern;
  function refresh() {
    const { projects, state } = read();
    const selected = projectSelect.value;
    projectSelect.replaceChildren();
    for (const [id, p] of projects) projectSelect.add(new doc.defaultView.Option(p.name, id));
    if (projects.has(selected)) projectSelect.value = selected;
    if (state.pattern !== previousPattern) { input.value = previousPattern = state.pattern; }
    const project = projectSelect.value, current = projects.get(project);
    const saved = state.projects[project] || {};
    roles.replaceChildren();
    for (const chat of new Set([...(current?.rows.keys() || []), ...Object.keys(saved)])) {
      const title = current?.rows.get(chat)?.dataset.appActionSidebarThreadTitle || saved[chat]?.title || chat;
      const select = doc.createElement("select");
      for (const role of ["None","Primary","Worker"]) select.add(new doc.defaultView.Option(role, role));
      select.value = saved[chat]?.role || "None";
      select.onchange = async () => {
        const result = await invoke("assign", { project, chat, title }, select.value);
        if (!result) { select.value = saved[chat]?.role || "None"; error.textContent = "Could not save the role. Expand the project and try again."; }
      };
      roles.append(field(title, select));
    }
    if (!roles.childElementCount) roles.textContent = "Expand the project in the sidebar to choose a chat.";
  }
  projectSelect.onchange = refresh;
  return { refresh };
}

let active;
module.exports = {
  async start(api) {
    if (api.process === "main") { active = require("./main.js").start(api); return; }
    if (!/^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(document.location.href)) return;
    let latest, sidebar;
    const receive = state => { if (!latest || state.version > latest.version) { latest = state; sidebar?.update(state); } };
    const unsubscribe = api.ipc.on("changed", receive);
    try {
      receive(await api.ipc.invoke("load"));
      sidebar = createSidebar(api, document, latest);
      active = { stop() { unsubscribe(); sidebar.stop(); } };
    } catch (error) { unsubscribe(); throw error; }
  },
  stop() { active?.stop(); active = undefined; },
  __test: { createSidebar },
};
