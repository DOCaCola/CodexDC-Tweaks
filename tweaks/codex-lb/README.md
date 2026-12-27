# codex-lb

Integrates Codex desktop with [codex-lb](https://github.com/DOCaCola/codex-lb).
Codex desktop enables some features only for threads on the built-in `openai`
provider. Threads served through codex-lb use a custom provider, so those
features stay off even though codex-lb serves them. This tweak recognizes
codex-lb providers and enables the functionality codex-lb advertises.

This tweak asks every custom provider in `config.toml` whether it is codex-lb by
requesting `<base_url>/codex-lb/capabilities` with the credentials Codex uses
for that provider. A provider counts as codex-lb only when it answers with the
codex-lb capability document. Each capability in that document lists the models
it applies to, and a feature is enabled only for threads on one of those models:

| Capability | Desktop feature |
| --- | --- |
| `composer_predictions` | Offers automatic and on-demand suggestions |
| `composer_predictions_manual` | Adds models available only on demand |
| `usage` | Shows codex-lb's quota pools behind the usage icon in the navigation rail |

## Composer predictions

Enable **Show predictions** in Desktop. In a local chat with an eligible model,
wait for the turn to finish and click the sparkle beside the composer controls,
or enter `/predict` on its own. Press Tab to accept the suggestion and edit it
before sending. The sparkle and `/predict` are unavailable during an active
turn or while a suggestion is ready. Dismiss the suggestion to request another.
Hover over the sparkle to see why it is disabled.
The command uses the focused chat and never submits a message.
Start with an empty composer. A draft, an attachment, or plan mode prevents
a request. If you type while waiting, the suggestion is discarded. If you leave
the chat, the finished suggestion is kept there for up to 10 minutes. Enable
Remember Predictions to keep it longer. It is dropped if the chat starts another
turn, you switch accounts or you turn off **Show predictions**.

In codex-lb, the operator chooses a mode for each model under **Settings →
Models**. Desktop follows the capability lists returned for the current API key.
The same rules apply to native OpenAI, Claude, OpenRouter and Antigravity models.

| Server mode | Capability membership | Desktop can request a prediction |
| --- | --- | --- |
| Automatic | `composer_predictions` | After a turn, on catch-up or on request |
| On demand | Only in `composer_predictions_manual` | On request |
| Off | Neither list | Never |

If the manual list is absent or empty, only models in `composer_predictions`
are eligible. The **codex-lb predictions** tweak setting defaults to **Automatic**,
which follows the server policy. Choose **On demand** to stop all background
predictions through codex-lb. Turning off **Show predictions** disables both
controls. Desktop keeps its own policy for the built-in `openai` provider.

Every manual prediction and every automatic prediction on a routed model
inherits the thread model, reasoning effort, tools (including MCP) and
`tool_choice`. Native OpenAI automatic predictions keep Desktop's normal effort
and MCP settings. When a provider offers automatic predictions, the tweak reads
its Codex model catalog at `<base_url>/models?client_version=…` during capability
refresh. The catalog's `model_provider` marker identifies routed models even
through redirects. If the catalog or model is missing, the tweak logs a warning
and preserves the parent settings.

Desktop supplies the prompt, checks excluded models and applies its normal
safety decision. The CLI includes the source thread ID (`forked_from_thread_id`)
and trigger in the turn metadata for the fork. Each new click after completion
can consume quota. Simultaneous clicks share a request. The tweak never retries
a failed prediction automatically.

Remember Predictions can optionally restore a manual suggestion for the same
account, host, chat and latest turn after restarting. Restoring it uses no quota.
A fresh manual abstention retires the earlier stored suggestion for that turn.

## Usage

While a codex-lb provider offers `usage`, the usage icon in the navigation rail
opens a codex-lb popover instead of the signed-in account's usage menu. It reads
`<base_url>/codex-lb/usage`, which reports the readings codex-lb already stores
and sends nothing upstream. The popover leads with the pool that serves the
model selected in the composer, when the chat runs on a codex-lb provider; a new
chat uses the provider Codex starts new threads on. Below it, every pool shows
its tightest quota window, how many of its accounts are ready and when quota
returns. OpenRouter shows its remaining credits. "Coming up" lists refills and
expected run-outs of the next day, and the footer shows today's requests and
estimated cost for the provider's API key. While a codex-lb pool serves the
selected model, the icon becomes a ring showing how much of that pool's tightest
window is left.

Usage refreshes every minute while the main Codex window is visible, focused or
not, and pauses while it is hidden or minimized. Returning to the window and
opening the popover read fresh numbers unless the shown ones are only seconds
old. The refresh button requests an immediate update. If a connection drops or
the server reports a temporary error, the tweak keeps the last reading and
retries the affected provider after one second and then four seconds. It skips
these quick retries for authentication errors, rate limits and responses with
a `Retry-After` header. The main log records the failure and the next successful
read. Codex's own account usage keeps updating as before.

Capabilities refresh at startup, when `config.toml` changes and every 15
minutes. The desktop code is adjusted while it loads, so enabling the tweak takes
effect after restarting Codex. Disabling it restores the original behaviour
immediately. If a Codex update changes the affected code, the feature stays
limited to the `openai` provider and the tweak logs the unsupported build.
After each Codex update, the first start searches the desktop interface for the
feature switches in the background; later starts of that version reuse the
result.

Bundles [smol-toml](https://github.com/squirrelchat/smol-toml) 1.9.1
(BSD-3-Clause, see `vendor/smol-toml.LICENSE`) to read the Codex configuration.
