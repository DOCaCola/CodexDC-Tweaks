import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

type Kind = "user" | "assistant";
type ReadSentAtMs = (
  cacheElement: Element,
  fiberElement: Element,
  readFromFiber: (fiber: unknown) => number | null,
) => number | null;

const require = createRequire(import.meta.url);
const timestamps = require(
  "../tweaks/message-timestamps/index.js",
) as {
  start(api: unknown): void;
  stop(): void;
  __test: {
    readPreferences(storage: {
      get(key: string, fallback: boolean): unknown;
    }): {
      user: boolean;
      assistant: boolean;
    };
    normalizeSentAtMs(value: unknown): number | null;
    readTimestampSentAtMs(fiber: unknown): number | null;
    readUserMessageSentAtMs(fiber: unknown): number | null;
    readAssistantMessageSentAtMs(fiber: unknown): number | null;
    collectTimestampPaths(root: ParentNode, readSentAtMs: ReadSentAtMs): Map<Element, Kind>;
    collectMissingTimestamps(
      root: ParentNode,
      readSentAtMs: ReadSentAtMs,
      preferences: { user: boolean; assistant: boolean },
    ): Map<Element, { kind: Kind; sentAtMs: number }>;
    formatTimestamp(sentAtMs: number, now: Date, locale: string | undefined): { text: string; title: string };
    buildStyleText(preferences: { user: boolean; assistant: boolean }): string;
  };
};

const PATH_ATTR = "data-codexpp-message-timestamp-path";
const ADDED_ATTR = "data-codexpp-message-timestamp";
const PROMPT_SENT_AT_MS = 1785600000000;
const RESPONSE_SENT_AT_MS = 1785600060000;
const PROGRESS_SENT_AT_MS = 1785600030000;
const COMPACT_PROMPT_SENT_AT_MS = 1785600090000;

// Mirrors the conversation markup of Codex 26.1120. The prompt action bar
// hides itself through --actions-opacity and the final response action row
// wraps its timestamp in an opacity-0 span. Progress updates and compact
// prompts render no timestamp. Prompts whose time is shown in a header pass
// sentAtMs as null to the prompt component. Tool output groups reuse the
// assistant role heading without an assistant message item.
const CONVERSATION_HTML = `
  <div id="prompt" class="group/user-message flex w-full flex-col gap-1 items-end">
    <div data-user-message-bubble>Prompt</div>
    <div class="flex flex-row-reverse items-center gap-1">
      <div class="flex items-center gap-0.5 opacity-(--actions-opacity) [--actions-opacity:0] turn-action-controls isolate mx-1">
        <span id="prompt-time" class="text-xs text-tertiary me-1.5" title="Friday, 31 July 2026">10:00</span>
        <span id="prompt-stats" class="text-xs text-tertiary" title="Stats">3 files</span>
        <button id="prompt-copy">Copy</button>
      </div>
    </div>
  </div>
  <div id="progress" class="group flex min-w-0 flex-col">
    <h4 id="progress-heading" class="sr-only" data-conversation-role="assistant">Codex said:</h4>
    <div data-markdown-text-style="assistant-message">Progress update</div>
  </div>
  <div id="tool-outputs" class="group flex flex-col gap-3">
    <h4 id="tool-outputs-heading" class="sr-only" data-conversation-role="assistant">Codex said:</h4>
  </div>
  <div id="response" class="group flex min-w-0 flex-col">
    <h4 id="response-heading" class="sr-only" data-conversation-role="assistant">Codex said:</h4>
    <div data-markdown-text-style="assistant-message">Response</div>
    <div class="mt-1.5 flex turn-action-controls min-h-5">
      <div class="flex items-center gap-0.5 opacity-(--actions-opacity) [--actions-opacity:0] min-h-5">
        <button id="response-copy">Copy</button>
        <span id="response-goal" class="text-xs text-tertiary">Goal achieved</span>
      </div>
      <span id="response-wrapper" class="ms-1.5 flex min-h-5 shrink-0 items-center opacity-0 group-hover:opacity-100">
        <span id="response-time" class="text-xs text-tertiary" title="Friday, 31 July 2026">10:01</span>
      </span>
    </div>
  </div>
  <div id="compact-prompt" class="group/user-message flex w-full flex-col gap-1 items-end">
    <div data-user-message-bubble>Compact prompt</div>
  </div>
  <div class="flex flex-col items-end gap-2">
    <span id="header-time" class="text-xs text-tertiary select-none" title="Friday, 31 July 2026">10:02</span>
    <div id="header-prompt" class="group/user-message flex w-full flex-col gap-1 items-end">
      <div data-user-message-bubble>Prompt with header</div>
    </div>
  </div>
`;

