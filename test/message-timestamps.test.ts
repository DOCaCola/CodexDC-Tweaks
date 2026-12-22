import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const timestamps = require("../tweaks/message-timestamps/index.js");
const TOOLTIP = "#codexpp-message-timestamp-tooltip";
const STYLE_ID = "codexpp-message-timestamps-style";
const PROGRESS_SENT_AT_MS = 1785600030000;
const COMPACT_PROMPT_SENT_AT_MS = 1785600090000;

// The markup follows Codex 26.1120's action rows and timestamp headers.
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
  <div id="header-response" class="group flex min-w-0 flex-col">
    <h4 class="sr-only" data-conversation-role="assistant">Codex said:</h4>
    <div id="response-header-wrapper" class="mb-3 select-none">
      <span id="response-header-time" class="text-xs text-tertiary" title="Friday, 31 July 2026">10:03</span>
    </div>
    <div data-markdown-text-style="assistant-message">Response with header</div>
  </div>
  <div class="flex flex-col items-end gap-2">
    <h4 class="sr-only" data-conversation-role="user">You said:</h4>
    <span id="header-time" class="text-xs text-tertiary select-none" title="Friday, 31 July 2026">10:02</span>
    <div id="header-prompt" class="group/user-message flex w-full flex-col gap-1 items-end">
      <div data-user-message-bubble>Prompt with header</div>
    </div>
  </div>
