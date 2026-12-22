"use strict";

const STYLE_ID = "codexpp-message-timestamps-style";
const TOOLTIP_ID = "codexpp-message-timestamp-tooltip";
const HOVER_DELAY_MS = 400;
const USER_MESSAGE_SELECTOR = '[class~="group/user-message"]';
const USER_ROW_SELECTOR = 'div:has(> h4[data-conversation-role="user"])';
const ASSISTANT_HEADING_SELECTOR = 'h4[data-conversation-role="assistant"]';
const ASSISTANT_MESSAGE_SELECTOR = `.group:has(> ${ASSISTANT_HEADING_SELECTOR})`;
const MESSAGE_SELECTOR = `${USER_MESSAGE_SELECTOR}, ${USER_ROW_SELECTOR}, ${ASSISTANT_MESSAGE_SELECTOR}`;
const CONTROL_SELECTOR = 'a[href], button, input, textarea, select, [role="button"], [contenteditable], [title]';
// These match Codex's timestamp component in each of its message placements.
const NATIVE_TIME_SELECTOR = "span.text-xs.text-tertiary[title]";
const USER_ACTION_TIME_SELECTOR = `.turn-action-controls > ${NATIVE_TIME_SELECTOR}[class~="me-1.5"]`;
const USER_HEADER_TIME_SELECTOR = `${NATIVE_TIME_SELECTOR}.select-none`;
const ASSISTANT_ACTION_TIME_WRAPPER = '.turn-action-controls > span[class~="ms-1.5"].opacity-0';
const ASSISTANT_HEADER_TIME_WRAPPER = "div.mb-3.select-none";
const STORAGE_KEYS = Object.freeze({
  user: "alwaysShowUserMessages",
  assistant: "alwaysShowAssistantMessages",
});

let hoverTimer = null;
let hoveredMessage = null;
let tooltip = null;
let settingsHandle = null;
let reactApi = null;
let preferences;

function readPreferences(storage) {
  return {
    user: storage.get(STORAGE_KEYS.user, true) !== false,
    assistant: storage.get(STORAGE_KEYS.assistant, true) !== false,
  };
}

// Props of the nearest component above a fiber, skipping host elements.
function ownerProps(fiber) {
  for (let owner = fiber?.return; owner; owner = owner.return) {
    if (typeof owner.type !== "string") {
      return owner.memoizedProps;
    }
  }
  return null;
}

function readTooltipText(message, kind) {
  const assistant = kind === "assistant";
  const nativeTime = message.querySelector(assistant
    ? `:scope > ${ASSISTANT_ACTION_TIME_WRAPPER} > ${NATIVE_TIME_SELECTOR}, :scope > ${ASSISTANT_HEADER_TIME_WRAPPER} > ${NATIVE_TIME_SELECTOR}`
    : `:scope > ${USER_HEADER_TIME_SELECTOR}, ${USER_ACTION_TIME_SELECTOR}`);
  if (nativeTime?.title) {
    return nativeTime.title;
  }

  // Compact prompts and progress updates carry a send time in React props.
  let sentAtMs;
  if (assistant) {
    const heading = message.querySelector(`:scope > ${ASSISTANT_HEADING_SELECTOR}`);
    const item = ownerProps(reactApi.getFiber(heading)?.return)?.item;
    if (item?.type === "assistant-message") {
      // Desktop retains the original item's recorded start here even when
      // reloading a turn drops the per-message send time for progress updates.
      sentAtMs = item.sentAtMs ?? item.sourceStartedAtMs;
    }
  } else {
    const prompt = message.matches(USER_MESSAGE_SELECTOR) ? message : message.querySelector(USER_MESSAGE_SELECTOR);
    if (prompt) {
      sentAtMs = ownerProps(reactApi.getFiber(prompt))?.sentAtMs;
    }
  }

  const date = Number(sentAtMs);
  if (date > 0 && date <= 8.64e15) {
    return new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
      dateStyle: "full",
      timeStyle: "long",
    }).format(date);
  }
  return null;
}

function showTooltip(message, text, x, y) {
  if (!tooltip) {
    tooltip = document.createElement("div");
    tooltip.id = TOOLTIP_ID;
    tooltip.setAttribute("role", "tooltip");
    tooltip.setAttribute("popover", "manual");
  }
  tooltip.textContent = text;
  message.append(tooltip);
  tooltip.showPopover();
  const { width, height } = tooltip.getBoundingClientRect();
  const margin = 8;
  const offset = 14;
  tooltip.style.left = `${Math.max(margin, Math.min(x, window.innerWidth - width - margin))}px`;
  const top = y + offset + height <= window.innerHeight - margin ? y + offset : y - offset - height;
  tooltip.style.top = `${Math.max(margin, top)}px`;
}

function dismissTooltip() {
  clearTimeout(hoverTimer);
  hoverTimer = null;
  hoveredMessage = null;
  tooltip?.remove();
}

function onPointerOver(event) {
  if (event.pointerType === "touch" || event.buttons !== 0 || !(event.target instanceof Element)) {
    return;
  }
  const target = event.target;
  let message = target.closest(MESSAGE_SELECTOR);
  if (message?.matches(USER_MESSAGE_SELECTOR) && message.parentElement?.matches(USER_ROW_SELECTOR)) {
    message = message.parentElement;
  }
  // Existing native titles and control tooltips take precedence on their own targets.
  if (!message || target.closest(CONTROL_SELECTOR)) {
    dismissTooltip();
    return;
  }
  if (message === hoveredMessage) {
    return;
  }
  dismissTooltip();
  const kind = message.matches(ASSISTANT_MESSAGE_SELECTOR) ? "assistant" : "user";
  if (!preferences[kind]) {
    return;
  }

  hoveredMessage = message;
  const { clientX, clientY } = event;
  hoverTimer = setTimeout(() => {
    hoverTimer = null;
    if (!message.isConnected) {
      dismissTooltip();
      return;
    }
    const text = readTooltipText(message, kind);
    if (text) {
      showTooltip(message, text, clientX, clientY);
    }
  }, HOVER_DELAY_MS);
}

