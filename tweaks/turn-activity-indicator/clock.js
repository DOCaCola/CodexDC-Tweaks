"use strict";

// Runs in the app world. Keep the notification rules next to the history rules
// so both paths count the same user and agent activity.
function createTurnClock(now = Date.now) {
  const userItems = new Set(["userMessage", "steeringUserMessage"]);
  const agentItems = new Set([
    "agentMessage", "reasoning", "plan", "commandExecution", "fileChange",
    "mcpToolCall", "dynamicToolCall", "collabAgentToolCall", "webSearch",
    "imageView", "imageGeneration", "contextCompaction", "hookExecution",
  ]);
  const updates = new Set([
    "item/agentMessage/delta", "item/reasoning/summaryTextDelta", "item/reasoning/textDelta",
    "item/reasoning/summaryPartAdded",
    "item/plan/delta", "turn/plan/updated", "item/commandExecution/outputDelta",
    "item/fileChange/outputDelta", "item/mcpToolCall/progress",
  ]);
  const methods = ["turn/completed", "item/started", "item/completed", ...updates];
  let requestAt = null;
  let activityAt = null;
  let finishedTurnId = null;

  function latest(previous, ...values) {
    for (const value of values) {
      if (Number.isFinite(value) && value > (previous ?? 0)) previous = value;
    }
    return previous;
  }

  function seed(turnKeys, readTurn) {
    // The active turn can be empty, so use older loaded turns to fill in
    // either timestamp that the active turn does not carry yet.
    let lastRequest = null;
    let lastActivity = null;
    for (let index = turnKeys.length - 1; index >= 0 && (lastRequest === null || lastActivity === null); index--) {
      const turn = readTurn(turnKeys[index]);
      if (!turn) continue;
      let requestInTurn = null;
      let activityInTurn = null;
      let foundOpeningUser = false;
      for (const item of turn.items) {
        const timing = turn.itemTimingsById?.[item.id];
        if (userItems.has(item.type)) {
          const opening = item.type === "userMessage" && !foundOpeningUser;
          if (opening) foundOpeningUser = true;
          const sentAt = item.sentAtMs ?? item.startedAtMs ?? item.receivedAtMs ?? timing?.startedAtMs;
          requestInTurn = latest(requestInTurn, sentAt ?? (opening ? turn.turnStartedAtMs : null));
        } else if (agentItems.has(item.type)) {
          activityInTurn = latest(activityInTurn, item.startedAtMs, item.completedAtMs, timing?.startedAtMs, timing?.completedAtMs);
        }
      }
      lastRequest ??= requestInTurn;
      lastActivity ??= activityInTurn;
    }
    requestAt = latest(requestAt, lastRequest);
    activityAt = latest(activityAt, lastActivity);
  }

  function receive({ method, params }) {
    if (method === "turn/completed") {
      finishedTurnId = params.turn.id;
    } else if (method === "item/started" || method === "item/completed") {
      const item = params.item;
      if (userItems.has(item.type)) {
        // Item completion is an acknowledgement, so use the send/start time.
        const sent = item.sentAtMs ?? item.startedAtMs ?? params.startedAtMs;
        requestAt = latest(requestAt, sent ?? (method === "item/started" ? now() : null));
      } else if (agentItems.has(item.type)) {
        activityAt = latest(activityAt, (method === "item/started" ? params.startedAtMs : params.completedAtMs) ?? now());
      }
    } else if (updates.has(method) && params.delta !== "") {
      activityAt = latest(activityAt, now());
    }
  }

  return {
    methods, seed, receive,
    read: () => ({ requestAt, activityAt, finishedTurnId }),
  };
}

module.exports = { createTurnClock };