`;

function conversation(t: TestContext, stored = new Map<string, boolean>()) {
  const dom = new JSDOM(`<!doctype html><html lang="en-US"><body>${CONVERSATION_HTML}</body></html>`);
  const { window } = dom;
  const { document } = window;
  const byId = (id: string) => document.getElementById(id)!;
  const calls: Element[] = [];
  let renderSettings!: (root: Element) => void;
  const fibers = new Map<Element, unknown>([
    [byId("compact-prompt"), {
      type: "div",
      return: { type: {}, memoizedProps: { sentAtMs: COMPACT_PROMPT_SENT_AT_MS } },
    }],
    [byId("progress-heading"), {
      type: "h4",
      return: {
        type: {},
        return: {
          type: "div",
          return: { type: {}, memoizedProps: { item: { type: "assistant-message", sentAtMs: PROGRESS_SENT_AT_MS } } },
        },
      },
    }],
    [byId("tool-outputs-heading"), {
      type: "h4",
      return: { type: {}, return: { type: {}, memoizedProps: { item: { type: "tool-call", sentAtMs: PROGRESS_SENT_AT_MS } } } },
    }],
  ]);
  Object.assign(globalThis, { document, window, Element: window.Element, Node: window.Node });
  // JSDOM does not implement popovers. Real top-layer rendering is exercised in Electron.
  Object.defineProperty(window.HTMLElement.prototype, "showPopover", { value() {} });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const unregister = t.mock.fn();
  timestamps.start({
    react: { getFiber(element: Element) { calls.push(element); return fibers.get(element) ?? null; } },
    storage: {
      get: (key: string, fallback: boolean) => stored.get(key) ?? fallback,
      set: (key: string, value: boolean) => stored.set(key, value),
    },
    settings: { register(section: { render(root: Element): void }) { renderSettings = section.render; return { unregister }; } },
    log: { info() {} },
  });
  t.after(() => {
    timestamps.stop();
    for (const key of ["document", "window", "Element", "Node"]) {
      delete (globalThis as Record<string, unknown>)[key];
    }
    window.close();
  });
  const pointer = (event: string, target: Element, options: PointerEventInit = {}) => {
    target.dispatchEvent(new window.PointerEvent(event, { bubbles: true, pointerType: "mouse", ...options }));
  };
  return {
    document, window, byId, calls, fibers, renderSettings, unregister, pointer,
    hover: (target: Element) => pointer("pointerover", target),
    display: (id: string) => window.getComputedStyle(byId(id)).display,
    tooltip: () => document.querySelector(TOOLTIP),
    waitForHover: () => t.mock.timers.tick(400),
  };
}

const formatted = (sentAtMs: number) => new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeStyle: "long" }).format(sentAtMs);

test("hides native inline timestamps and presents their titles after hovering the message", (t) => {
  const { byId, calls, display, hover, tooltip, waitForHover } = conversation(t);
  for (const id of ["prompt-time", "response-wrapper", "header-time", "response-header-wrapper"]) {
    assert.equal(display(id), "none", id);
  }
  for (const id of ["prompt-stats", "prompt-copy", "response-goal"]) {
    assert.notEqual(display(id), "none", id);
  }
  assert.equal(tooltip(), null);
  for (const [row, time] of [
    ["prompt", "prompt-time"],
    ["response", "response-time"],
    ["header-prompt", "header-time"],
    ["header-response", "response-header-time"],
  ]) {
    hover(byId(row));
    assert.equal(tooltip(), null);
    waitForHover();
    assert.equal(tooltip()?.textContent, byId(time).getAttribute("title"));
  }
  assert.deepEqual(calls, []);
});

test("reads only the hovered compact prompt or progress update during streaming", async (t) => {
  const { byId, calls, hover, tooltip, waitForHover } = conversation(t);
  const progress = byId("progress").querySelector("[data-markdown-text-style]")!;
  for (let i = 0; i < 10; i++) {
    progress.textContent = `Streaming ${i}`;
    await Promise.resolve();
    waitForHover();
  }
  assert.deepEqual(calls, []);
  assert.equal(tooltip(), null);

  hover(progress);
  assert.deepEqual(calls, []);
  waitForHover();
  assert.equal(tooltip()?.textContent, formatted(PROGRESS_SENT_AT_MS));
  assert.deepEqual(calls.splice(0), [byId("progress-heading")]);
  const firstTooltip = tooltip();

  hover(byId("compact-prompt"));
  waitForHover();
  assert.equal(tooltip(), firstTooltip);
  assert.equal(tooltip()?.textContent, formatted(COMPACT_PROMPT_SENT_AT_MS));
  assert.deepEqual(calls.splice(0), [byId("compact-prompt")]);

  hover(byId("tool-outputs"));
  waitForHover();
  assert.equal(tooltip(), null);
});

test("reloaded progress uses its own recorded start and never borrows a neighboring time", (t) => {
  const { byId, hover, pointer, waitForHover, tooltip, fibers } = conversation(t);
  const progress = byId("progress");
  const item = { type: "assistant-message", phase: "commentary", searchItemId: "progress",
    sentAtMs: null as number | null, sourceStartedAtMs: PROGRESS_SENT_AT_MS };
  fibers.set(byId("progress-heading"), {
    type: "h4", return: { type: {}, return: { type: {}, memoizedProps: { item },
      return: { type: {}, memoizedProps: { item: { ...item, searchItemId: "final", sentAtMs: PROGRESS_SENT_AT_MS + 60000 } } } } },
  });
  function read() {
    hover(progress);
    waitForHover();
    const text = tooltip()?.textContent;
    pointer("pointerout", progress);
    return text;
  }
  assert.equal(read(), formatted(PROGRESS_SENT_AT_MS));
  item.sentAtMs = PROGRESS_SENT_AT_MS + 1000;
  assert.equal(read(), formatted(item.sentAtMs));
  item.sentAtMs = null;
  item.sourceStartedAtMs = 0;
  assert.equal(read(), undefined);
  item.sourceStartedAtMs = PROGRESS_SENT_AT_MS;
  item.type = "tool-call";
  assert.equal(read(), undefined);
});

test("dismisses or cancels the tooltip on pointer exit, controls, scroll, and Escape", (t) => {
  const { document, window, byId, calls, hover, pointer, tooltip, waitForHover } = conversation(t);
  const progress = byId("progress");
  hover(progress);
  pointer("pointerout", progress, { relatedTarget: document.body });
  waitForHover();
  assert.deepEqual(calls, []);
  assert.equal(tooltip(), null);

  pointer("pointerover", progress, { pointerType: "touch" });
  waitForHover();
  assert.equal(tooltip(), null);

  hover(progress);
  waitForHover();
  assert.ok(tooltip());
  progress.dispatchEvent(new window.Event("scroll"));
  assert.equal(tooltip(), null);

  hover(byId("prompt"));
  waitForHover();
  assert.ok(tooltip());
  hover(byId("prompt-copy"));
  waitForHover();
  assert.equal(tooltip(), null);

  hover(byId("response"));
  waitForHover();
  assert.ok(tooltip());
  document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
  assert.equal(tooltip(), null);
});

test("respects stored preferences and restores native labels when disabled or stopped", (t) => {
  const stored = new Map([["alwaysShowUserMessages", false]]);
  const { document, window, byId, calls, display, hover, renderSettings, unregister, tooltip, waitForHover } = conversation(t, stored);
  assert.notEqual(display("prompt-time"), "none");
  assert.equal(display("response-wrapper"), "none");
  hover(byId("compact-prompt"));
  waitForHover();
  assert.deepEqual(calls, []);
  assert.equal(tooltip(), null);

  const settings = document.createElement("section");
  renderSettings(settings);
  const userToggle = settings.querySelector<HTMLInputElement>("input[aria-label='Sent messages']")!;
  userToggle.checked = true;
  userToggle.dispatchEvent(new window.Event("change"));
  assert.equal(stored.get("alwaysShowUserMessages"), true);
  assert.equal(display("prompt-time"), "none");
  hover(byId("compact-prompt"));
  timestamps.stop();
  waitForHover();
  assert.deepEqual(calls, []);
  assert.equal(tooltip(), null);
  assert.equal(unregister.mock.callCount(), 1);
  assert.equal(document.getElementById(STYLE_ID), null);
  assert.notEqual(display("response-wrapper"), "none");
});
