<div align="center">

<img src="src/web/icon-256.png" alt="AI Agent Token Dashboard Icon" width="112" height="112" />

# 全机 AI Agent Token 用量总看板 · AI Agent Token Dashboard

**100% 本地离线 · 零第三方 npm 依赖 · 防删持久化账本的全机 AI Agent Token 用量统一看板**

*A local-first, zero-dependency, 100% offline desktop dashboard that unifies AI Agent token usage across WorkBuddy, Antigravity, Claude Code, OpenCode, and OpenAI Codex.*

[![Node.js >=24](https://img.shields.io/badge/Node.js-%3E%3D24.0-10b981?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-38bdf8?style=flat-square)](#核心特性--key-features)
[![Local Offline](https://img.shields.io/badge/network-100%25%20offline-a78bfa?style=flat-square)](#安全与零风控红线--security--privacy)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b?style=flat-square)](LICENSE)

[简体中文](#核心特性--key-features) · [English Summary](#english-overview) · [快速上手](#快速上手--quick-start) · [支持的数据源](#支持的数据源与口径规范--supported-agents)

<br />

<img src="docs/preview-dark.png" alt="AI Agent Token Dashboard Preview (Synthetic Demo Data)" width="100%" />

<sub>*以上预览图使用纯合成演示数据（Mock Data）渲染生成 / Rendered with 100% synthetic demo data.*</sub>

</div>

---

## 核心特性 · Key Features

- **零第三方 npm 运行时依赖**：依托 Node.js `>=24` 原生内置的 `node:sqlite`、`node:http` 与原生 ES Modules，无需 `npm install`，clone 即可运行。
- **100% 本地只读离线**：HTTP 服务仅监听 `127.0.0.1`，HTML 启用严格离线 CSP，零外链 CDN/字体，绝不上传任何本地数据。
- **总-分两层联动下钻**：
  - 顶栏一键切换 `全部汇总` 与单个 Agent 视角，支持 `全部 / 30天 / 7天 / 今日` 时间范围与 `含缓存总计 / 剔除缓存净增` 双口径；
  - 核心 KPI（总消耗、今日消耗、单日峰值点击下钻、连续活跃天数）、4 列 Agent 分解卡片、52 周 GitHub 风格热力图、每日双模式堆叠柱状图（Token 构成 / Agent 来源）、全宽模型明细表（排序 / 搜索 / 同名合并 / CSV 导出）及 Top 高耗会话排行；
  - 一键导出 **CSV**（UTF-8 BOM 兼容 Excel）、**JSON** 快照与 **2400×1360 Retina PNG 分享卡**。
- **防删持久化 SQLite 账本**：
  - 自有账本 `data/usage_ledger.sqlite`（WAL 模式）按 `(agent, call_key)` 幂等增量入库；
  - 宿主客户端删除历史对话后，看板仍永久保留用量统计并自动标记淡色「已归档」标签；
  - 仅存储时间戳、模型名、Token 数值、官方实扣积分与会话标题，**严禁落盘任何聊天正文或代码片段**。
- **不拍脑袋做牌价估值**：仅展示 100% 真实的 Token 数量与官方实扣积分（如 WorkBuddy `credit`），不做虚拟美元/人民币价格估算。
- **轻量独立桌面窗口（0 常驻内存）**：Windows 下通过无黑窗 VBScript 启动 `Edge --app` 独立应用窗口，前端通过 `/api/events` SSE 心跳保活，关闭窗口 3.5 秒后服务端自动优雅退出。

---

## 支持的数据源与口径规范 · Supported Agents

所有适配器输出均严格归一化为统一口径，彻底规避流式重复记账与缓存翻倍：
- `input` = 未命中缓存的新增输入（**不含** `cacheRead`）
- `cacheCreate` = 缓存写入 Token（独立计入）
- `output` = 模型总输出（**已包含** `thinking` / reasoning）
- `thinking` = 思考 / 推理子集

| Agent | 采集模式 | 本地数据源（纯只读） | 口径去重与处理说明 |
| :--- | :--- | :--- | :--- |
| **WorkBuddy** | ✅ 精确统计 | `~/.workbuddy/projects/*/*.jsonl` + `workbuddy.db` (`sessions`) | 按 `providerData.messageId` 去重；优先取 `rawUsage`（含实扣 `credit`）；兜底 `message.usage` 时自动扣减 `cache_read_input_tokens` |
| **Antigravity** | ✅ 精确统计 | `~/.gemini/antigravity/conversations/*.db`（主源）+ `transcript.jsonl`（兜底） | 解析 `gen_metadata` protobuf 精确口径；支持与 `token-usage` 插件共享 WAL 账本及 `Stop` Hook 单会话实时入账 |
| **Claude Code** | ✅ 精确统计 | `~/.claude/projects/**/*.jsonl` | 按 `message.id` 去重取最大 usage（过滤流式多块近 3× 重复与 `<synthetic>` 占位行），识别子 Agent |
| **OpenCode** | ✅ 精确统计 | `~/.local/share/opencode/opencode.db`（**白名单仅查** `session_v2`、`session_message`） | 合并 `output = rawOutput + reasoning` 统一口径；**严禁触碰**同库 `credential` / `account` 表 |
| **OpenAI Codex** | ✅ 自动感应 | `~/.codex/sessions/**/*.jsonl` + `state_5.sqlite` (`threads`) | 解析 `token_count` 增量并扣减 `cached_input_tokens`；检测到记录后自动出现在顶栏与卡片 |
| **豆包工作 / DSH / Trae CN** | ℹ️ 诚实标注 | 本地无 Token 字段 / 纯云端托管 / 本地库加密 | 仅在底部状态栏如实标注状态（豆包可统计本地任务数），不做逆向、抓包或字数拍脑袋估算 |

---

## 快速上手 · Quick Start

### 环境要求
- **Node.js `>= 24.0.0`**（需支持内置 `node:sqlite`）
- 推荐 **Windows 10 / 11**（独立桌面窗口、快捷方式与定时任务脚本面向 Windows；`npm start` 本地 Web 看板本身可跨平台运行）

### 1. 克隆并启动
```bash
git clone https://github.com/wobuxcm/ai-agent-token-dashboard.git
cd ai-agent-token-dashboard

# 直接以本地 HTTP 服务运行（跨平台，默认 http://127.0.0.1:17865）
npm start

# 或在 Windows 上直接拉起 Edge --app 独立无地址栏窗口（关窗后自动退出）
npm run launch
```

### 2. 创建 Windows 桌面快捷方式（含自定义高清多分辨率图标）
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/create-shortcut.ps1
```
将在桌面生成 **`AI用量看板.lnk`**（绑定 16–256px 多分辨率高清透明圆角图标），双击即无黑窗打开独立应用窗口。

如需基于自定义母图 `assets/app-icon-source.png` 重新打包多分辨率 `.ico` 与网页图标：
```bash
npm run icon
```

### 3. 可选：配置 Windows 静默定时归档（无需管理员权限）
为了防止原客户端清理历史对话导致记录丢失，可注册当前用户级计划任务（默认每 30 分钟静默归档 + 开机登录后延迟 2 分钟归档）：
```powershell
# 安装定时归档任务（支持自定义 -IntervalMinutes）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-schedule.ps1 -Action install -IntervalMinutes 30

# 查看任务状态
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-schedule.ps1 -Action status

# 卸载任务
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-schedule.ps1 -Action remove
```

### 4. 手动归档与数据校验
```bash
# 手动触发一次静默全量增量归档
npm run archive

# 运行各源汇总、幂等重复同步、隔离临时库防删与 Stop Hook 完整自测
npm run verify
```

---

## 安全与零风控红线 · Security & Privacy

1. **宿主只读**：打开任意宿主 SQLite 均传入 `{ readOnly: true }`，绝不写入、修改或锁死宿主数据库。
2. **零凭据接触**：严禁读取任何 `auth`、`key`、`secret`、`token`、`cookie`、`config.json`、`settings.json`、`.env`、`~/.ssh`；读取 OpenCode 时严格白名单仅查 `session_v2` 和 `session_message`。
3. **仅存元数据**：本地防删账本 `data/usage_ledger.sqlite` 仅保存聚合统计字段与会话标题，**不落盘任何对话内容与代码**；`data/` 已在 `.gitignore` 中严格屏蔽。
4. **纯本地离线**：仅绑定 `127.0.0.1`，无遥测、无上报、无外部静态资源请求。

---

## 目录结构 · Project Structure

```text
ai-agent-token-dashboard/
├── assets/
│   ├── app-icon-source.png           # 高清图标母图
│   ├── app-icon.ico                  # 多分辨率透明圆角桌面图标 (16/24/32/48/64/128/256)
│   └── app.ico                       # 同款多分辨率图标兼容副本
├── docs/
│   └── preview-dark.png              # 纯合成 Mock 演示截图
├── src/
│   ├── adapters/                     # WorkBuddy / Antigravity / OpenCode / Claude Code / Codex 只读适配器
│   ├── cli/                          # 静默归档 CLI 与 Antigravity Stop Hook 入口
│   ├── core/                         # 防删 SQLite WAL 账本、聚合引擎、插件桥接与工具函数
│   ├── server/                       # 127.0.0.1 离线 HTTP 服务、CSP、CSV/JSON 导出与 SSE 关窗退出
│   ├── web/                          # 零构建原生前端（双主题、52周热力图、堆叠柱图、模型表、Retina 分享卡）
│   └── launcher.mjs                  # 单实例检测与 Edge --app 独立窗口启动器
└── scripts/
    ├── build-icon.ps1                # 4×4 超采样 Squircle 圆角多分辨率 ICO/PNG 打包脚本
    ├── create-shortcut.ps1           # 生成 Windows 桌面快捷方式并刷新 Shell 图标缓存
    ├── setup-schedule.ps1            # 当前用户级 Windows 定时静默归档任务管理
    └── verify-data.mjs               # 口径、幂等性、防删归档与 Stop Hook 自动化测试
```

---

## 扩展新 Agent · Adding a New Adapter

1. 在 [`src/core/utils.mjs`](src/core/utils.mjs) 的 `AGENT_CATALOG` 中注册新 Agent 元数据（`id`、`name`、`color`、`hasCredit`）。
2. 在 `src/adapters/<agent>.mjs` 实现只读扫描器，返回归一化后的 `{ ok, available, sessions, records, warnings }`，确保 `callKey` 确定且幂等。
3. 在 [`src/core/collector.mjs`](src/core/collector.mjs) 的 `ADAPTERS` 数组中注册，运行 `npm run verify` 验证二次同步 `newlyAdded === 0`。

---

## English Overview

**AI Agent Token Dashboard** is a local-first, 100% offline unified token telemetry dashboard built exclusively on **Node.js ≥24** built-in modules (`node:sqlite`, `node:http`, native ESM) with **zero third-party runtime npm dependencies**.

- **Multi-Agent Unified View**: Aggregates real token usage and cache hit rates across **WorkBuddy**, **Antigravity**, **Claude Code**, **OpenCode**, and **OpenAI Codex** (auto-detected), while honestly reporting cloud-only or encrypted tools without guesswork or synthetic price estimates.
- **Anti-Delete Persistent Ledger**: Incrementally syncs metadata-only usage records into a local WAL-mode SQLite ledger (`data/usage_ledger.sqlite`), preserving historical statistics with an `Archived` badge even after host apps delete old conversations.
- **Zero-Resident Desktop App (Windows)**: Launches in a frameless `Edge --app` window via desktop shortcut and gracefully exits 3.5 seconds after closing the window via SSE heartbeat.
- **Privacy & Security by Design**: Strict `{ readOnly: true }` access to host databases, explicit table whitelists (never touching credential/account tables), zero prompt/code persistence, and strict offline CSP bound solely to `127.0.0.1`.

```bash
git clone https://github.com/wobuxcm/ai-agent-token-dashboard.git
cd ai-agent-token-dashboard
npm start        # Open http://127.0.0.1:17865
npm run launch   # Windows frameless desktop app window
npm run verify   # Run ledger idempotency & anti-delete test suite
```

## License

Released under the [MIT License](LICENSE).
