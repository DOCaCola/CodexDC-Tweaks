import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { JSDOM } from "jsdom";

const require = createRequire(import.meta.url);
const { configureUsageResetNotice } = require("../tweaks/usage-lock-override/usage-reset-notice.js");
const title = "You’re out of usage until Dec 9, 3:09 AM";
const marker = "data-codexdc-hide-usage-reset-notice";

function page(markup: string) {
  const { window } = new JSDOM(markup, { runScripts: "outside-only", url: "app://-/index.html" });
  const configure = window.eval(`(${configureUsageResetNotice})`);
  return {
    window,
    document: window.document,
    setEnabled(enabled: boolean, owner = "first") {
      return configure({ key: "notice", owner, enabled });
    },
    hidden(id: string) {
      const element = window.document.getElementById(id)!;
      return element.hasAttribute(marker) && window.getComputedStyle(element).display === "none";
    },
  };
}

const mutations = () => new Promise(resolve => setImmediate(resolve));

function attachBanner(element: Element, name = "tpp_send", reason: string | null = "codex_rate_limit") {
  const props = { bannerInfo: { name, metadata: { included_usage_reset_at: "2026-12-23T14:02:00Z" } }, sendBlockReason: reason };
  const owner = { memoizedProps: props, return: null };
  Object.assign(element, { __reactFiber$test: { return: owner } });
  return owner;
}

test("hides the entire reset banner and restores it when disabled", () => {
  const p = page(`
    <aside role="status" aria-live="polite" id="banner"><h3>${title}</h3>
      <p>Request more usage from your workspace admin.</p><button>Request credits</button></aside>
    <div id="quote">${title}</div>
    <aside role="status" aria-live="polite" id="other">${title}</aside>
    <aside role="status" aria-live="polite" id="policy">${title}</aside>
    <aside role="status" aria-live="polite" id="unrelated">${title}</aside>
    <main id="composer"><textarea disabled></textarea></main>`);
  try {
    attachBanner(p.document.getElementById("banner")!);
    attachBanner(p.document.getElementById("other")!, "image_gen");
    attachBanner(p.document.getElementById("policy")!, "tpp_send", "misalignment_policy_violation");
    assert.equal(p.setEnabled(true), "active");
    assert.equal(p.hidden("banner"), true);
    for (const id of ["quote", "other", "policy", "unrelated", "composer"]) assert.equal(p.hidden(id), false);
    assert.equal(p.document.querySelector("textarea")?.disabled, true);
    assert.equal(p.document.querySelector("#banner button")?.textContent, "Request credits");
    p.setEnabled(true, "replacement");
    p.setEnabled(false);
    assert.equal(p.hidden("banner"), true);
    p.setEnabled(false, "replacement");
    assert.equal(p.hidden("banner"), false);
    assert.equal(p.document.querySelector("style"), null);
  } finally { p.setEnabled(false); p.window.close(); }
});

test("handles banners mounted later and renders other announcements after reuse", async () => {
  const p = page("<main></main>");
  try {
    p.setEnabled(true);
    p.document.querySelector("main")!.innerHTML = `<div role="status" aria-live="polite" id="banner"><span>Dein Nutzungskontingent ist bis 3:02 PM aufgebraucht</span></div>`;
    const owner = attachBanner(p.document.getElementById("banner")!, "tpp_send", "usage_limit");
    await mutations();
    assert.equal(p.hidden("banner"), true);
    const alternate = { memoizedProps: {}, return: null };
    Object.assign(owner, { alternate, stateNode: { current: alternate } });
    p.document.querySelector("#banner span")!.textContent = "Usage reset complete";
    await mutations();
    assert.equal(p.hidden("banner"), false);
    assert.equal(p.document.querySelector("#banner")!.textContent, "Usage reset complete");
  } finally { p.setEnabled(false); p.window.close(); }
});

test("hides inline banners including sibling actions without rewriting React's text", async () => {
  const p = page(`<div aria-live="polite" id="banner"><div id="inline" class="text-sm text-pretty text-secondary"></div><button>Use reset</button></div>`);
  try {
    const inline = p.document.getElementById("inline")!;
    const banner = p.document.getElementById("banner")!;
    attachBanner(banner, "tpp_send", null);
    const text = p.document.createTextNode(title);
    inline.append(text, p.document.createTextNode(" See Usage & Billing."));
    p.setEnabled(true);
    assert.equal(p.hidden("banner"), true);
    assert.equal(inline.textContent, `${title} See Usage & Billing.`);
    banner.removeAttribute("aria-live");
    await mutations();
    assert.equal(p.hidden("banner"), false);
    banner.setAttribute("aria-live", "polite");
    await mutations();
    assert.equal(p.hidden("banner"), true);
    p.setEnabled(false);
    assert.equal(p.hidden("banner"), false);
  } finally { p.setEnabled(false); p.window.close(); }
});
