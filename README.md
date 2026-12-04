# Quota Dial

**English** · [简体中文](https://github.com/Larrylcc/quota-dial/blob/main/README.zh-CN.md)

**AI quota at a glance.** Keep your **Codex** and **Google Antigravity** usage right in the VS Code status bar — clean, adaptive to your plan, and always up to date.

![Quota Dial status bar and hover tooltips](docs/images/hero-status-bar.png)

## Highlights

- **Adaptive Quota Windows, Zero Clutter** — Automatically displays whatever windows your subscription provides: both short-term (`5h`) and weekly (`7d`) side by side, or weekly-only when your tier has no `5h` cap. Crisp clock and calendar icons replace `5h`/`7d` text so the only numbers in the status bar are your quota percentages.
- **Codex & Google Antigravity Side by Side** — Monitor both services independently. When Antigravity spans multiple model groups, the status bar highlights the tightest window per period while hovering reveals the full per-group breakdown and reset schedule.
- **Remaining or Used Percentages** — Prefer seeing how much is left or how much you've spent? Switch anytime between **Remaining** (e.g., `84%`) and **Used** (e.g., `16%`) across the status bar, hover tooltips, and low-quota thresholds.
- **Optional Status Bar Reset Times** — Stay minimalist (`Off`), reveal reset times automatically only when quota runs low (`<= 20%` remaining / `>= 80%` used), or show them `Always` in four formats: compact countdown `(3h) / (4d)`, detailed countdown `(3h12m) / (4d5h)`, time & date `(05:40) / (12/03)`, or time & weekday `(05:40) / (Thu)`.
- **One-Click Refresh & Unified Control Hub** — Click either status bar item directly to refresh on demand. Hover for plan tier, exact reset timestamps, and a streamlined two-action footer (**Pause & Hide · Manage Services**).
- **Localized & Lightweight** — Automatically follows VS Code's display language (English, 简体中文, 繁體中文), supports untrusted & virtual workspaces, and ships with zero runtime npm dependencies.

## Flexible Display Modes

Customize the status bar to match your subscription tier and workflow without crowding your editor:

![Quota Dial display modes](docs/images/display-modes.png)

## Unified Manage Services Panel

Run **Quota Dial: Manage Quota Services** from the Command Palette (available even when both services are paused) or click **Manage Services** in any tooltip to toggle providers, switch between **Remaining** and **Used** percentages, and configure reset times with clear active indicators:

![Manage Quota Services panel and Reset Time submenu](docs/images/manage-services.png)

## Install

Search for `@id:larrylcc.codex-quota` in the VS Code Extensions view, visit the [VS Code Marketplace page](https://marketplace.visualstudio.com/items?itemName=larrylcc.codex-quota), or run:

```powershell
code --install-extension larrylcc.codex-quota
```

For offline installation, download the latest `.vsix` from [GitHub Releases](https://github.com/Larrylcc/quota-dial/releases/latest) and run **Extensions: Install from VSIX...**, then reload the window.

> **Upgrading from `0.2.1` or earlier?** Uninstall the old `vibe-lab.codex-quota` extension first. The current ID is `larrylcc.codex-quota` and automatically reuses your existing `codexQuota.*` settings.

## Sign In & Prerequisites

- **Codex** — Sign in with ChatGPT inside the official Codex extension or run `codex login` in a terminal. Quota Dial automatically checks the official extension's bundled Codex binary first, then your local Codex CLI, and reads quota from the local App Server. ([Codex Auth Docs](https://learn.chatgpt.com/docs/auth))
- **Google Antigravity** — Install the Google Antigravity CLI (`agy`) `1.1.11` or later. The CLI reuses your local Antigravity sign-in (run `agy` in a terminal if sign-in is needed), and Quota Dial queries usage via `/usage`. ([CLI Install](https://antigravity.google/docs/getting-started?tab=cli) · [Sign-in](https://antigravity.google/docs/install/) · [Usage Command](https://antigravity.google/docs/cli/commands/usage))

In a WSL window, Quota Dial runs the Windows Antigravity CLI. If the CLI needs a proxy, set `http.proxy` in your local VS Code User settings. Quota Dial passes it to the CLI on the next quota check.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `codexQuota.codex.enabled` | `true` | Enable or pause Codex quota monitoring. |
| `codexQuota.antigravity.enabled` | `true` | Enable or pause Google Antigravity quota monitoring (appears once data is available). |
| `codexQuota.percentageMode` | `"remaining"` | Show `remaining` quota percentage or `used` quota percentage (`100 - remaining`). |
| `codexQuota.statusBarResetTime` | `"off"` | When to show reset times in the status bar: `off`, `whenLow` (`<= 20%` left / `>= 80%` used), or `always`. |
| `codexQuota.statusBarResetTimeFormat` | `"countdownCompact"` | Reset time style: `countdownCompact` `(3h)/(4d)`, `countdownDetailed` `(3h12m)/(4d5h)`, `timeDate` `(05:40)/(12/03)`, or `timeWeekday` `(05:40)/(Thu)`. |
| `codexQuota.refreshIntervalSeconds` | `60` | Polling interval in seconds after each completed query. |
| `codexQuota.executablePath` | `""` | Optional absolute path to a custom Codex executable (`codex.exe` on Windows). |
| `codexQuota.antigravity.executablePath` | `""` | Optional absolute path to a custom Antigravity CLI executable (`agy.exe` on Windows). |

## Develop

Requires Node.js 22 or later:

```powershell
npm test
npm run package -- --out quota-dial-0.3.4.vsix
```

Open this folder in VS Code and press `F5` to launch an Extension Development Host.
