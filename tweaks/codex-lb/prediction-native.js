"use strict";

// Resolve the same imports as the local prediction composer. Module IDs and
// short export names change on every build. Never initialize a lazy chunk.
function predictionBindings(factories) {
  function one(list, name) {
    if (list.length !== 1) throw Error("Expected one Desktop " + name + ", found " + list.length);
    return list[0];
  }
  const modules = Object.entries(factories).map(([id, fn]) => ({ id, source: String(fn) }));
  function factory(...markers) {
    return one(modules.filter(m => markers.every(s => m.source.includes(s))), markers[0]);
  }
  function imported(mod, alias, field) {
    const imports = [...mod.source.matchAll(/\b([$\w]+)=[$\w]+\("([^"]+)"\)/g)];
    return [one(imports.filter(m => m[1] === alias), alias)[2], field];
  }
  function match(mod, pattern) {
    const result = pattern.exec(mod.source);
    if (!result) throw Error("Unsupported Desktop prediction module " + mod.id);
    return result;
  }

  const composer = factory("readCachedUserMessagePrediction", "catch_up_delay_ms");
  const signals = factory("cumberbatch-has-accepted-prediction", "automation_heartbeat_");
  const [, app] = match(composer, /([$\w]+)\.appServices\.cumberbatch/);
  const [, token, scope, group, target, auth, user] = match(composer,
    /isQuestionPreview:[$\w]+,hostId:[^}]+\}=[$\w]+,[$\w]+=[$\w]+\.\w+\(([$\w]+)\.([$\w]+)\),[$\w]+=[$\w]+\.\w+\(([$\w]+)\.[$\w]+\),[$\w]+=[$\w]+\.\w+\(\3\.([$\w]+)\),[$\w]+=[$\w]+\.\w+\(([$\w]+)\.chatGptAuthenticatedAccountId\$\),[$\w]+=[$\w]+\.\w+\(\5\.([$\w]+)\)/);
  const [, enabled] = match(composer, new RegExp("\\(\\s*" + group.replaceAll("$", "\\$") + "\\.([$\\w]+)\\);return "));
  const [, dismissed] = match(signals, /\.turnId;return null==[$\w]+\|\|[$\w]+===[$\w]+\(([$\w]+)\)\?null:\{hostId:/);
  const [, dismissalKey] = match(signals, new RegExp("([\\w$]+):" + dismissed.replaceAll("$", "\\$") + "(?=[,}])"));
  // Follow the same latest turn and thread activity as Desktop's target.
  // The target alone stays null across a dismissal and the next active turn.
  const [, turns, keys, detail] = match(signals,
    /[$\w]+\(([$\w]+)\.([$\w]+),[$\w]+\)\?\.at\(-1\)\?\?null,[$\w]+=[$\w]+\(\1\.([$\w]+),[$\w]+\);if\(null==[$\w]+\|\|"inProgress"===/);
  const [, threads, status] = match(signals,
    /"failed"===[$\w]+\.status\|\|[$\w]+\(([$\w]+)\.([$\w]+),[$\w]+\)\?\.type==="active"/);
  const thread = factory('kind:"codex",threadId:', 'turnId:', 'parentEffort:', '"durable"');
  const [, details, model, provider, mode] = match(thread,
    /\.value\.conversationId,[$\w]+=[$\w]+\(([$\w]+)\.([$\w]+),[$\w]+\),[$\w]+=[$\w]+\(\1\.([$\w]+),[$\w]+\);return null==[$\w]+\|\|"openai"!==[$\w]+&&"local"!==[$\w]+\|\|[$\w]+\(\1\.([$\w]+),[$\w]+\)\?\.mode==="plan"/);
  // The composer editor exposes document changes through its transaction
  // plugin, including programmatic edits that do not emit browser input.
  const transactions = factory('"transactionEventPlugin"', '"prosemirrorDispatchTransaction"');
  const [, subscribe] = match(transactions,
    /([$\w]+):function\([$\w]+,[$\w]+\)\{let\{eventTarget:[$\w]+\}=[^;]+\.transaction\.docChanged,/);
  // Desktop merges composer-local commands, dynamic commands and app-wide
  // commands in that order. Write only to the local list used by its hook.
  const slash = factory("composer.slashCommands.dialogTitle", "setSlashCommands", "requiresEmptyComposer");
  const [, local] = match(slash, /\.derived\$\(null,\(\)=>[$\w]+\([$\w]+\(([$\w]+)\),[$\w]+\([$\w]+\)\?\.commands\?\?\[\],/);
  const [, commands] = match(slash, new RegExp("([\\w$]+):" + local.replaceAll("$", "\\$") + "(?=[,}])"));
  const [, jsx] = match(composer, /\(0,([$\w]+)\.jsx\)/);
  const bindings = {
    commands: [slash.id, commands],
    jsx: imported(composer, jsx, "jsx"),
    onTransaction: [transactions.id, subscribe],
    services: imported(composer, app, "appServices"),
    composer: imported(composer, token, scope),
    enabled: imported(composer, group, enabled),
    target: imported(composer, group, target),
    dismissed: [signals.id, dismissalKey],
    turnKeys: imported(signals, turns, keys),
    turnDetails: imported(signals, turns, detail),
    threadStatus: imported(signals, threads, status),
    account: imported(composer, auth, "chatGptAuthenticatedAccountId$"),
    user: imported(composer, auth, user),
    model: imported(thread, details, model),
    provider: imported(thread, details, provider),
    mode: imported(thread, details, mode),
    scopeModule: factory("resolveSubscriberSignal:", "getOwnValue:").id,
  };
  if (bindings.target[0] !== signals.id) throw Error("Mismatched prediction selectors");
  return bindings;
}

module.exports = { predictionBindings };
