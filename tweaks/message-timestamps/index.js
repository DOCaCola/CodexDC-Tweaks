"use strict";

const STYLE_ID = "codexpp-message-timestamps-style";
// Codex renders prompt and response timestamps with the same component inside
// a turn action row. Prompts hide the whole action bar through
// --actions-opacity; responses wrap the timestamp in an opacity-0 span.
const ACTION_CONTROLS_SELECTOR = ".turn-action-controls";
const TIMESTAMP_CANDIDATE_SELECTOR = `${ACTION_CONTROLS_SELECTOR} span.text-xs.text-tertiary[title]`;
const USER_MESSAGE_SELECTOR = '[class~="group/user-message"]';
const ACTIONS_OPACITY_SELECTOR = '[class~="opacity-(--actions-opacity)"]';
const TIMESTAMP_PATH_ATTR = "data-codexpp-message-timestamp-path";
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

// The timestamp span is the host element rendered directly by Codex's
// timestamp component, so its owner fiber carries the sentAtMs prop.
function readTimestampSentAtMs(fiber) {
  return normalizeSentAtMs(fiber?.return?.memoizedProps?.sentAtMs);
}

function collectTimestampPaths(root, getFiber) {
  const paths = new Map();
  for (const source of root.querySelectorAll(TIMESTAMP_CANDIDATE_SELECTOR)) {
    if (readTimestampSentAtMs(getFiber(source)) == null) {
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
  applyTimestampPaths(collectTimestampPaths(document, (element) => reactApi.getFiber(element)));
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
  description.textContent = "Disabled message types keep Codex's default hover-only timestamp.";
  heading.append(title, description);
  layout.appendChild(heading);

  const listeners = [];
  const options = [
    {
      key: "user",
      label: "Sent messages",
      description: "Show the send time below your prompts.",
    },
    {
      key: "assistant",
      label: "Agent responses",
      description: "Show the start time below final assistant output.",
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
    observer = new MutationObserver(scheduleRefresh);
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
  preferences = { ...DEFAULT_PREFERENCES };
}

module.exports = {
  start,
  stop,
  __test: {
    readPreferences,
    normalizeSentAtMs,
    readTimestampSentAtMs,
    collectTimestampPaths,
    buildStyleText,
  },
};
