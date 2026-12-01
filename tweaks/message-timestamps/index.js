"use strict";

const STYLE_ID = "codexpp-message-timestamps-style";
// Codex renders message timestamps with one component: a
// span.text-xs.text-tertiary whose title holds the full date. It only renders
// inside an action row or a timestamp header. Prompts hide their action bar
// through --actions-opacity and responses wrap the timestamp in an opacity-0
// span. Messages without an action row, such as progress updates, responses
// without actions and compact prompts, render no timestamp at all although
// their message item carries sentAtMs.
const ACTION_CONTROLS_SELECTOR = ".turn-action-controls";
const TIMESTAMP_SELECTOR = "span.text-xs.text-tertiary[title]";
const ACTION_TIMESTAMP_SELECTOR = `${ACTION_CONTROLS_SELECTOR} ${TIMESTAMP_SELECTOR}`;
const USER_MESSAGE_SELECTOR = '[class~="group/user-message"]';
// Every assistant message renders a screen-reader role heading as the first
// child of its message container.
const ASSISTANT_HEADING_SELECTOR = 'h4[data-conversation-role="assistant"]';
const ACTIONS_OPACITY_SELECTOR = '[class~="opacity-(--actions-opacity)"]';
const TIMESTAMP_PATH_ATTR = "data-codexpp-message-timestamp-path";
const ADDED_TIMESTAMP_ATTR = "data-codexpp-message-timestamp";
// Spacing mirrors Codex's own prompt action bar and response action row.
const ADDED_TIMESTAMP_CLASSES = Object.freeze({
  user: "mx-1 flex min-h-5 items-center select-none",
  assistant: "mt-1.5 flex min-h-5 items-center select-none",
});
const ADDED_TIME_CLASSES = Object.freeze({
  user: "text-xs text-tertiary",
  assistant: "ms-1.5 text-xs text-tertiary",
});
const STORAGE_KEYS = Object.freeze({
  user: "alwaysShowUserMessages",
  assistant: "alwaysShowAssistantMessages",
});
const DEFAULT_PREFERENCES = Object.freeze({
  user: true,
  assistant: true,
});

let observer = null;
let refreshTimer = null;
let domReadyHandler = null;
let settingsHandle = null;
let reactApi = null;
let preferences = { ...DEFAULT_PREFERENCES };
let markedTimestampPaths = new Map();
let addedTimestamps = new Map();
// Reading props crosses into the page's main world, so results are kept per
// element until a DOM change inside that element invalidates them.
let sentAtMsCache = new WeakMap();

function normalizePreferences(value) {
  return {
    user: value?.user !== false,
    assistant: value?.assistant !== false,
  };
}

function readPreferences(storage) {
  return normalizePreferences({
    user: storage.get(STORAGE_KEYS.user, DEFAULT_PREFERENCES.user),
    assistant: storage.get(STORAGE_KEYS.assistant, DEFAULT_PREFERENCES.assistant),
  });
}