function conversationFibers(document: Document) {
  const fibers = new Map<Element, unknown>();
  const byId = (id: string) => document.getElementById(id)!;
  const timestamp = (element: Element, sentAtMs: number) => {
    fibers.set(element, {
      type: "span",
      memoizedProps: { className: "text-xs text-tertiary" },
      return: { type: { name: "J" }, memoizedProps: { sentAtMs } },
    });
  };
  const prompt = (id: string, sentAtMs: number | null) => {
    fibers.set(byId(id), {
      type: "div",
      return: { type: { name: "UserMessage" }, memoizedProps: { message: "Prompt", sentAtMs } },
    });
  };
  const assistant = (id: string, owner: unknown) => {
    fibers.set(byId(id), {
      type: "h4",
      return: {
        type: { name: "m" },
        memoizedProps: { speaker: "assistant" },
        return: { type: "div", memoizedProps: {}, return: owner },
      },
    });
  };
  const assistantMessage = (sentAtMs: number) => ({
    type: { name: "AssistantMessage" },
    memoizedProps: { item: { type: "assistant-message", sentAtMs } },
  });

  timestamp(byId("prompt-time"), PROMPT_SENT_AT_MS);
  timestamp(byId("response-time"), RESPONSE_SENT_AT_MS);
  timestamp(byId("header-time"), PROMPT_SENT_AT_MS);
  // Other action-row text sits below components that also receive sentAtMs.
  fibers.set(byId("prompt-stats"), {
    type: "span",
    memoizedProps: {},
    return: { memoizedProps: { stats: {} }, return: { memoizedProps: { sentAtMs: PROMPT_SENT_AT_MS } } },
  });
  prompt("prompt", PROMPT_SENT_AT_MS);
  prompt("compact-prompt", COMPACT_PROMPT_SENT_AT_MS);
  prompt("header-prompt", null);
  assistant("progress-heading", assistantMessage(PROGRESS_SENT_AT_MS));
  assistant("response-heading", assistantMessage(RESPONSE_SENT_AT_MS));
  assistant("tool-outputs-heading", { type: { name: "Turn" }, memoizedProps: { items: [] } });

  return {
    getFiber: (element: Element) => fibers.get(element) ?? null,
    timestamp,
  };
}

