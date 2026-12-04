# Quota Dial · AI 额度速览

[English](https://github.com/Larrylcc/quota-dial/blob/main/README.md) · **简体中文**

**AI 额度速览。** 在 VS Code 底部状态栏实时查看 **Codex** 和 **Google Antigravity** 的额度使用情况——界面克制、按套餐自动适配，并保持实时更新。

![Quota Dial 状态栏与悬停明细](docs/images/hero-status-bar.png)

## 核心亮点

- **按套餐自适应周期，视觉零干扰** — 自动匹配后端实际返回的限额周期：同时存在短期（`5h`）与周限额（`7d`）时并列显示，无 5h 限额的套餐仅显示周限额。状态栏用时钟和日历图标替代 `5h`/`7d` 字样，确保画面中只有额度百分比数字，一眼看清。
- **Codex 与 Google Antigravity 并行监控** — 两项服务可独立开关。Antigravity 包含多个模型组时，状态栏自动按周期汇总展示最紧张的额度，悬停即可查看每个模型组的完整明细与重置时间。
- **剩余 / 已用百分比自由切换** — 支持随时在 **剩余百分比**（如 `84%`）和 **已用百分比**（如 `16%`）之间切换，状态栏、悬停提示与低额度提醒文案全链路同步。
- **状态栏重置时间按需显示** — 支持 `关闭`、`仅低额度时显示`（剩余 `<= 20%` / 已用 `>= 80%`）和 `始终显示` 三档策略，并提供 4 种格式：极简倒计时 `(3h)/(4d)`、精确倒计时 `(3h12m)/(4d5h)`、时间与日期 `(05:40)/(12/03)`、时间与星期 `(05:40)/(周四)`。
- **单击即刷新，统一控制面板** — 直接点击状态栏项立即查询；悬停查看订阅套餐、精确重置时间以及精简后的两按钮操作栏（**暂停并隐藏 · 管理服务**）。
- **多语言与轻量设计** — 自动跟随 VS Code 显示语言（English、简体中文、繁體中文），支持受限与虚拟工作区，零运行时 npm 依赖。

## 灵活的显示模式

根据你的订阅等级和使用习惯自由组合状态栏样式：

![Quota Dial 显示模式](docs/images/display-modes.png)

## 统一「管理服务」面板

在命令面板运行 **Quota Dial: 管理额度监控**（两项服务都关闭时依然可用），或点击悬停提示底部的 **管理服务**，即可在一个面板里开关服务、切换百分比模式、配置重置时间，当前生效项清晰高亮：

![统一管理服务面板与重置时间子菜单](docs/images/manage-services.png)

## 安装

在桌面版 VS Code 扩展面板搜索 `@id:larrylcc.codex-quota`，访问 [VS Code 扩展市场页面](https://marketplace.visualstudio.com/items?itemName=larrylcc.codex-quota)，或运行：

```powershell
code --install-extension larrylcc.codex-quota
```

如需离线安装，可从 [GitHub Releases](https://github.com/Larrylcc/quota-dial/releases/latest) 下载最新 `.vsix`，在扩展面板选择「从 VSIX 安装」，安装后重载窗口即可。

> **从 `0.2.1` 或更早版本升级？** 请先卸载旧扩展 `vibe-lab.codex-quota`。新版扩展 ID 为 `larrylcc.codex-quota`，会自动保留你原有的 `codexQuota.*` 设置。

## 登录与前置要求

- **Codex** — 在官方 Codex 扩展中使用 ChatGPT 登录，或在终端执行 `codex login`。Quota Dial 优先使用官方扩展自带的 Codex 可执行文件，其次查找本机 Codex CLI，通过本机 App Server 读取额度。（[Codex 登录文档](https://learn.chatgpt.com/docs/auth)）
- **Google Antigravity** — 安装 Google Antigravity CLI（`agy`）`1.1.11` 或更高版本。CLI 可沿用本机 Antigravity 登录（如需登录请在终端运行 `agy`），Quota Dial 通过 `/usage` 读取额度。（[安装说明](https://antigravity.google/docs/getting-started?tab=cli) · [登录说明](https://antigravity.google/docs/install/) · [额度查询说明](https://antigravity.google/docs/cli/commands/usage)）

在 WSL 窗口中，Quota Dial 会调用 Windows 上的 Antigravity CLI。如果 CLI 需要代理，在 VS Code 的本地用户设置中填写 `http.proxy`，下次查询额度时就会生效。

## 设置项说明

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| `codexQuota.codex.enabled` | `true` | 开启或暂停 Codex 额度监控。 |
| `codexQuota.antigravity.enabled` | `true` | 开启或暂停 Google Antigravity 额度监控（读到额度后自动显示）。 |
| `codexQuota.percentageMode` | `"remaining"` | 百分比显示模式：`remaining`（剩余）或 `used`（已用）。 |
| `codexQuota.statusBarResetTime` | `"off"` | 状态栏重置时间显示策略：`off`、`whenLow`（剩余 `<= 20%` / 已用 `>= 80%`）或 `always`。 |
| `codexQuota.statusBarResetTimeFormat` | `"countdownCompact"` | 重置时间格式：`countdownCompact` `(3h)/(4d)`、`countdownDetailed` `(3h12m)/(4d5h)`、`timeDate` `(05:40)/(12/03)`、`timeWeekday` `(05:40)/(周四)`。 |
| `codexQuota.refreshIntervalSeconds` | `60` | 每次查询完成后的自动轮询间隔（秒）。 |
| `codexQuota.executablePath` | `""` | 自定义 Codex 可执行文件绝对路径（Windows 填写 `codex.exe`）。 |
| `codexQuota.antigravity.executablePath` | `""` | 自定义 Antigravity CLI 可执行文件绝对路径（Windows 填写 `agy.exe`）。 |

## 开发

需 Node.js 22 或更高版本：

```powershell
npm test
npm run package -- --out quota-dial-0.3.4.vsix
```

在 VS Code 中打开此目录后按 `F5` 可启动扩展开发宿主窗口。
