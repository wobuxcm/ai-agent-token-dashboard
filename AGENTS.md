# AGENTS.md

本项目为「全机 AI Agent Token 用量总看板」，架构与使用说明见 `README.md`。修改代码时必须严格遵守以下硬约束：

## 1. 运行时与架构边界
- **零第三方 npm 运行时依赖**：依托本机 Node.js `>=24` 原生 `node:sqlite`、`node:http` 与原生 ES Modules，禁止引入重型框架或外部 CDN/字体。
- **100% 本地离线**：HTTP 服务仅监听 `127.0.0.1`，HTML 保持严格离线 CSP；桌面独立窗口通过 `Edge --app` + `/api/events` SSE 心跳实现关窗自动退出（平时 0 常驻内存）。
- **不做牌价估值**：界面仅展示真实 Token 与官方实扣积分（目前为 WorkBuddy `credit`），不要添加估算美元/人民币金额。

## 2. 安全与零风控红线
- **宿主数据源纯只读**：打开任何宿主 SQLite 必须传入 `{ readOnly: true }`，禁止写入、修改或锁死宿主文件。
- **零凭据接触**：严禁读取任何 `auth`、`key`、`secret`、`token`、`cookie`、`config.json`、`settings.json`、`.env`、`~/.ssh`。读取 `~/.local/share/opencode/opencode.db` 时**严格仅查询 `session_v2` 和 `session_message` 两张表**，严禁触碰其中的 `credential` / `account` 表。
- **防删账本隐私脱敏**：自有账本 `data/usage_ledger.sqlite` 仅存时间戳、模型、Token 数值、实扣积分、会话标题与子 Agent 标记，**严禁落盘聊天正文或代码片段**；同步时只幂等 upsert，**严禁物理删除历史记录**（宿主已删会话仅将 `active_in_source` 置 `0` 并在前端打「已归档」标签）。
- **Antigravity 插件共享账本与 Stop Hook 约束**：Antigravity 内置 `token-usage` 插件（`~/.gemini/config/plugins/token-usage`）通过 `src/core/antigravity-plugin-bridge.mjs` 共享读写同一份 `data/usage_ledger.sqlite`（WAL 模式）。单会话增量同步（`syncSingleAntigravitySession`）必须传入 `markMissingAsArchived: false`，严禁因局部扫描误标其他活跃会话为已归档；`Stop` Hook（`src/cli/archive-ag-hook.mjs`）必须 fail-open 并在 `finally` 中恒向 stdout 输出 `{}`，确保绝不阻塞对话循环；插件侧 `hooks.json` 调用的包装脚本（`scripts/stop-archive-hook.mjs`）与命令路径必须保持纯 ASCII（中文路径在脚本内部以 `\uXXXX` 拼接），以规避 Windows `cmd /c` 中文编码问题。
- **不可读工具诚实标注**：对无本地 Token 日志或加密库的工具（豆包工作 / DSH / Trae CN），仅在状态栏如实标注，不做逆向、抓包或拍脑袋按字数估算。

## 3. 数据口径统一规范（防翻倍 / 防漏算）
所有适配器（`src/adapters/*.mjs`）输出的记录必须归一化为统一口径：
- `input` = 未命中缓存的新增输入（**不含** `cacheRead`），`cacheCreate` 独立记录，`output` = 总输出（**已包含** `thinking`），`thinking` = 思考/推理子集，`callKey` 确定且幂等。
- **已知易踩坑**：
  - `workbuddy`：按 `providerData.messageId` 去重；优先读 `providerData.rawUsage`（含 `credit`）；兜底读 `message.usage` 时须从 `input_tokens` 中扣减 `cache_read_input_tokens`。
  - `opencode`：实测 `tokens.output` **不含** `tokens.reasoning`，必须合并为 `output = rawOutput + reasoning`。
  - `claude-code`：流式多块事件重复近 3 倍，必须按 `message.id` 去重取最大 usage，并过滤 `<synthetic>`。
  - `antigravity`：以 `conversations/*.db` 的 `gen_metadata` 为主源（`transcript.jsonl` 仅兜底）。

## 4. 改动后必跑验证
- 修改适配器或核心聚合/账本后，必须运行 `npm run verify`（核对各源汇总、幂等重复同步、双端 Antigravity 0 误差校验与单会话 Hook/隔离防删测试全部通过）。
- 修改 `src/web/` 前端页面或交互后，必须启动本地服务并用浏览器实机验证渲染、交互与 Console 零报错，验证完关闭临时测试进程。
