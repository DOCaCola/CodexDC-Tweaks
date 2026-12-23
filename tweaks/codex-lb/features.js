"use strict";

// Desktop features that Codex restricts to threads on the built-in `openai`
// provider. Each feature widens its restrictions to threads whose provider and
// model codex-lb confirms for that capability. Every patch of a feature targets
// one chunk of the main-process build and must match exactly once there;
// otherwise the whole feature stays unchanged. The renderer shows a feature only
// behind its Statsig gate, which the tweak turns on while codex-lb offers the
// capability. Renderer call sites, including copies in separate entry points,
// must agree on the same gate.

const REGISTRY_EXPRESSION = 'globalThis[Symbol.for("codexdc.codex-lb.capabilities.v2")]';
// Whether OpenAI's remote prediction config enables predictions for the
// signed-in account. Threads on the built-in provider keep that decision.
const REMOTE_PREDICTIONS = "$codexLbRemotePredictions";
// Rspack emits both direct and unbound calls to imported functions.
const member = String.raw`[$\w]+\.[$\w]+`;
const callee = String.raw`(?:${member}|\(0,${member}\))`;
// Helpers in the same scope as their caller are called by their bare name.
const helper = String.raw`(?:[$\w]+|${callee})`;

const offersPredictions = `(${REGISTRY_EXPRESSION}?.offers("composer_predictions")||${REGISTRY_EXPRESSION}?.offers("composer_predictions_manual"))`;

function allows(thread, trigger) {
  const has = capability =>
    `${REGISTRY_EXPRESSION}?.has(${thread}.modelProvider,"${capability}",${thread}.model)===!0`;
  return `(${trigger}==="manual"?(${has("composer_predictions")}||${has("composer_predictions_manual")}):(${REGISTRY_EXPRESSION}?.automatic!==!1&&${has("composer_predictions")}))`;
}

