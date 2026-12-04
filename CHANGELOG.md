# Changelog

## 0.3.4

- Fixed missing Antigravity quotas in WSL windows when the local CLI needs the proxy configured in VS Code. Quota checks now pass the user's proxy and bypass settings to the CLI.

## 0.3.3

- Redesigned the VS Code Marketplace listing in English with a top link to the Simplified Chinese guide (`README.zh-CN.md`).
- Added high-DPI visual previews showcasing the status bar, hover tooltips, flexible display modes, and the unified Manage Services panel.
- Added Marketplace `galleryBanner` styling and search `keywords`, and updated extension descriptions across English, Simplified Chinese, and Traditional Chinese.

## 0.3.2

- Added optional **Used** vs. **Remaining** percentage display mode (`codexQuota.percentageMode`).
- Rebuilt **Manage Quota Services** as a unified live QuickPick hub integrating service toggles, Percentage Mode, and Reset Time with clear active indicators (`$(pass-filled)`, `[Current]` tag, and pre-focused active selection).
- Streamlined the hover tooltip footer to two actions (**Pause & Hide · Manage Services**); click any status bar item directly to refresh.

## 0.3.1

- Refactored the Status Bar Reset Time picker into a zero-duplication two-section layout (**When to Show** + **Format**).

## 0.3.0

- Added optional status bar reset times (`off`, `whenLow`, `always`) with four formats: compact countdown, detailed countdown, time & date, and time & weekday.

## 0.2.9

- Replaced `5h`/`7d` status bar text with clean clock and calendar icons so only quota percentages show numbers.
- Aggregated multi-group Antigravity windows per period in the status bar, added Codex plan display in tooltips, and handled epoch-0 reset timestamps cleanly.

## 0.2.8

- Improved hot-reload resilience for newly added settings with immediate session fallback and a one-click **Reload Window** prompt.

## 0.2.5 – 0.2.7

- Eliminated Windows terminal flashes during Antigravity polling (`AGY_CLI_DISABLE_AUTO_UPDATE=true`).
- Added per-service enable/disable toggles and tooltip quick actions.
