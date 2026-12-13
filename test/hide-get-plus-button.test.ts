import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { configure } = require("../tweaks/hide-get-plus-button/index.js").__test;
const marker = "data-codexdc-hide-get-plus";

test("hides localized Stock Plus upsells while keeping unrelated controls and checkout available", async () => {
  const page = new JSDOM("", { url: "app://-/index.html", runScripts: "outside-only" });
  const { document } = page.window;
  const setEnabled = (enabled: boolean) => page.window.eval(`(${configure})(${JSON.stringify({ key: "test", owner: "test", enabled })})`);
  function button(label: string, id: string) {
    const control = document.createElement("button");
    const text = document.createElement("span");
    text.textContent = label;
    control.append(text);
    Object.assign(control, {
      __reactFiber$test: { child: { stateNode: text, child: { memoizedProps: { id } } } },
    });
    return control;
  }
  const billing = button("Plus erneut abonnieren", "subscriptions_checkout_rejoin_plus");
  const upsell = button("Plus erneut abonnieren", "codex.plusResurrection.rejoinPlus");
  const english = button("Get Plus", "home.header.getPlus");
  const unrelated = button("Get Plus", "unrelated.label");
  document.body.append(billing, upsell, english, unrelated);
  try {
    setEnabled(true);
    assert.equal(billing.hasAttribute(marker), false);
    assert.equal(upsell.hasAttribute(marker), true);
    assert.equal(english.hasAttribute(marker), true);
    assert.equal(unrelated.hasAttribute(marker), false);

    const lazyMenu = button("Upgrade für höhere Limits", "codex.profileDropdown.getPlus");
    document.body.append(lazyMenu);
    await Promise.resolve();
    assert.equal(lazyMenu.hasAttribute(marker), true);

    setEnabled(false);
    assert.equal(document.querySelector(`[${marker}]`), null);
  } finally {
    page.window.close();
  }
});
