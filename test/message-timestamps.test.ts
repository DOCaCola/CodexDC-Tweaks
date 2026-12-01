import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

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
    collectTimestampPaths(
      root: ParentNode,
      getFiber: (element: Element) => unknown,
    ): Map<Element, "user" | "assistant">;
    buildStyleText(preferences: { user: boolean; assistant: boolean }): string;
  };
};

const PATH_ATTR = "data-codexpp-message-timestamp-path";
const PROMPT_SENT_AT_MS = 1785600000000;
const RESPONSE_SENT_AT_MS = 1785600060000;

// Mirrors the prompt and final-response markup of Codex 26.1120: the prompt
// action bar hides itself through --actions-opacity, and the response action
// row wraps its timestamp in an opacity-0 span.
const CONVERSATION_HTML = `
  <div class="group/user-message flex w-full flex-col gap-1 items-end">
    <div data-user-message-bubble>Prompt</div>
    <div class="flex flex-row-reverse items-center gap-1">
      <div class="flex items-center gap-0.5 opacity-(--actions-opacity) [--actions-opacity:0] turn-action-controls isolate mx-1">
        <span id="prompt-time" class="text-xs text-tertiary me-1.5" title="Friday, 31 July 2026">10:00</span>
        <span id="prompt-stats" class="text-xs text-tertiary" title="Stats">3 files</span>
        <button id="prompt-copy">Copy</button>
      </div>
    </div>
  </div>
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
  <div class="mb-3 select-none">
    <span id="header-time" class="text-xs text-tertiary" title="Friday, 31 July 2026">10:02</span>
  </div>
`;

function timestampFibers(document: Document) {
  const fibers = new Map<Element, unknown>();
  const timestamp = (id: string, sentAtMs: number) => {
    fibers.set(document.getElementById(id)!, {
      memoizedProps: { className: "text-xs text-tertiary" },
      return: { memoizedProps: { sentAtMs } },
    });
  };
  timestamp("prompt-time", PROMPT_SENT_AT_MS);
  timestamp("response-time", RESPONSE_SENT_AT_MS);
  timestamp("header-time", PROMPT_SENT_AT_MS);
  // Other action-row text sits below components that also receive sentAtMs.
  fibers.set(document.getElementById("prompt-stats")!, {
    memoizedProps: {},
    return: { memoizedProps: { stats: {} }, return: { memoizedProps: { sentAtMs: PROMPT_SENT_AT_MS } } },
  });
  return (element: Element) => fibers.get(element) ?? null;
}

function conversation() {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${CONVERSATION_HTML}</body></html>`);
  const document = dom.window.document;
  return { dom, document, getFiber: timestampFibers(document) };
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

test("message timestamps read sentAtMs from the timestamp component only", () => {
  assert.equal(timestamps.__test.normalizeSentAtMs("1785600000000"), 1785600000000);
  assert.equal(timestamps.__test.normalizeSentAtMs(0), null);
  assert.equal(
    timestamps.__test.readTimestampSentAtMs({ return: { memoizedProps: { sentAtMs: PROMPT_SENT_AT_MS } } }),
    PROMPT_SENT_AT_MS,
  );
  assert.equal(
    timestamps.__test.readTimestampSentAtMs({
      return: { memoizedProps: {}, return: { memoizedProps: { sentAtMs: PROMPT_SENT_AT_MS } } },
    }),
    null,
  );
});

test("message timestamps mark prompt and response paths up to their action row", () => {
  const { dom, document, getFiber } = conversation();
  const byId = (id: string) => document.getElementById(id)!;
  const paths = timestamps.__test.collectTimestampPaths(document, getFiber);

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

test("message timestamp styles reveal only enabled kinds and keep prompt actions on hover", () => {
  const { dom, document, getFiber } = conversation();
  const paths = timestamps.__test.collectTimestampPaths(document, getFiber);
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
  const { dom, document, getFiber } = conversation();
  const globals = globalThis as Record<string, unknown>;
  globals.document = document;
  globals.MutationObserver = dom.window.MutationObserver;
  const stored = new Map<string, unknown>();
  let section: { render(root: Element): () => void } | undefined;
  let unregistered = false;
  const settle = () => new Promise(resolve => setTimeout(resolve, 80));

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

  document.getElementById("response-wrapper")!.remove();
  await settle();
  assert.equal(document.querySelectorAll(`[${PATH_ATTR}="assistant"]`).length, 0);

  const settingsRoot = document.createElement("section");
  section!.render(settingsRoot);
  const userToggle = settingsRoot.querySelector<HTMLInputElement>("input[aria-label='Sent messages']")!;
  userToggle.checked = false;
  userToggle.dispatchEvent(new dom.window.Event("change"));
  assert.equal(stored.get("alwaysShowUserMessages"), false);
  assert.doesNotMatch(document.getElementById("codexpp-message-timestamps-style")!.textContent!, /"user"/);

  timestamps.stop();
  assert.equal(unregistered, true);
  assert.equal(document.querySelectorAll(`[${PATH_ATTR}]`).length, 0);
  assert.equal(document.getElementById("codexpp-message-timestamps-style"), null);
  delete globals.document;
  delete globals.MutationObserver;
  dom.window.close();
});