function normalizeSentAtMs(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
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

// The timestamp span is the host element rendered directly by Codex's
// timestamp component, so its owner fiber carries the sentAtMs prop.
function readTimestampSentAtMs(fiber) {
  return normalizeSentAtMs(fiber?.return?.memoizedProps?.sentAtMs);
}

// The prompt component renders the group/user-message element itself. It
// receives sentAtMs as null when Codex shows the time in a header instead.
function readUserMessageSentAtMs(fiber) {
  return normalizeSentAtMs(ownerProps(fiber)?.sentAtMs);
}

// The role heading belongs to a small heading component, which the assistant
// message component renders with its conversation item.
function readAssistantMessageSentAtMs(headingFiber) {
  const item = ownerProps(headingFiber?.return)?.item;
  return item?.type === "assistant-message" ? normalizeSentAtMs(item.sentAtMs) : null;
}

function readCachedSentAtMs(cacheElement, fiberElement, readFromFiber) {
  if (!sentAtMsCache.has(cacheElement)) {
    sentAtMsCache.set(cacheElement, readFromFiber(reactApi.getFiber(fiberElement)));
  }
  return sentAtMsCache.get(cacheElement);
}

function invalidateSentAtMs(records) {
  for (const record of records) {
    for (let element = record.target; element; element = element.parentElement) {
      sentAtMsCache.delete(element);
    }
  }
}

function isCodexTimestamp(element, readSentAtMs) {
  return readSentAtMs(element, element, readTimestampSentAtMs) != null;
}

function collectTimestampPaths(root, readSentAtMs) {
  const paths = new Map();
  for (const source of root.querySelectorAll(ACTION_TIMESTAMP_SELECTOR)) {
    if (!isCodexTimestamp(source, readSentAtMs)) {
      continue;
    }

    const kind = source.closest(USER_MESSAGE_SELECTOR) ? "user" : "assistant";
    const controls = source.closest(ACTION_CONTROLS_SELECTOR);
    for (let element = source; element; element = element.parentElement) {
      paths.set(element, kind);
      if (element === controls) {
        break;
      }
    }
  }
  return paths;
}

function hasCodexTimestamp(container, readSentAtMs) {
  for (const timestamp of container.querySelectorAll(TIMESTAMP_SELECTOR)) {
    if (!timestamp.closest(`[${ADDED_TIMESTAMP_ATTR}]`) && isCodexTimestamp(timestamp, readSentAtMs)) {
      return true;
    }
  }
  return false;
}

// Messages of enabled kinds that carry sentAtMs but render no Codex timestamp.
function collectMissingTimestamps(root, readSentAtMs, currentPreferences) {
  const messages = [];
  if (currentPreferences.user) {
    for (const container of root.querySelectorAll(USER_MESSAGE_SELECTOR)) {
      messages.push({ container, kind: "user", sentAtMs: readSentAtMs(container, container, readUserMessageSentAtMs) });
    }
  }
  if (currentPreferences.assistant) {
    for (const heading of root.querySelectorAll(ASSISTANT_HEADING_SELECTOR)) {
      const container = heading.parentElement;
      messages.push({ container, kind: "assistant", sentAtMs: readSentAtMs(container, heading, readAssistantMessageSentAtMs) });
    }
  }

  const missing = new Map();
  for (const { container, kind, sentAtMs } of messages) {
    if (sentAtMs != null && !hasCodexTimestamp(container, readSentAtMs)) {
      missing.set(container, { kind, sentAtMs });
    }
  }
  return missing;
}

// Same-day, weekday and date variants match Codex's timestamp component.
function formatTimestamp(sentAtMs, now, locale) {
  const date = new Date(sentAtMs);
  const time = { hour: "numeric", minute: "2-digit" };
  const days = (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
    - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000;
  let options = { ...time, month: "short", day: "numeric" };
  if (days === 0) {
    options = time;
  } else if (days < 0 && days > -7) {
    options = { ...time, weekday: "long" };
  }
  return {
    text: new Intl.DateTimeFormat(locale, options).format(date),
    title: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "long" }).format(date),
  };
}

function createAddedTimestamp(kind) {
  const element = document.createElement("div");
  element.setAttribute(ADDED_TIMESTAMP_ATTR, kind);
  element.className = ADDED_TIMESTAMP_CLASSES[kind];
  const time = document.createElement("span");
  time.className = ADDED_TIME_CLASSES[kind];
  element.appendChild(time);
  return element;
}

function applyAddedTimestamps(nextMessages) {
  for (const [container, element] of addedTimestamps) {
    if (!nextMessages.has(container)) {
      element.remove();
    }
  }

  const now = new Date();
  // Codex sets the document language to its interface locale.
  const locale = document.documentElement.lang || undefined;
  const nextAdded = new Map();
  for (const [container, { kind, sentAtMs }] of nextMessages) {
    const element = addedTimestamps.get(container) ?? createAddedTimestamp(kind);
    if (element.parentElement !== container) {
      container.appendChild(element);
    }
    const time = element.firstElementChild;
    const { text, title } = formatTimestamp(sentAtMs, now, locale);
    if (time.textContent !== text) {
      time.textContent = text;
    }
    if (time.title !== title) {
      time.title = title;
    }
    nextAdded.set(container, element);
  }
  addedTimestamps = nextAdded;
}