// Identify the sampling function's local trigger separately from the outer controller.
const triggerName = "$codexLbPredictionTrigger";
const inheritName = "$codexLbInheritParent";
const FEATURES = [
  {
    capability: "composer_predictions",
    label: "Composer predictions",
    gate: {
      marker: "cumberbatch",
      patterns: [
        // The "Show predictions" settings row.
        /queryKey:\["cumberbatch-availability",[\s\S]{0,1600}?\([$\w]+,\{get:(?<get>[$\w]+)\}\)=>\{if\(!\k<get>\("search"===[$\w]+\?[$\w.]+:[$\w.]+,"(?<gate>\d+)"\)\)return null;let\{data:[$\w]+,isError:[$\w]+\}=\k<get>\(/g,
        // Predictions in the composer.
        new RegExp(String.raw`(?<get>[$\w]+)\(${member},"(?<gate>\d+)"\)&&${callee}\(\k<get>,${callee}\(\)\.enabled\)&&null!=[$\w]+\.appServices\.cumberbatch\)`, "g"),
        // Background predictions after each non-automation turn.
        new RegExp(String.raw`let ([$\w]+)=[$\w]+\.appServices\?\.cumberbatch;if\(!\(null==\1\|\|[^;]{0,180}?null!=[$\w]+\.automationKind\|\|${callee}\([$\w]+\.hostId\)\|\|![$\w]+\(\)\|\|!${callee}\([$\w]+,"(?<gate>\d+)"\)`, "g"),
      ],
    },
    patches: [
      {
        // Keep Desktop's cancellation prefix and master setting. A manual click
        // should coalesce with another click but never reuse a cached abstention.
        pattern: /this\.queries\.fetchQuery\(\{queryKey:\[([$\w]+,[$\w]+,[$\w]+)\],(queryFn:\(\{signal:[$\w]+\}\)=>this\.runPrediction\(([$\w]+),)/g,
        replace: (key, fn, target) =>
          `this.queries.fetchQuery({...(${target}.generationTrigger==="manual"?{queryKey:[${key},"manual"],staleTime:0}:{queryKey:[${key}]}),retry:!1,${fn}`,
      },
      {
        // Sampling rates apply to background work only.
        pattern: /\("live"===([$\w]+)\?([$\w]+)\.live_sample_rate:\2\.catch_up_sample_rate\)\?\?1/g,
        replace: (trigger, config) =>
          `${trigger}==="manual"?1:(${trigger}==="live"?${config}.live_sample_rate:${config}.catch_up_sample_rate)??1`,
      },
      {
        // The settings page shows "Show predictions" only when the remote
        // config enables predictions; a codex-lb provider offering them does too.
        pattern: /async isEnabledByRemoteConfig\(\)\{return\(await this\.controller\.getConfig\(\)\)\?\.is_enabled===!0\}/g,
        replace: () =>
          `async isEnabledByRemoteConfig(){return(await this.controller.getConfig())?.is_enabled===!0||${offersPredictions}===!0}`,
      },
      {
        // A prediction run stops when the remote config disables predictions,
        // unless a codex-lb provider offers them. Eligibility below then admits
        // only threads on codex-lb models.
        pattern: /(if\(null==([$\w]+)\)throw Error\("Prediction configuration unavailable"\);if\(!\2\.is_enabled)\)return null;/g,
        replace: (check) => `${check}&&!(${offersPredictions}===!0))return null;`,
      },
      {
        pattern: /unsupportedModels:([$\w]+)\.unsupported_models,/g,
        replace: (config) =>
          `unsupportedModels:${config}.unsupported_models,codexLbRemotePredictions:${config}.is_enabled===!0,`,
      },
      {
        // Carry the remote rollout decision and trigger into eligibility.
        pattern: /(\{client:[$\w]+,threadId:[$\w]+,latestTurnId:[$\w]+,generationTrigger:([$\w]+),prompt:[$\w]+,promptVersion:[$\w]+,configuredModel:[$\w]+,configuredReasoningEffort:[$\w]+,unsupportedModels:[$\w]+,)([^}]*\}\)\{)/g,
        replace: (args, trigger, end) =>
          `${args}codexLbRemotePredictions:${REMOTE_PREDICTIONS},${end}const ${triggerName}=${trigger};`,
      },
      {
        // Eligibility rejects plan mode, then any provider other than `openai`
        // as unsupported_provider before a prediction fork is started.
        pattern: /(?<![$\w])([$\w]+)\.collaborationMode\?\.mode==="plan"\?([$\w]+)="plan_mode":"openai"!==\1\.modelProvider\?\2="unsupported_provider":/g,
        replace: (thread, reason) =>
          `${thread}.collaborationMode?.mode==="plan"?${reason}="plan_mode":!(${thread}.modelProvider==="openai"?${triggerName}!=="manual"&&${REMOTE_PREDICTIONS}!==!1:${allows(thread, triggerName)})?${reason}="unsupported_provider":`,
      },
      {
        // Decide once after eligibility, before Desktop computes its reported
        // effort. Only native automatic samples keep Desktop's effort/MCP
        // overrides. Only the built-in provider can override the model.
        pattern: new RegExp(String.raw`(let [$\w]+=([$\w]+)\?\?([$\w]+)\.reasoningEffort;if\(!${helper}\([$\w]+\.appServerVersion,"threadSample"\)\)return null;let [$\w]+=)(?=[$\w]+&&${helper}\([$\w]+\.appServerVersion,"threadSampleModelOverride"\))`, "g"),
        replace: (prefix, effort, thread) =>
          `const ${inheritName}=${triggerName}==="manual"||(${thread}.modelProvider!=="openai"&&!${REGISTRY_EXPRESSION}.isNativePredictionModel(${thread}.modelProvider,${thread}.model));` +
          `if(${inheritName})${effort}=null;${prefix}${thread}.modelProvider==="openai"&&`,
      },
      {
        // Let the fork inherit its reasoning and complete tool configuration.
        // Never change the parent's tool_choice or the model's cached prefix.
        pattern: /effort:([$\w]+),(threadSource:"composer_predictions",turnTrigger:"composer_predictions",responsesapiClientMetadata:\{[^}]+\}),disableMcp:!0,/g,
        replace: (effort, metadata) =>
          `${metadata},...(${inheritName}?{}:{effort:${effort},disableMcp:!0}),`,
      },
    ],
  },
];

function patchFeature(source, feature) {
  let patched = source;
  for (const { pattern, replace } of feature.patches) {
    const matches = [...patched.matchAll(pattern)];
    if (matches.length !== 1) return null;
    const [match] = matches;
    patched = patched.slice(0, match.index) + replace(...match.slice(1)) + patched.slice(match.index + match[0].length);
  }
  return patched;
}

function patchSource(source, features = FEATURES) {
  let patched = source;
  const applied = [];
  const skipped = [];
  for (const feature of features) {
    const result = patchFeature(patched, feature);
    if (result == null) {
      skipped.push(feature);
      continue;
    }
    patched = result;
    applied.push(feature);
  }
  return { source: patched, applied, skipped };
}

module.exports = { FEATURES, patchFeature, patchSource };
