# CodexDC Tweaks

Optional tweaks for [CodexDC](https://github.com/DOCaCola/CodexDC).
Install and update them from the **Tweak Store** inside CodexDC.

| Tweak | Purpose |
| --- | --- |
| codex-lb | Integrate Codex desktop with codex-lb providers and enable the functionality they support |
| Departments | Give project chats Primary or Worker roles and switch between compact departments and the full chat list |
| External HTML Links | Use the local URL browser preference for local HTML files |
| Hide Get Plus Button | Hide the profile upgrade control |
| Message Timestamps | Show message send times on hover |
| Project Manager | Color projects and their conversations, add emoji icons to chats, hide projects, and optionally hide unused ones automatically |
| Remember Predictions | Restore the last composer suggestion for an unchanged turn after restarting CodexDC |
| Restart Session Command | Add a command to restart the shared local backend |
| Shell Display Fixes | Simplify displayed MSYS shell prefixes on Windows |
| Turn Activity Indicator | Show an animated ellipsis and live elapsed times beside the composer controls during an active turn |
| Usage Lock Override | Keep model selection and chat input available after usage exhaustion |

Usage Lock Override disables forced Luna Reserve selection and the shared Codex
and Work usage lock on chat input, and suppresses the usage-exhaustion notice and
automatic reset offer. It also hides sidebar usage-remaining, reset-time, credit,
and upgrade warning cards, and replaces the navigation rail's out-of-usage
indicator with the neutral usage gauge while keeping the remaining quota and
credit details in its menu. It identifies usage notices by their underlying
data in any display language. Switching it off restores the original behavior.
It applies to open and newly opened app windows without restarting the backend.
Provider usage limits still apply.

External HTML Links follows **Settings > Browser > Local URL open destination**.
Choose **Default browser** to open local `.html` and `.htm` links externally,
including links to a section of a page. Selecting Codex restores the integrated
preview. Explicit **Open with** choices and browser automation are unchanged.

[Project Manager](tweaks/project-manager/README.md) replaces Project Colors and
imports its settings once. Projects are uncolored by default. **Project color…**
in a project's menu offers None, Auto, seven colors and Custom, and the project's
conversations use the same color. **Chat icon…** in a chat's menu puts an emoji
in front of its title. **Hide project** removes a project and its
chats from the sidebar and Activity view, and a button beside Activity view and
Search shows them again. Opening one of their chats from search or a link unhides the
project. The tweak's settings can also hide projects that were not used for a
number of days.

Mac compatibility is pending real-app validation. The restart command affects
the shared local backend, so finish active tasks before using it.

Remember Predictions keeps one suggestion per chat in this desktop profile.
With Show predictions enabled, reopening a chat on the same account, host, and
turn can display its saved suggestion immediately. New turns use the normal
prediction flow. Suggestions are stored separately from chat history. This
also works with the [codex-lb prediction button and `/predict`](tweaks/codex-lb/README.md#composer-predictions).
Remember Predictions is optional and never requests a prediction itself.

Each tweak keeps its own manifest version and stable ID. The generated catalog
pins an exact source commit and subdirectory. Local edited copies are not
silently replaced. CodexDC app maintenance is independent of these tweaks.

## Development

Use Node 24, `npm ci`, then `npm test`.
After committing source, `npm run catalog` generates `dist/index.json`.
The catalog workflow tests and publishes that file as the `catalog` release asset.

### Checking composer predictions against Desktop

Run the offline checks on a trusted local Desktop build. Supply the directory
containing both `app.asar` and `webview.asar`.

```sh
npm run test:prediction-desktop -- "$HOME/Applications/CodexDC.app/Contents/Resources"
```

The checks resolve the renderer bindings and run the installed prediction
controller with a simulated provider, query cache and moderation response.

On macOS, supply the path to the Desktop CLI as a second argument to also
inspect WebSocket requests. The test starts an isolated CLI with a temporary
home, a mock MCP tool and loopback-only networking. It checks the capability
lists, fork metadata, inherited settings and request counts for automatic,
on-demand and disabled models against a local mock server.

```sh
npm run test:prediction-desktop -- "$HOME/Applications/CodexDC.app/Contents/Resources" /absolute/path/to/codex
```

### Checking Usage Lock Override against Desktop

Run the following command with a trusted local Desktop build. The check loads
the bundled signal and query modules, verifies the usage selectors and Reserve
layer, and exercises refresh, subscription and teardown with synthetic usage
data. It runs offline and leaves the installed app untouched.

```sh
npm run test:usage-desktop -- "$HOME/Applications/CodexDC.app/Contents/Resources/webview.asar"
```

On other platforms, pass the path to the app's `resources/webview.asar`.
The regular test suite uses fixtures and runs without Desktop installed.

See [NOTICE.md](NOTICE.md) and [LICENSE](LICENSE) for attribution.
