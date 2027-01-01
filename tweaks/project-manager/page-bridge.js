"use strict";

const { installProjectVisibility } = require("./project-visibility.js");

// Serialized by the host into the app page's main world. Keep self-contained.
// The renderer half runs in the preload's isolated world, which sees neither
// live React fibers nor the app's modules. This bridge answers its requests:
//
// - Thread projects. Recents and pinned rows sit outside their project's list.
//   The sidebar resolves each thread's home container (a Map high above the
//   row), which the isolated world's fiber snapshots cannot reach.
// - Chat icons. Codex's emoji picker and, where the operating system draws the
//   chat menu, the entry that opens it.
// - Color controls. Codex lazy-loads its Appearance settings from Rspack
//   chunks. On first use the page loads them through its own module runtime
//   and reuses their accent dropdown and HexColorPicker components. Modules
//   are found by semantic source and export shape, never by build hashes.
async function installPageBridge(enabled, loadModule = url => import(url)) {
  const key = "__codexdcProjectManager__";
  globalThis[key]?.stop();
  delete globalThis[key];
  if (!enabled) return;
  const roots = new Map();
  const projectActions = new Map();
  let active = true;
  let components;
  let emojiComponents;
  let chatMenu;

  const projectRow = "[data-app-action-sidebar-project-row][data-app-action-sidebar-project-id]";
  const chatRow = "[data-app-action-sidebar-thread-row][data-app-action-sidebar-thread-id]";
  const chatTitle = "button.conversation-header-control.text-conversation-title";
  function linkedMenuActions(menu, localId) {
    if (!menu || !localId) return null;
    if (Array.isArray(menu)) {
      for (const child of menu) {
        const actions = linkedMenuActions(child, localId);
        if (actions) return actions;
      }
    } else if (menu.props?.linkedLocalProjectId === localId) {
      return menu.props.ref?.current;
    } else if (menu.type === Symbol.for("react.fragment")) {
      return linkedMenuActions(menu.props.children, localId);
    }
    return null;
  }
  function prepareProjectMenu(event) {
    if (event.type === "keydown" && event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    const header = event.target instanceof Element && event.target.closest(projectRow);
    if (!header || event.target.closest("[data-native-menu-surface]")) return;
    const id = header.getAttribute("data-app-action-sidebar-project-id");
    const fiberKey = Object.getOwnPropertyNames(header).find(name => name.startsWith("__reactFiber$"));
    for (let fiber = header[fiberKey]; fiber; fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (props?.projectId !== id) continue;
      const container = header.closest("[data-sidebar-project-container-id^='project:']");
      const localId = container?.getAttribute("data-sidebar-project-container-id").slice("project:".length);
      const actions = props.actions?.props?.actionsRef?.current ?? linkedMenuActions(props.actions?.props?.menu, localId);
      if (typeof actions?.getContextMenuItems !== "function") continue;
      const previous = projectActions.get(header);
      if (previous?.wrapped === actions.getContextMenuItems) return;
      previous?.restore();
      const original = actions.getContextMenuItems;
      function item(name, label, eventName) {
        return {
          id: "codexdc-project-" + name,
          message: { id: "codexdc.projectManager." + name, defaultMessage: label },
          selectAfterClose: true,
          onSelect() {
            if (active && header.isConnected && header.getAttribute("data-app-action-sidebar-project-id") === id) {
              header.dispatchEvent(new Event(eventName, { bubbles: true }));
            }
          },
        };
      }
      // Codex's context menu reads this imperative handle when it opens.
      // Register a descriptor before it builds the operating system menu.
      function getContextMenuItems(...args) {
        const items = Reflect.apply(original, this, args);
        const edit = items.findIndex(item => item.id === "edit-project");
        const position = edit >= 0 && edit + 1 < items.length ? edit + 1 : Math.max(0, edit);
        const hidden = JSON.parse(document.documentElement.getAttribute("data-codexdc-hidden-projects") ?? '{"projects":{}}').projects;
        return [
          ...items.slice(0, position),
          item("color", "Project color…", "codexdc:open-project-color"),
          // Absent after an unsupported Codex update stopped hiding projects.
          ...(hidden ? [item("visibility", (localId ?? id) in hidden ? "Unhide project" : "Hide project",
            "codexdc:toggle-project-visibility")] : []),
          ...items.slice(position),
        ];
      }
      actions.getContextMenuItems = getContextMenuItems;
      projectActions.set(header, {
        wrapped: getContextMenuItems,
        restore() {
          if (actions.getContextMenuItems === getContextMenuItems) actions.getContextMenuItems = original;
        },
      });
      return;
    }
  }

  // Answers [projectKind | null, projectId] or null. Activity rows carry their
  // full project group; other rows report the sidebar's resolved home project.
  function threadProject(row) {
    const threadKey = row.getAttribute("data-app-action-sidebar-thread-id");
    const fiberKey = Object.getOwnPropertyNames(row).find(name => name.startsWith("__reactFiber$"));
    let threadId = null;
    for (let fiber = row[fiberKey]; fiber; fiber = fiber.return) {
      const props = fiber.memoizedProps;
      const group = props?.projectGroup ?? props?.secondaryContent?.props?.projectGroup;
      if (group?.projectId != null && group.projectKind != null) return [group.projectKind, group.projectId];
      const entry = props?.entry;
      if (threadId === null && entry?.key === threadKey) {
        threadId = entry.kind === "remote" ? entry.task.id : entry.conversationId;
      }
      const homes = props?.homeContainerIdByThreadId;
      if (homes instanceof Map) {
        const home = homes.get(threadId);
        return home?.startsWith("project:") ? [null, home.slice("project:".length)] : null;
      }
    }
    return null;
  }
  const onThread = event => {
    const row = event.target;
    if (!(row instanceof Element) || !row.matches(chatRow)) return;
    row.setAttribute("data-codexdc-project-thread", JSON.stringify(threadProject(row)));
  };
  const onChatId = event => {
    const node = event.target;
    if (!(node instanceof Element) || !node.matches(chatRow + ", " + chatTitle)) return;
    const fiberKey = Object.getOwnPropertyNames(node).find(name => name.startsWith("__reactFiber$"));
    for (let fiber = node[fiberKey]; fiber; fiber = fiber.return) {
      // Everything above the list belongs to other chats.
      if (fiber.stateNode instanceof Element && fiber.stateNode.matches("[role='list'], [data-app-action-sidebar-scroll]")) return;
      const id = (fiber.memoizedProps?.entry ?? fiber.memoizedProps)?.conversationId;
      if (id === undefined) continue;
      // Null while the chat is being created.
      if (id !== null) node.setAttribute("data-codexdc-chat-id", id);
      return;
    }
  };

  // Codex draws the chat menu in the page on Windows, where the renderer half
  // adds the entry. Elsewhere it passes the entries to this function.
  function prepareChatMenu(event) {
    if (event.type === "keydown" && event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    const row = event.target instanceof Element ? event.target.closest(chatRow) : null;
    if (chatMenu) chatMenu.row = row;
    if (!row || typeof window.showNativeContextMenu !== "function" || window.showNativeContextMenu === chatMenu?.wrapped) return;
    const original = window.showNativeContextMenu;
    const menu = chatMenu = {
      row,
      async wrapped(items, ...rest) {
        const target = menu.row;
        menu.row = null;
        const rename = items.findIndex(item => item.id === "rename-thread");
        if (!active || !target?.isConnected || rename < 0) return original.call(window, items, ...rest);
        const entry = { id: "codexdc-chat-icon", label: "Chat icon…", enabled: true };
        const choice = await original.call(window, [...items.slice(0, rename + 1), entry, ...items.slice(rename + 1)], ...rest);
        if (choice?.id !== entry.id) return choice;
        if (active && target.isConnected) target.dispatchEvent(new Event("codexdc:choose-chat-icon", { bubbles: true }));
        return { id: null };
      },
      restore() { if (window.showNativeContextMenu === menu.wrapped) window.showNativeContextMenu = original; },
    };
    window.showNativeContextMenu = menu.wrapped;
  }

  async function loadRuntime() {
    // Each app page loads one Rspack runtime entry. Importing the page's own,
    // already evaluated module scripts returns those instances without side effects.
    const runtimes = [];
    for (const script of document.querySelectorAll("script[type=module][src]")) {
      const module = await loadModule(script.src);
      if (typeof module.__webpack_require__ === "function") runtimes.push(module.__webpack_require__);
    }
    if (runtimes.length !== 1) throw new Error("Unsupported Codex module runtime");
    const runtime = runtimes[0];
    function loaded(test, kind) {
      const found = new Set(Object.values(runtime.c).map(module => module.exports).filter(test));
      if (found.size !== 1) throw new Error("Unsupported Codex " + kind + " module");
      return found.values().next().value;
    }
    const React = loaded(exports => typeof exports?.createElement === "function"
      && typeof exports.useState === "function" && typeof exports.version === "string", "React");
    const client = loaded(exports => typeof exports?.createRoot === "function", "React DOM client");
    return { runtime, React, client };
  }
  async function loadEmojiPicker() {
    const { runtime, React, client } = await loadRuntime();
    // The app's wrapper that loads the picker's own chunk when it is rendered.
    const ids = Object.keys(runtime.m).filter(id => {
      const source = String(runtime.m[id]);
      return source.includes(".SymbolBrowser") && source.includes("suspendToParent");
    });
    const pickers = ids.length === 1 ? Object.values(runtime(ids[0])) : [];
    if (pickers.length !== 1 || typeof pickers[0] !== "function") throw new Error("Unsupported Codex emoji picker module");
    return { React, client, Picker: pickers[0] };
  }

  async function loadComponents() {
    const { runtime, React, client } = await loadRuntime();
    // Replay the app's own lazy import of the Appearance settings page. The
    // module ID is the only string the .then() callback passes to the runtime.
    const site = /\(await (Promise\.all\(\[[^\]]*\]\)|[$\w]+\.e\([^()]*\))\.then\([^"]*"([^"]+)"\)\)\)\.GeneralSettings\b/g;
    const sites = new Map();
    for (const factory of Object.values(runtime.m)) {
      const source = String(factory);
      if (!source.includes(".GeneralSettings")) continue;
      for (const match of source.matchAll(site)) {
        sites.set(match[2], [...match[1].matchAll(/\.e\(([^()]+)\)/g)].map(chunk => JSON.parse(chunk[1])));
      }
    }
    if (sites.size !== 1) throw new Error("Unsupported Codex Appearance settings import");
    const [[settingsId, chunks]] = sites;
    await Promise.all(chunks.map(chunk => runtime.e(chunk)));
    const settings = String(runtime.m[settingsId]);
    const requireName = /^[^(]*\(\s*[$\w]+\s*,\s*[$\w]+\s*,\s*([$\w]+)\s*\)/.exec(settings)?.[1];
    if (!requireName) throw new Error("Unsupported Codex Appearance settings module");
    const imports = new Map([...settings.matchAll(new RegExp("([$\\w]+)=" + requireName.replace(/\$/g, "\\$") + "\\(\"([^\"]+)\"\\)", "g"))]
      .map(match => [match[1], match[2]]));
    function member(pattern, kind) {
      const match = pattern.exec(settings);
      const id = match && imports.get(match[1]);
      const value = id && runtime(id)[match[2]];
      if (!value) throw new Error("Unsupported Appearance " + kind);
      return value;
    }
    const Trigger = member(/\(0,[$\w]+\.jsxs\)\(([$\w]+)\.([$\w]+),\{(?:"aria-label"|settingLabel):[^{}]*?color:"outlineSurface"/, "dropdown trigger");
    const Menu = member(/\(0,[$\w]+\.jsx\)\(([$\w]+)\.([$\w]+)\.RadioItem,\{value:"custom"/, "dropdown menu");
    const Dropdown = member(/\(0,[$\w]+\.jsx\)\(([$\w]+)\.([$\w]+),\{align:"end",contentWidth:"menu",triggerButton:/, "dropdown");
    const pickerModules = [...new Set(imports.values())].filter(id => {
      const source = String(runtime.m[id]);
      return source.includes(".react-colorful__saturation-pointer") && source.includes("colorModel:");
    });
    if (pickerModules.length !== 1) throw new Error("Unsupported Codex color picker module");
    const [pickerId] = pickerModules;
    // Read the component export from the JSX that renders it in Appearance.
    const pickerExports = new Set();
    for (const [, local, name] of settings.matchAll(/\(0,[$\w]+\.jsxs?\)\(([$\w]+)\.([$\w]+),/g)) {
      if (imports.get(local) === pickerId) pickerExports.add(name);
    }
    const [pickerExport] = pickerExports;
    const Picker = pickerExports.size === 1 && runtime(pickerId)[pickerExport];
    if (!Picker) throw new Error("Unsupported Codex color picker interface");
    return { React, client, Trigger, Menu, Dropdown, Picker };
  }

  function mount(client, node, element) {
    // Preserve each root across requests and external updates.
    let root = roots.get(node);
    if (!root) {
      root = client.createRoot(node);
      roots.set(node, root);
    }
    root.render(element);
    node.setAttribute("data-codexdc-picker-state", "ready");
  }

  function emojiPicker(React, Picker, node) {
    const value = node.getAttribute("data-codexdc-emoji");
    function choose(emoji) {
      node.setAttribute("data-codexdc-emoji", emoji);
      node.dispatchEvent(new Event("codexdc:emoji-selected", { bubbles: true }));
    }
    let element = React.createElement(Picker, {
      capabilities: { emoji: { selectedEmojis: value ? [value] : [] } },
      onSelect: choice => choose(choice.value),
      onClear: value ? () => choose("") : undefined,
    });
    // The picker reads the app's language and stores from its contexts. Pass
    // on the ones around the sidebar.
    const sidebar = document.querySelector("[data-app-action-sidebar-scroll]");
    const fiberKey = Object.getOwnPropertyNames(sidebar).find(name => name.startsWith("__reactFiber$"));
    const CONTEXT_PROVIDER = 10;
    for (let fiber = sidebar[fiberKey]; fiber; fiber = fiber.return) {
      if (fiber.tag === CONTEXT_PROVIDER) element = React.createElement(fiber.type, { value: fiber.memoizedProps.value }, element);
    }
    return element;
  }

  function ColorSelect({ node, value }) {
    const { React, Trigger, Menu, Dropdown } = components;
    const [selection, setSelection] = React.useState(value);
    React.useEffect(() => { setSelection(value); }, [value]);
    const options = JSON.parse(node.getAttribute("data-codexdc-color-options"));
    const chosen = options.find(option => option[0] === selection);
    const swatch = color => color && React.createElement("span", {
      className: "size-3 shrink-0 rounded-full border border-default",
      style: { backgroundColor: color }, "aria-hidden": true,
    });
    const trigger = React.createElement(Trigger, {
      "aria-label": node.getAttribute("aria-label"), color: "outlineSurface", radius: "full", size: "menuRow",
      className: "w-full max-w-36 max-sm:max-w-none",
    }, swatch(chosen?.[2]), chosen?.[1]);
    return React.createElement(Dropdown, {
      align: "end", contentWidth: "menu", triggerButton: trigger,
      portalContainer: node.closest("dialog") ?? document.body,
    }, React.createElement(Menu.Section, null,
      React.createElement(Menu.RadioGroup, { value: selection }, options.map(([id, label, color]) =>
        React.createElement(Menu.RadioItem, {
          key: id, value: id,
          onSelect() {
            setSelection(id);
            node.setAttribute("data-codexdc-color-value", id);
            // Let the native menu finish closing and restoring focus
            // before the renderer opens the custom-color popover.
            setTimeout(() => {
              if (active && node.isConnected) node.dispatchEvent(new Event("codexdc:project-color-selection", { bubbles: true }));
            }, 0);
          },
        }, React.createElement("span", { className: "flex items-center gap-2" }, swatch(color), label)),
      )),
    ));
  }

  const observer = new MutationObserver(() => {
    for (const [node, root] of roots) {
      if (!node.isConnected) { root.unmount(); roots.delete(node); }
    }
    for (const [header, entry] of projectActions) {
      if (!header.isConnected) { entry.restore(); projectActions.delete(header); }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const onRequest = async event => {
    const node = event.target;
    if (!(node instanceof Element)
      || !node.matches("[data-codexdc-custom-picker], [data-codexdc-color-select], [data-codexdc-emoji-picker]")) return;
    try {
      if (node.matches("[data-codexdc-emoji-picker]")) {
        const { React, client, Picker } = await (emojiComponents ??= loadEmojiPicker());
        if (active && node.isConnected) mount(client, node, emojiPicker(React, Picker, node));
        return;
      }
      components ??= loadComponents();
      components = await components;
      if (!active || !node.isConnected) return;
      const { React, client, Picker } = components;
      if (node.matches("[data-codexdc-color-select]")) {
        mount(client, node, React.createElement(ColorSelect, { node, value: node.getAttribute("data-codexdc-color-value") }));
        return;
      }
      mount(client, node, React.createElement(Picker, {
        color: node.getAttribute("data-codexdc-custom-value"),
        className: "codexdc-project-custom-picker",
        onChange(color) {
          node.setAttribute("data-codexdc-custom-value", color.toLowerCase());
          node.dispatchEvent(new Event("codexdc:project-custom-color", { bubbles: true }));
        },
      }));
    } catch (error) {
      console.error("[project-manager] Picker failed", error);
      node.setAttribute("data-codexdc-picker-state", "error");
    }
  };
  document.addEventListener("codexdc:project-color-picker", onRequest);
  document.addEventListener("codexdc:project-color-select", onRequest);
  document.addEventListener("codexdc:emoji-picker", onRequest);
  document.addEventListener("codexdc:project-color-thread", onThread, true);
  document.addEventListener("codexdc:chat-id", onChatId, true);
  document.addEventListener("contextmenu", prepareProjectMenu, true);
  document.addEventListener("keydown", prepareProjectMenu, true);
  document.addEventListener("contextmenu", prepareChatMenu, true);
  document.addEventListener("keydown", prepareChatMenu, true);
  globalThis[key] = {
    stop() {
      active = false;
      observer.disconnect();
      document.removeEventListener("codexdc:project-color-picker", onRequest);
      document.removeEventListener("codexdc:project-color-select", onRequest);
      document.removeEventListener("codexdc:emoji-picker", onRequest);
      document.removeEventListener("codexdc:project-color-thread", onThread, true);
      document.removeEventListener("codexdc:chat-id", onChatId, true);
      document.removeEventListener("contextmenu", prepareProjectMenu, true);
      document.removeEventListener("keydown", prepareProjectMenu, true);
      document.removeEventListener("contextmenu", prepareChatMenu, true);
      document.removeEventListener("keydown", prepareChatMenu, true);
      chatMenu?.restore();
      for (const entry of projectActions.values()) entry.restore();
      projectActions.clear();
      for (const root of roots.values()) root.unmount();
      roots.clear();
    },
  };
  // The renderer may have resolved rows before this bridge was installed.
  document.dispatchEvent(new Event("codexdc:project-manager-bridge"));
}

function startPageBridge(api) {
  const { app, webContents } = require("electron");
  const pages = new Map();
  const queues = globalThis[Symbol.for("codexdc.project-manager.page-bridge-queues")] ??= new Map();
  let active = true;
  function configure(contents, enabled) {
    const previous = queues.get(contents) ?? Promise.resolve();
    async function run(name, install, pages) {
      if (contents.isDestroyed() || (enabled && !active) || !pages.test(contents.getURL())) return;
      try { await contents.executeJavaScript("(" + install + ")(" + enabled + ")"); }
      catch (error) { if (!contents.isDestroyed()) api.log.error(name + " failed", error); }
    }
    const next = previous.then(async () => {
      await run("Project Manager page bridge", installPageBridge, /^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/);
      // Popped-out side panel tabs have no sidebar.
      await run("Hiding projects", installProjectVisibility, /^app:\/\/-\/index\.html(?:[?#]|$)/);
    });
    queues.set(contents, next);
    return next;
  }
  function attach(contents) {
    if (pages.has(contents)) return;
    const ready = () => { if (active) void configure(contents, true); };
    pages.set(contents, ready);
    contents.on("dom-ready", ready);
    contents.once("destroyed", () => { pages.delete(contents); queues.delete(contents); });
    ready();
  }
  const created = (_event, contents) => attach(contents);
  app.on("web-contents-created", created);
  for (const contents of webContents.getAllWebContents()) attach(contents);
  return {
    stop() {
      active = false;
      app.removeListener("web-contents-created", created);
      for (const [contents, ready] of pages) {
        contents.removeListener("dom-ready", ready);
        void configure(contents, false);
      }
      pages.clear();
    },
  };
}

module.exports = { startPageBridge, installPageBridge };
