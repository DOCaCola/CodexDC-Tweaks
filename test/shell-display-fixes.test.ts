import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const testDir = dirname(fileURLToPath(import.meta.url));
const tweak = require(join(
  testDir,
  "..",
  "tweaks",
  "shell-display-fixes",
  "index.js",
)) as {
  __test: {
    stripMsysPrefix(command: unknown): unknown;
    normalizeTextNode(node: unknown): boolean;
    selectTopLevelRoots(nodes: unknown[]): unknown[];
    collectMutationRoots(mutations: unknown[]): unknown[];
    shouldYieldBatch(steps: number, elapsedMs: number): boolean;
  };
};

test("shell display strips supported MSYS bootstrap assignments", () => {
  assert.equal(
    tweak.__test.stripMsysPrefix(
      "export MSYSTEM=UCRT64 CHERE_INVOKING=1; pwd",
    ),
    "pwd",
  );
  assert.equal(
    tweak.__test.stripMsysPrefix(
      "  \n export CHERE_INVOKING=1 MSYSTEM=UCRT64;   git status",
    ),
    "git status",
  );
  assert.equal(
    tweak.__test.stripMsysPrefix("export MSYSTEM=UCRT64; uname -a"),
    "uname -a",
  );
  assert.equal(
    tweak.__test.stripMsysPrefix("export MSYSTEM=UCRT64 CHERE_INVOKING=1\ncd Vicky\nset -eu"),
    "cd Vicky\nset -eu",
  );
});

test("shell display keeps other exported variables in full command text", () => {
  assert.equal(
    tweak.__test.stripMsysPrefix(
      "export MSYSTEM=UCRT64 CHERE_INVOKING=1 PYTHONUTF8=1 OPENBLAS_NUM_THREADS=2\ncd Vicky\nset -eu",
    ),
    "export PYTHONUTF8=1 OPENBLAS_NUM_THREADS=2\ncd Vicky\nset -eu",
  );
  assert.equal(
    tweak.__test.stripMsysPrefix("export FOO='a b' MSYSTEM=UCRT64 BAR=\"c d\"; ls"),
    "export FOO='a b' BAR=\"c d\"; ls",
  );
});

test("shell display yields large or time-consuming batches", () => {
  assert.equal(tweak.__test.shouldYieldBatch(599, 10), false);
  assert.equal(tweak.__test.shouldYieldBatch(600, 0), true);
  assert.equal(tweak.__test.shouldYieldBatch(64, 4), true);
  assert.equal(tweak.__test.shouldYieldBatch(63, 10), false);
});

test("shell display preserves unrelated exports and ordinary text", () => {
  assert.equal(
    tweak.__test.stripMsysPrefix("export PATH=/tmp; pwd"),
    "export PATH=/tmp; pwd",
  );
  assert.equal(
    tweak.__test.stripMsysPrefix("echo export MSYSTEM=UCRT64; pwd"),
    "echo export MSYSTEM=UCRT64; pwd",
  );
  assert.equal(
    tweak.__test.stripMsysPrefix("export MSYSTEM=UCRT64"),
    "export MSYSTEM=UCRT64",
  );
  assert.equal(tweak.__test.stripMsysPrefix("plain output"), "plain output");
  assert.equal(tweak.__test.stripMsysPrefix(null), null);
});

test("shell display caches normalized text values and handles React rewrites", () => {
  let value = "export MSYSTEM=UCRT64 CHERE_INVOKING=1; pwd";
  let writes = 0;
  const node = {
    get nodeValue() {
      return value;
    },
    set nodeValue(next: string) {
      writes += 1;
      value = next;
    },
  };

  assert.equal(tweak.__test.normalizeTextNode(node), true);
  assert.equal(value, "pwd");
  assert.equal(writes, 1);

  assert.equal(tweak.__test.normalizeTextNode(node), false);
  assert.equal(writes, 1);

  value = "export MSYSTEM=UCRT64 CHERE_INVOKING=1; pwd";
  assert.equal(tweak.__test.normalizeTextNode(node), true);
  assert.equal(value, "pwd");
  assert.equal(writes, 2);
});

test("shell display cleans combined activity labels and keeps the command and timing intact", () => {
  const dom = new JSDOM(`<div class="group/activity-header">
    <span class="min-w-0 truncate"><span class="font-sans"></span></span>
  </div><p></p>`);
  const doc = dom.window.document;
  const command = "cd dorsal-blend && cat > zones.py <<'PY' from pathlib i…";
  const prefix = "export MSYSTEM=UCRT64 CHERE_INVOKING=1; ";
  const text = doc.createTextNode(`Ran ${prefix}${command}`);
  doc.querySelector(".font-sans")!.append(text);
  assert.equal(tweak.__test.normalizeTextNode(text), true);
  assert.equal(text.data, `Ran ${command}`);
  for (const [label, suffix] of [["Running ", " for 2s"], ["Ausgeführt: ", " in 3s"], ["Command failed (", ")"]]) {
    text.data = label + prefix + "pwd" + suffix;
    assert.equal(tweak.__test.normalizeTextNode(text), true);
    assert.equal(text.data, label + "pwd" + suffix);
  }
  for (const value of ["Ran echo " + prefix + "pwd", "Ran export PATH=/tmp; pwd"]) {
    text.data = value;
    assert.equal(tweak.__test.normalizeTextNode(text), false);
    assert.equal(text.data, value);
  }
  // Agents also end the statement with a line break and export more variables.
  // The one-line summary drops the whole environment setup.
  text.data = "Ran export MSYSTEM=UCRT64 CHERE_INVOKING=1 PYTHONUTF8=1 OPENBLAS_NUM_THREADS=2\ncd Vicky\nset -eu in 4s";
  assert.equal(tweak.__test.normalizeTextNode(text), true);
  assert.equal(text.data, "Ran cd Vicky\nset -eu in 4s");
  const prose = doc.createTextNode("Ran " + prefix + command);
  doc.querySelector("p")!.append(prose);
  assert.equal(tweak.__test.normalizeTextNode(prose), false);
  dom.window.close();
});

test("shell display collapses nested mutation roots", () => {
  const parent = { nodeType: 1, parentNode: null };
  const child = { nodeType: 1, parentNode: parent };
  const text = { nodeType: 3, parentNode: child };
  const sibling = { nodeType: 1, parentNode: null };

  assert.deepEqual(
    tweak.__test.selectTopLevelRoots([text, child, parent, sibling, parent]),
    [parent, sibling],
  );
  assert.deepEqual(
    tweak.__test.collectMutationRoots([
      { addedNodes: [child, text] },
      { addedNodes: [parent, sibling] },
    ]),
    [parent, sibling],
  );
});

test("shell display observes React text updates and leaves editable content untouched", () => {
  const text = { nodeType: 3, parentNode: null };
  assert.deepEqual(tweak.__test.collectMutationRoots([{ type: "characterData", target: text }]), [text]);
  const editorText = {
    nodeValue: "export MSYSTEM=UCRT64; echo draft",
    parentElement: { closest: () => ({ isContentEditable: true }) },
  };
  assert.equal(tweak.__test.normalizeTextNode(editorText), false);
  assert.equal(editorText.nodeValue, "export MSYSTEM=UCRT64; echo draft");
});
