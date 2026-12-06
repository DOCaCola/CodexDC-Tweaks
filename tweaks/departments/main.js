"use strict";

const prefix = "codexpp:local.departments:";
const roles = ["Primary", "Worker", "None"];
const isPage = wc => !wc.isDestroyed() && /^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(wc.getURL());

// Read the destination Codex gave this specific row, including any host query.
// Keeping the destination lets a department open even outside the native list cutoff.
function rowRoute({ project, chat }) {
  for (const row of document.querySelectorAll("[data-app-action-sidebar-thread-row]")) {
    const group = row.closest("[data-sidebar-project-container-id]");
    if (!group || JSON.stringify([group.dataset.sidebarProjectKind, group.dataset.sidebarProjectContainerId]) !== project
      || JSON.stringify([row.dataset.appActionSidebarThreadHostId || "", row.dataset.appActionSidebarThreadId]) !== chat) continue;
    const link = row.querySelector("a[data-interactive-row-link]");
    if (link) return link.getAttribute("href");
    const fiber = Object.keys(row).find(key => key.startsWith("__reactFiber$"));
    for (let node = row[fiber]; node && node.stateNode !== group; node = node.return) {
      if (typeof node.memoizedProps?.href === "string") return node.memoizedProps.href;
    }
  }
  return null;
}

function start(api) {
  const { ipcMain, Menu, MenuItem, webContents } = require("electron");
  const pending = new WeakMap();
  let version = 0;
  let active = true;
  let writes = Promise.resolve();
  function snapshot() {
    return { version, projects: api.storage.get("projects", {}), pattern: api.storage.get("pattern", "") };
  }
  function publish() {
    version++;
    const state = snapshot();
    for (const wc of webContents.getAllWebContents()) if (isPage(wc)) wc.send(prefix + "changed", state);
    return state;
  }
  function validPair(text) {
    if (typeof text !== "string") return false;
    try { const ids = JSON.parse(text); return Array.isArray(ids) && ids.length === 2 && ids.every(v => typeof v === "string") && !!ids[1]; }
    catch { return false; }
  }
  async function assign(wc, target, role) {
    if (!isPage(wc) || !validPair(target?.project) || !validPair(target?.chat) || typeof target.title !== "string" || !roles.includes(role)) throw Error("Invalid department assignment");
    const prior = snapshot().projects[target.project]?.[target.chat];
    let route = prior?.route;
    if (role !== "None" && !route) {
      route = await wc.executeJavaScript("(" + rowRoute + ")(" + JSON.stringify({ project: target.project, chat: target.chat }) + ")");
      if (!route && JSON.parse(target.chat)[1].startsWith("local:")) {
        const [host, id] = JSON.parse(target.chat);
        if (host === "local") route = "/local/" + encodeURIComponent(id.slice(6));
      }
      if (typeof route !== "string" || !/^\/(?!\/)/.test(route) || /[\\\x00-\x1f]/.test(route)) throw Error("Open this project's chat list and assign the role from its row.");
    }
    if (!active) return;
    const projects = { ...snapshot().projects };
    const chats = { ...projects[target.project] };
    if (role === "None") delete chats[target.chat];
    else chats[target.chat] = { role, title: target.title, route };
    if (Object.keys(chats).length) projects[target.project] = chats;
    else delete projects[target.project];
    api.storage.set("projects", projects);
    return publish();
  }
  function saveRole(wc, target, role) {
    const result = writes.then(() => assign(wc, target, role));
    writes = result.catch(() => {});
    return result;
  }
  function choices(wc, target) {
    const current = snapshot().projects[target.project]?.[target.chat]?.role ?? "None";
    return roles.map(role => ({
      label: role, type: "radio", checked: role === current,
      click: () => { if (active) saveRole(wc, target, role).catch(error => api.log.error("Could not save department role", error)); },
    }));
  }
  const handlers = {
    load: () => snapshot(),
    assign: (event, target, role) => saveRole(event.sender, target, role),
    choose(event, target) {
      const { BrowserWindow } = require("electron");
      Menu.buildFromTemplate(choices(event.sender, target)).popup({ window: BrowserWindow.fromWebContents(event.sender) });
    },
    rename(_event, project, chat, oldTitle, title) {
      const projects = snapshot().projects, info = projects[project]?.[chat];
      if (!info || info.title !== oldTitle || typeof title !== "string" || !title) return;
      api.storage.set("projects", { ...projects, [project]: { ...projects[project], [chat]: { ...info, title } } });
      return publish();
    },
    pattern(_event, value) {
      if (typeof value !== "string" || value.length > 200) throw Error("Use a pattern of up to 200 characters.");
      if (value) new RegExp(value);
      api.storage.set("pattern", value);
      return publish();
    },
    open(event, project, chat) {
      const saved = snapshot().projects[project]?.[chat];
      if (saved?.route) event.sender.send("codex_desktop:message-for-view", { type: "navigate-to-route", path: saved.route });
    },
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(prefix + channel, (event, ...args) => {
      if (!isPage(event.sender)) throw Error("Departments requires a Codex window");
      return handler(event, ...args);
    });
  }
  function arm(event, request) {
    if (request && isPage(event.sender)) pending.set(event.sender, { ...request, time: Date.now() });
    else pending.delete(event.sender);
  }
  ipcMain.on(prefix + "context", arm);
  // Codex owns the menu, including its stock actions. Append to the popup only
  // for the project-row context gesture in the originating window and position.
  const popup = Menu.prototype.popup;
  function departmentPopup(options) {
    const wc = options?.window?.webContents;
    const request = wc && pending.get(wc);
    if (request) {
      pending.delete(wc);
      const zoom = wc.getZoomFactor();
      if (Date.now() - request.time < 3000 && Math.abs(request.x * zoom - options.x) <= 2 && Math.abs(request.y * zoom - options.y) <= 2) {
        const { target } = request;
        this.append(new MenuItem({ type: "separator" }));
        this.append(new MenuItem({ label: "Department role", submenu: choices(wc, target) }));
      }
    }
    return popup.call(this, options);
  }
  Menu.prototype.popup = departmentPopup;
  return { stop() {
    active = false;
    if (Menu.prototype.popup === departmentPopup) Menu.prototype.popup = popup;
    ipcMain.removeListener(prefix + "context", arm);
    for (const name of Object.keys(handlers)) ipcMain.removeHandler(prefix + name);
  } };
}

module.exports = { start };
