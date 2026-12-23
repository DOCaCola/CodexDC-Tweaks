"use strict";

// Runs in the app page, independently of the usage selectors.
function configureUsageResetNotice({ key, owner, enabled }) {
  if (!/^app:\/\/-\/index\.html(?:[?#]|$)/.test(location.href)) return "skipped";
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
  const style = document.createElement("style");
  style.textContent = `[${marker}] { display: none !important; }`;
  document.head.append(style);

  let hidden = new Set();
  // Work also renders reset notices from its own send banner, independently
  // of the account usage query. Identify the banner before translation.
  function isUsageBanner(element) {
    const key = Object.keys(element).find(name => name.startsWith("__reactFiber$"));
    for (let fiber = element[key]; fiber; fiber = fiber.return) {
      if (!fiber.memoizedProps?.bannerInfo && !fiber.alternate?.memoizedProps?.bannerInfo) continue;
      // The DOM node can retain the previous render's fiber after a commit.
      let root = fiber;
      while (root.return) root = root.return;
      const current = root.alternate && root.stateNode.current === root.alternate ? fiber.alternate : fiber;
      const props = current?.memoizedProps;
      const banner = props?.bannerInfo;
      return banner?.name === "tpp_send" && !props.isWorkPolicyViolation &&
        (props.sendBlockReason === "codex_rate_limit" || props.sendBlockReason === "usage_limit" ||
          (props.sendBlockReason == null && !!banner.metadata?.included_usage_reset_at));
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