function onPointerOut(event) {
  if (hoveredMessage && !(event.relatedTarget instanceof Node && hoveredMessage.contains(event.relatedTarget))) {
    dismissTooltip();
  }
}

function onKeyDown(event) {
  if (event.key === "Escape") {
    dismissTooltip();
  }
}

function installStyle() {
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.append(style);
  }
  style.textContent = `
    ${preferences.user ? `
      ${USER_MESSAGE_SELECTOR} ${USER_ACTION_TIME_SELECTOR},
      ${USER_ROW_SELECTOR} > ${USER_HEADER_TIME_SELECTOR} {
        display: none;
      }
    ` : ""}
    ${preferences.assistant ? `
      ${ASSISTANT_MESSAGE_SELECTOR} > ${ASSISTANT_ACTION_TIME_WRAPPER}:has(> ${NATIVE_TIME_SELECTOR}),
      ${ASSISTANT_MESSAGE_SELECTOR} > ${ASSISTANT_HEADER_TIME_WRAPPER}:has(> ${NATIVE_TIME_SELECTOR}) {
        display: none;
      }
    ` : ""}
    #${TOOLTIP_ID} {
      position: fixed;
      inset: auto;
      margin: 0;
      max-width: calc(100vw - 16px);
      pointer-events: none;
      padding: 4px 8px;
      border: 0;
      border-radius: 6px;
      background: var(--color-token-bg-inverse, CanvasText);
      color: var(--color-token-text-inverse, Canvas);
      font-size: 12px;
      line-height: 1.5;
      box-shadow: 0 2px 6px #0003;
    }
  `;
}

function applyPreferences(nextPreferences) {
  preferences = nextPreferences;
  dismissTooltip();
  installStyle();
}

function renderSettings(root, api) {
  root.innerHTML = "";

  const layout = document.createElement("div");
  layout.className = "flex flex-col gap-3";

  const heading = document.createElement("div");
  heading.className = "flex flex-col gap-0.5";
  const title = document.createElement("div");
  title.className = "text-sm font-medium text-token-text-primary";
  title.textContent = "Timestamp tooltips";
  const description = document.createElement("div");
  description.className = "text-sm text-token-text-secondary";
  description.textContent = "Disabled message types keep Codex's default timestamp behavior.";
  heading.append(title, description);
  layout.appendChild(heading);

  const listeners = [];
  const options = [
    {
      key: "user",
      label: "Sent messages",
      description: "Show the send time when you hover a prompt.",
    },
    {
      key: "assistant",
      label: "Agent responses",
      description: "Show the send time when you hover a response or progress update.",
    },
  ];

  for (const option of options) {
    const row = document.createElement("label");
    row.className = "flex cursor-pointer items-start justify-between gap-4";

    const text = document.createElement("span");
    text.className = "flex min-w-0 flex-col";
    const label = document.createElement("span");
    label.className = "text-sm text-token-text-primary";
    label.textContent = option.label;
    const detail = document.createElement("span");
    detail.className = "text-xs text-token-text-secondary";
    detail.textContent = option.description;
    text.append(label, detail);

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = preferences[option.key];
    input.setAttribute("aria-label", option.label);
    input.style.width = "16px";
    input.style.height = "16px";
    input.style.marginTop = "2px";
    input.style.accentColor = "var(--color-token-text-primary)";

    const onChange = () => {
      const nextPreferences = {
        ...preferences,
        [option.key]: input.checked,
      };
      api.storage.set(STORAGE_KEYS[option.key], input.checked);
      applyPreferences(nextPreferences);
    };
    input.addEventListener("change", onChange);
    listeners.push(() => input.removeEventListener("change", onChange));

    row.append(text, input);
    layout.appendChild(row);
  }

  root.appendChild(layout);
  return () => {
    for (const removeListener of listeners) {
      removeListener();
    }
  };
}

function start(api) {
  reactApi = api.react;
  preferences = readPreferences(api.storage);
  settingsHandle = api.settings?.register({
    id: "visibility",
    title: "Message timestamps",
    render(root) {
      return renderSettings(root, api);
    },
  }) ?? null;

  installStyle();
  document.addEventListener("pointerover", onPointerOver);
  document.addEventListener("pointerout", onPointerOut);
  document.addEventListener("pointerdown", dismissTooltip);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("scroll", dismissTooltip, true);
  window.addEventListener("blur", dismissTooltip);
  api.log.info("Message Timestamps started");
}

function stop() {
  settingsHandle?.unregister();
  settingsHandle = null;
  document.removeEventListener("pointerover", onPointerOver);
  document.removeEventListener("pointerout", onPointerOut);
  document.removeEventListener("pointerdown", dismissTooltip);
  document.removeEventListener("keydown", onKeyDown);
  document.removeEventListener("scroll", dismissTooltip, true);
  window.removeEventListener("blur", dismissTooltip);
  dismissTooltip();
  tooltip = null;
  document.getElementById(STYLE_ID)?.remove();
  reactApi = null;
}

module.exports = { start, stop };