function applyTimestampPaths(nextPaths) {
  for (const element of markedTimestampPaths.keys()) {
    if (!nextPaths.has(element)) {
      element.removeAttribute(TIMESTAMP_PATH_ATTR);
    }
  }
  for (const [element, kind] of nextPaths) {
    if (markedTimestampPaths.get(element) !== kind) {
      element.setAttribute(TIMESTAMP_PATH_ATTR, kind);
    }
  }
  markedTimestampPaths = nextPaths;
}

function refresh() {
  applyTimestampPaths(collectTimestampPaths(document, readCachedSentAtMs));
  applyAddedTimestamps(collectMissingTimestamps(document, readCachedSentAtMs, preferences));
}

function scheduleRefresh() {
  if (refreshTimer != null) {
    return;
  }

  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    refresh();
  }, 50);
}

// Every element from the timestamp up to its action row is revealed. When the
// row is a prompt action bar, its other controls keep following the bar's own
// --actions-opacity, so only the timestamp stays visible without hovering.
function buildKindRules(kind) {
  const path = `[${TIMESTAMP_PATH_ATTR}="${kind}"]`;
  return `
    ${path} {
      opacity: 1 !important;
    }
    ${ACTIONS_OPACITY_SELECTOR}${path} > :not([${TIMESTAMP_PATH_ATTR}]) {
      opacity: var(--actions-opacity);
    }
`;
}

function buildStyleText(currentPreferences) {
  const userRules = currentPreferences.user ? buildKindRules("user") : "";
  const assistantRules = currentPreferences.assistant ? buildKindRules("assistant") : "";
  return `${userRules}${assistantRules}`;
}

function installStyle() {
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = buildStyleText(preferences);
}

function applyPreferences(nextPreferences) {
  preferences = normalizePreferences(nextPreferences);
  installStyle();
  refresh();
}

function renderSettings(root, api) {
  root.innerHTML = "";

  const layout = document.createElement("div");
  layout.className = "flex flex-col gap-3";

  const heading = document.createElement("div");
  heading.className = "flex flex-col gap-0.5";
  const title = document.createElement("div");
  title.className = "text-sm font-medium text-token-text-primary";
  title.textContent = "Always show timestamps";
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
      description: "Show the send time below every prompt.",
    },
    {
      key: "assistant",
      label: "Agent responses",
      description: "Show the time below every assistant message, including progress updates.",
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

  const begin = () => {
    domReadyHandler = null;
    if (!document.body) {
      return;
    }

    installStyle();
    observer = new MutationObserver((records) => {
      invalidateSentAtMs(records);
      scheduleRefresh();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });
    refresh();
  };

  if (document.readyState === "loading") {
    domReadyHandler = begin;
    document.addEventListener("DOMContentLoaded", domReadyHandler, { once: true });
  } else {
    begin();
  }

  api.log.info("Message Timestamps started");
}

function stop() {
  settingsHandle?.unregister();
  settingsHandle = null;
  observer?.disconnect();
  observer = null;
  reactApi = null;
  if (refreshTimer != null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  if (domReadyHandler) {
    document.removeEventListener("DOMContentLoaded", domReadyHandler);
    domReadyHandler = null;
  }

  document.getElementById(STYLE_ID)?.remove();
  applyTimestampPaths(new Map());
  applyAddedTimestamps(new Map());
  sentAtMsCache = new WeakMap();
  preferences = { ...DEFAULT_PREFERENCES };
}

module.exports = {
  start,
  stop,
  __test: {
    readPreferences,
    normalizeSentAtMs,
    readTimestampSentAtMs,
    readUserMessageSentAtMs,
    readAssistantMessageSentAtMs,
    collectTimestampPaths,
    collectMissingTimestamps,
    formatTimestamp,
    buildStyleText,
  },
};
