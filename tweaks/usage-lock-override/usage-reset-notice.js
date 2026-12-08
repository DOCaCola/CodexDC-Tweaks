"use strict";

// Runs in the app page, independently of the usage selectors.
function configureUsageResetNotice({ key, owner, enabled }) {
  if (!/^app:\/\/-\/(?:index|detached-window)\.html(?:[?#]|$)/.test(location.href)) return "skipped";
  const existing = globalThis[key];
  if (!enabled) {
    if (existing?.owner === owner) {
      existing.stop();
      delete globalThis[key];
    }
    return "stopped";
  }
  if (existing?.owner === owner) return "active";
  existing?.stop();

  const liveRegion = '[role="status"][aria-live="polite"]';
  const inlineCopy = 'div.text-sm.text-pretty.text-secondary';
  const inlineBanner = `div[aria-live="polite"]:has(> ${inlineCopy})`;
  const surface = `${liveRegion}, ${inlineBanner}`;
  const marker = "data-codexdc-hide-usage-reset-notice";
  const datedTitle = /^you['’]re out of usage until (?:(?:[\p{L}\p{N}.,/\-]+ )+)?\d{1,2}:\d{2}(?: [ap]\.?m\.?)?\.?$/iu;
  const style = document.createElement("style");
  style.textContent = `[${marker}] { display: none !important; }`;
  document.head.append(style);

  let hidden = new Set();
  function matches(text) {
    return datedTitle.test(text.trim().replace(/\s+/gu, " "));
  }
  function isUsageBanner(element) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement.closest(surface) === element && matches(node.data)) return true;
    }
    return false;
  }
  function refresh() {
    const next = new Set([...document.querySelectorAll(surface)].filter(isUsageBanner));
    for (const element of hidden) if (!next.has(element)) element.removeAttribute(marker);
    for (const element of next) if (!hidden.has(element)) element.setAttribute(marker, "");
    hidden = next;
  }
  function touchesBanner(node) {
    const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return element?.closest(surface) || element?.querySelector(surface);
  }
  const observer = new MutationObserver(records => {
    if (records.some(({ target, addedNodes, removedNodes }) => touchesBanner(target)
      || hidden.has(target) || [...addedNodes, ...removedNodes].some(touchesBanner))) refresh();
  });
  observer.observe(document.documentElement, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeFilter: ["aria-live", "role", "class"],
  });
  globalThis[key] = {
    owner,
    stop() {
      observer.disconnect();
      for (const element of hidden) element.removeAttribute(marker);
      style.remove();
    },
  };
  refresh();
  return "active";
}

module.exports = { configureUsageResetNotice };