function conversation() {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${CONVERSATION_HTML}</body></html>`);
  const document = dom.window.document;
  const { getFiber, timestamp } = conversationFibers(document);
  const readSentAtMs: ReadSentAtMs = (_cacheElement, fiberElement, readFromFiber) => readFromFiber(getFiber(fiberElement));
  return { dom, document, getFiber, timestamp, readSentAtMs };
}

test("message timestamp preferences default on and remain independent", () => {
  const stored = new Map<string, unknown>([
    ["alwaysShowUserMessages", false],
  ]);
  const preferences = timestamps.__test.readPreferences({
    get(key, fallback) {
      return stored.has(key) ? stored.get(key) : fallback;
    },
  });

  assert.deepEqual(preferences, {
    user: false,
    assistant: true,
  });
});

test("message timestamps read sentAtMs from the components that own it", () => {
  const { __test } = timestamps;
  assert.equal(__test.normalizeSentAtMs("1785600000000"), 1785600000000);
  assert.equal(__test.normalizeSentAtMs(0), null);
  assert.equal(
    __test.readTimestampSentAtMs({ return: { memoizedProps: { sentAtMs: PROMPT_SENT_AT_MS } } }),
    PROMPT_SENT_AT_MS,
  );
  assert.equal(
    __test.readTimestampSentAtMs({
      return: { memoizedProps: {}, return: { memoizedProps: { sentAtMs: PROMPT_SENT_AT_MS } } },
    }),
    null,
  );
  assert.equal(
    __test.readUserMessageSentAtMs({
      type: "div",
      return: { type: "div", return: { type: { name: "UserMessage" }, memoizedProps: { sentAtMs: PROMPT_SENT_AT_MS } } },
    }),
    PROMPT_SENT_AT_MS,
  );
  assert.equal(
    __test.readAssistantMessageSentAtMs({
      type: "h4",
      return: {
        type: { name: "m" },
        return: { type: { name: "Provider" }, memoizedProps: { item: { type: "user-message", sentAtMs: PROMPT_SENT_AT_MS } } },
      },
    }),
    null,
  );
});

test("message timestamps mark prompt and response paths up to their action row", () => {
  const { dom, document, readSentAtMs } = conversation();
  const byId = (id: string) => document.getElementById(id)!;
  const paths = timestamps.__test.collectTimestampPaths(document, readSentAtMs);

  const promptTime = byId("prompt-time");
  const promptBar = promptTime.parentElement!;
  const responseTime = byId("response-time");
  const responseWrapper = byId("response-wrapper");
  const responseRow = responseWrapper.parentElement!;

  assert.deepEqual([...paths], [
    [promptTime, "user"],
    [promptBar, "user"],
    [responseTime, "assistant"],
    [responseWrapper, "assistant"],
    [responseRow, "assistant"],
  ]);
  dom.window.close();
});

test("message timestamps find messages that carry sentAtMs but render no timestamp", () => {
  const { dom, document, readSentAtMs } = conversation();
  const byId = (id: string) => document.getElementById(id)!;
  const collect = (user: boolean, assistant: boolean) => [
    ...timestamps.__test.collectMissingTimestamps(document, readSentAtMs, { user, assistant }),
  ];

  assert.deepEqual(collect(true, true), [
    [byId("compact-prompt"), { kind: "user", sentAtMs: COMPACT_PROMPT_SENT_AT_MS }],
    [byId("progress"), { kind: "assistant", sentAtMs: PROGRESS_SENT_AT_MS }],
  ]);
  assert.deepEqual(collect(false, true).map(([element]) => element.id), ["progress"]);
  assert.deepEqual(collect(true, false).map(([element]) => element.id), ["compact-prompt"]);
  dom.window.close();
});

test("message timestamps format like Codex's timestamp component", () => {
  const { formatTimestamp } = timestamps.__test;
  const now = new Date(2026, 6, 31, 15, 0);
  const at = (day: number) => new Date(2026, 6, day, 10, 0).getTime();

  assert.match(formatTimestamp(at(31), now, "en-US").text, /^10:00\sAM$/u);
  assert.match(formatTimestamp(at(28), now, "en-US").text, /^Tuesday,? 10:00\sAM$/u);
  assert.match(formatTimestamp(at(20), now, "en-US").text, /^Jul 20,? 10:00\sAM$/u);
  assert.match(formatTimestamp(at(31), now, "en-US").title, /^Friday, July 31, 2026 at 10:00:00\sAM /u);
});

test("message timestamp styles reveal only enabled kinds and keep prompt actions on hover", () => {
  const { dom, document, readSentAtMs } = conversation();
  const paths = timestamps.__test.collectTimestampPaths(document, readSentAtMs);
  for (const [element, kind] of paths) {
    element.setAttribute(PATH_ATTR, kind);
  }

  const style = document.createElement("style");
  style.textContent = timestamps.__test.buildStyleText({ user: true, assistant: true });
  document.head.append(style);
  const rules = [...(style.sheet as CSSStyleSheet).cssRules] as CSSStyleRule[];
  const matching = (selector: string) => [...document.querySelectorAll(selector)].map(element => element.id || element.tagName);

  const reveal = rules.filter(rule => rule.style.getPropertyValue("opacity") === "1");
  assert.deepEqual(reveal.map(rule => rule.style.getPropertyPriority("opacity")), ["important", "important"]);
  assert.deepEqual(matching(reveal[0].selectorText), ["DIV", "prompt-time"]);
  assert.deepEqual(matching(reveal[1].selectorText), ["DIV", "response-wrapper", "response-time"]);

  const restore = rules.filter(rule => rule.style.getPropertyValue("opacity") === "var(--actions-opacity)");
  assert.deepEqual(matching(restore[0].selectorText), ["prompt-stats", "prompt-copy"]);
  assert.deepEqual(matching(restore[1].selectorText), []);

  style.textContent = timestamps.__test.buildStyleText({ user: false, assistant: true });
  assert.doesNotMatch(style.textContent, /"user"/);
  assert.match(style.textContent, /"assistant"/);
  dom.window.close();
});

test("message timestamps follow live markup and clean up on stop", async () => {
  const { dom, document, getFiber, timestamp } = conversation();
  const globals = globalThis as Record<string, unknown>;
  globals.document = document;
  globals.MutationObserver = dom.window.MutationObserver;
  const stored = new Map<string, unknown>();
  let section: { render(root: Element): () => void } | undefined;
  let unregistered = false;
  const settle = () => new Promise(resolve => setTimeout(resolve, 80));
  const added = () => [...document.querySelectorAll(`[${ADDED_ATTR}]`)].map(element => [
    element.parentElement!.id,
    element.getAttribute(ADDED_ATTR),
  ]);

  timestamps.start({
    react: { getFiber },
    storage: {
      get: (key: string, fallback: unknown) => stored.has(key) ? stored.get(key) : fallback,
      set: (key: string, value: unknown) => stored.set(key, value),
    },
    settings: {
      register(value: { render(root: Element): () => void }) {
        section = value;
        return { unregister() { unregistered = true; } };
      },
    },
    log: { info() {} },
  });
  // JSDOM finishes parsing asynchronously, so this also covers DOMContentLoaded.
  await settle();

  assert.equal(document.getElementById("prompt-time")!.getAttribute(PATH_ATTR), "user");
  assert.equal(document.getElementById("response-wrapper")!.getAttribute(PATH_ATTR), "assistant");
  assert.deepEqual(added(), [["progress", "assistant"], ["compact-prompt", "user"]]);
  const progressTime = document.querySelector(`#progress > [${ADDED_ATTR}] > span`) as HTMLElement;
  assert.notEqual(progressTime.textContent, "");
  assert.notEqual(progressTime.title, "");
  assert.equal(document.getElementById("progress")!.lastElementChild, progressTime.parentElement);

  // Once Codex renders its own timestamp for a message, the added one goes away.
  const codexTime = document.createElement("span");
  codexTime.className = "text-xs text-tertiary";
  codexTime.title = "Friday, 31 July 2026";
  timestamp(codexTime, PROGRESS_SENT_AT_MS);
  document.getElementById("progress")!.append(codexTime);
  await settle();
  assert.deepEqual(added(), [["compact-prompt", "user"]]);

  document.getElementById("response-wrapper")!.remove();
  await settle();
  assert.equal(document.querySelectorAll(`[${PATH_ATTR}="assistant"]`).length, 0);
  assert.deepEqual(added(), [["response", "assistant"], ["compact-prompt", "user"]]);

  const settingsRoot = document.createElement("section");
  section!.render(settingsRoot);
  const userToggle = settingsRoot.querySelector<HTMLInputElement>("input[aria-label='Sent messages']")!;
  userToggle.checked = false;
  userToggle.dispatchEvent(new dom.window.Event("change"));
  assert.equal(stored.get("alwaysShowUserMessages"), false);
  assert.doesNotMatch(document.getElementById("codexpp-message-timestamps-style")!.textContent!, /"user"/);
  assert.deepEqual(added(), [["response", "assistant"]]);

  userToggle.checked = true;
  userToggle.dispatchEvent(new dom.window.Event("change"));
  assert.deepEqual(added(), [["response", "assistant"], ["compact-prompt", "user"]]);

  timestamps.stop();
  assert.equal(unregistered, true);
  assert.equal(document.querySelectorAll(`[${PATH_ATTR}]`).length, 0);
  assert.deepEqual(added(), []);
  assert.equal(document.getElementById("codexpp-message-timestamps-style"), null);
  delete globals.document;
  delete globals.MutationObserver;
  dom.window.close();
});
