# 🎀 openclaw-st-ultra-pure

[English](./README.md) | **简体中文** | [日本語](./README.ja.md)

**专为酒馆（SillyTavern）打造的 OpenClaw（Google AI Ultra 订阅计划）零底座透明直通插件与跨平台一键便携部署套件**

[![Version](https://img.shields.io/badge/Version-v1.0.8-ec6aa0.svg)](https://github.com/ziyuanlingo/openclaw-st-ultra-pure/releases/tag/v1.0.8)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![OpenClaw](https://img.shields.io/badge/OpenClaw-2026.12.1-00b894.svg)](https://docs.openclaw.ai/providers/google-ai-ultra-plan)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg)](./plugins/st-ultra-pure/index.mjs)

---

## 为什么需要这个项目？

OpenClaw 官方现已支持直接登录 **Google AI Ultra** 订阅账号（`openclaw models auth login --provider google`），无需额外 API 费用即可畅享订阅计划内的 **4 个独立每日额度池**（`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-3.5-flash-lite`，均支持 `1M` 上下文与 `65K` 最大输出），并且 Gateway 自带了 `/v1/chat/completions` OpenAI 兼容反代接口。

但如果您直接拿默认安装的 OpenClaw 接 **SillyTavern（酒馆）** 玩角色扮演（RP），会踩中 **4 个极隐蔽的底层大坑**：

1. **高达 ~14,000–16,000 Tokens 的内置底座膨胀**：默认状态下，还没发第一句话就会被塞入数十个内置工具定义（10,000+ tokens）以及约 7,600 字符无法用常规开关关闭的固定底座（`You are a personal assistant...`、`Execution Bias`、`Care`、`Workspace`、`Runtime`、`### Message Context`、`Model:`）；而旧版 `systemPromptOverride` 已被官方废弃（写入配置会被 `openclaw doctor` 拦截报错）。
2. **隐藏的 `toolSearch` 元工具泄漏（约 2,500+ 字符）**：即便配置了 `tools.deny: ["*"]`，OpenClaw `2026.12+` 默认仍会偷偷注入 `dispatch_action`、`tool_describe`、`tool_search` 三个检索工具，白白消耗配额并干扰文风。
3. **隐藏的 `⟦openclaw:ctx⟧` 与尾部 `input[1]` / `contents[1]` 运行时日期信封**：OpenClaw 默认会在用户消息中塞入包含真实系统日期与时间的 `Conversation info: ⟦openclaw:ctx⟧` JSON 块，并在压缩历史之后额外追加一条 `input[1]` / `contents[1]` `OpenClaw runtime context:`（`## Temporal Context` / `Current date`）步骤——不仅浪费 tokens、导致古风/奇幻/架空角色卡瞬间“现代日期穿帮”，若不优先剥除还会阻断多轮历史展开。
4. **多轮上下文被压扁成单条纯文本**：`/v1/chat/completions` 默认会把酒馆精心编排的多轮 `[user, assistant, ...]` 压扁拼成单条 `[Chat messages since your last reply - for context]` 字符串，丢失 Google Interactions `input` 或 Gemini `contents` 原生多轮角色边界。

**`openclaw-st-ultra-pure`** 通过官方合规的 `before_model_request` 本地插件与显式工具组策略彻底攻克以上全部痛点（100% 通过 `openclaw config validate` 与 `openclaw doctor` 体检），并附带了**支持中 / 英 / 日三语的一键绿色便携部署向导**，免去一切手动踩坑重复造轮子！

---

## 核心技术特性（真正的 0 字节底座残留）

1. **第一阶段（显式 `group:*` 与捆绑工具组屏蔽 + 关闭 `toolSearch`/`codeMode` · 100% 兼容酒馆工具调用抗截断）**：不使用会误杀客户端工具的通配符 `"*"` 或 `toolsAllow: []`，而是精准屏蔽全部 13 个 OpenClaw `group:*` 内置工具组、捆绑 MCP/LSP 工具（`bundle-mcp`、`bundle-lsp`）与元检索工具（`toolSearch`、`codeMode`、`swarm`、`updatePlan`）。平时纯文本聊天时发往上游为 **0 工具（`hasTools: false`）**；**而当您在酒馆开启「工具调用抗截断 / 函数调用预设」或酒馆扩展插件发送自定义 `tools` 与 `tool_choice` 时，酒馆自身的工具定义会 100% 原封不动透传给 Gemini 并原样流式返回 `tool_calls`，完全不受影响！**
2. **第二阶段（`before_model_request` 多传输层终末请求重写）**：同时全覆盖 Google AI Ultra 订阅默认走的 **Google Interactions API**（`/v1beta/interactions`，`input` + `system_instruction` 结构）、传统 **`google-generative-ai` / `google-vertex`**（`contents` + `systemInstruction` / `config.systemInstruction`）、**`openai-compatible` / `anthropic-messages`**（`messages` + `system`）以及 **`openai-responses`**（`input` + `instructions`）传输层：
   - **0 字节底座直通**：自动清除 `<!-- openclaw:attempt:STABLE/DYNAMIC/PERMISSION -->` 及缓存/重定位分界注释，按最早出现的 `## Conversation Context` / `## Subagent Context` 锚点将酒馆自身的 `system` / `developer` 提示词无损提取进 `system_instruction` / `systemInstruction`（当酒馆未发 `system` 消息时直接删除该字段，做到真正的 **0 字节绝对透明直通**）。
   - **`O(n)` 线性扫描铲除全部运行时信封与 `⟦openclaw:ctx⟧` 时间块**：精准剔除有界 `OpenClaw runtime context:` / `<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>` / `<active_memory_plugin>` 信封、无分隔符 `RUNTIME_CONTEXT_PROMPT_HEADERS` / `Temporal Context` / `Conversation data` / `Heartbeat outcome` 载体、Google 三段式运行时包装行、`⟦openclaw:ctx⟧` JSON/上下文块、投递提示及星期信封时间戳（同时完整保留 User / Assistant 正文中类似 `[2077-10-23 09:42]` 的剧情状态栏时间戳），杜绝时代穿帮。
   - **三阶段原生多轮展开、严禁空文本块与零拷贝多媒体直通**：先剥除清空尾部 `input[1]` / `contents[1]` 运行时载体步骤，再将压扁的 `User: / Assistant:` 历史还原为严格交替的 `{ type: "user_input" | "model_output", content }` 或 Gemini `{ role: "user" | "model", parts }` 原生多轮结构——彻底根除会导致 Google Interactions HTTP `400` 报错的空白 `{ type: "text" }` 块，自动处理 `assistant` 开场白对齐（`[Start]`）与尾部 `model` 护尾（`[Continue]`），完整保持 `[文本, 图片, 文本]` 交错顺序及图片/视频槽（`videoSlots`）`===` 原始对象引用。

---

## 三步极速上手（方式 A：推荐小白朋友一键绿色部署）

电脑没装过 Node.js 或版本不兼容？**完全没关系！** OpenClaw `2026.12.1` 要求 Node.js 版本满足 `>=24.16.0 <25 || >=26.1.0`（上游因 `nodejs/node#61954` 的 `node:sqlite` 兼容性问题明确排除了 `25.x` 与 `26.0.x`）。若检测到本机没有兼容版本，引导脚本会自动下载并执行 SHA-256 校验绿色便携版 `Node v24.23.0` 到当前目录的 `./runtime/node` 中，**100% 不污染系统环境**！

### 第 1 步：运行一键部署向导

- **Windows 用户**：解压或克隆本仓库后，直接双击运行 **`setup.cmd`**
- **macOS / Linux 用户**：
  ```bash
  chmod +x setup.sh && ./setup.sh
  ```

向导支持 **简体中文 / English / 日本語**，会自动对下载的绿色 Node 运行时执行官方 `SHASUMS256.txt` SHA-256 完整性验签，自动探测本机 HTTP/HTTPS 代理端口（如 Clash `7890`、v2rayN `10808`、裸 `host:port`、裸 IPv6 `[::1]:7890`、`user:pass@host:port`；海外直连输 `none` 时会自动清空继承的系统代理环境变量防泄漏），将精确锁定的已验证版本 `openclaw@2026.12.1` 绿色安装至 `./app`（支持 `-y` / `--yes`、`--lang`、`--port`、`--proxy`、`--token`、`--target-dir`、`--skip-install`、`--latest` 的 `--参数=值` 或 `--参数 值` 写法），并生成带唯一高熵随机密钥（`st-oc-...`）的 `./state/openclaw.json`（POSIX 下自动收紧为 `0600` 权限，请勿将 `./state` 目录放入公开仓库或云同步盘）与 4 个纯 ASCII 防乱码启动脚本。

### 第 2 步：登录绑定 Google AI Ultra 账号

- **Windows 用户**：双击运行 **`1_Login_Google_Ultra.cmd`**
- **macOS / Linux 用户**：运行 **`./1_login_google_ultra.sh`**

在自动弹出的浏览器窗口中登录您订阅了 **Google AI Ultra** 的 Google 账号并点击授权即可。
> ⚠️ **账号轮换与风控安全提醒**：虽然 OpenClaw 底层在技术上支持登录多个 Google 账号进行轮换，但**强烈不建议进行多账号轮换**——在同一设备或同一网络环境下频繁切换/轮换多个账号，可能会触发 Google 上游的风控审查或异常限流机制，建议**仅固定绑定单个自用账号**安心使用！*(另注：Google OAuth 令牌绑定本机硬件 DPoP 密钥，请勿将 `./state` 目录直接拷给其他电脑，每台电脑各自登录即可。)*

### 第 3 步：启动反代网关并在酒馆连接

1. 启动网关（**Windows**：双击 **`2_Start_ST_Gateway.cmd`** | **macOS/Linux**：运行 **`./2_start_st_gateway.sh`**）。平时不玩酒馆时**直接点击右上角 `×` 关掉窗口即可彻底退出**，绝无任何后台常驻进程！
2. 打开 **SillyTavern（酒馆）** 顶部的 **插头图标（API 连接）**，填写：
   - **API 类型 (API)**：`Chat Completion`（聊天补全）
   - **聊天补全源 (Source)**：`Custom (OpenAI-compatible)`（自定义 OpenAI 兼容）
   - **自定义端点 (Base URL)**：`http://127.0.0.1:18789/v1`
   - **自定义 API 密钥 (API Key)**：填入部署完成或网关启动窗口打印的 `st-oc-...` 随机密钥（从旧版升级的用户会自动保留您原先配置的密钥）
3. 点击 **Connect（连接）**，直接在 **模型（Available Models）下拉菜单** 点选下方任意预置档位即可秒切模型与思考强度！

---

## 酒馆下拉菜单预置模型与思考档位速查表

Google AI Ultra 计划内包含 **4 个独立每日额度池**（每日太平洋时间午夜重置，彼此额度互不挤占）：

| 独立额度池 | 酒馆下拉框模型 ID | 底层真实模型 | 思考强度 | 推荐用途 |
| :--- | :--- | :--- | :--- | :--- |
| **池 1 · Carbon** | `openclaw/st-gemini-4-carbon-high` | `google/gemini-4-carbon` | `high` | 深度长文剧情推演 / 复杂逻辑 RP |
| **池 1 · Carbon** | `openclaw/st-gemini-4-carbon-medium` | `google/gemini-4-carbon` | `medium` | **主力甜点档**：文笔跑分与响应速度最佳平衡 |
| **池 1 · Carbon** | `openclaw/st-gemini-4-carbon-adaptive` | `google/gemini-4-carbon` | `adaptive` | 动态自适应思考预算 |
| **池 1 · Carbon** | `openclaw/st-gemini-4-carbon-low` | `google/gemini-4-carbon` | `low` | 轻快日常闲聊 |
| **池 1 · Carbon** | `openclaw/st-gemini-4-carbon-off` | `google/gemini-4-carbon` | `off` | 关闭思考 / 配合预设自卡 CoT |
| **池 2 · Hydrogen** | `openclaw/st-gemini-4-hydrogen-high` | `google/gemini-4-hydrogen` | `high` | 第二独立旗舰池（深度思考） |
| **池 2 · Hydrogen** | `openclaw/st-gemini-4-hydrogen-medium` | `google/gemini-4-hydrogen` | `medium` | 第二独立旗舰池（均衡档） |
| **池 2 · Hydrogen** | `openclaw/st-gemini-4-hydrogen-low` | `google/gemini-4-hydrogen` | `low` | 第二独立旗舰池（轻快档） |
| **池 2 · Hydrogen** | `openclaw/st-gemini-4-hydrogen-off` | `google/gemini-4-hydrogen` | `off` | 第二独立旗舰池（关闭思考） |
| **池 3 · Neon** | `openclaw/st-gemini-4-neon-high` | `google/gemini-4-neon` | `high` | 第三独立旗舰池（高表现力） |
| **池 3 · Neon** | `openclaw/st-gemini-4-neon-medium` | `google/gemini-4-neon` | `medium` | 第三独立旗舰池（均衡档） |
| **池 3 · Neon** | `openclaw/st-gemini-4-neon-low` | `google/gemini-4-neon` | `low` | 第三独立旗舰池（轻快档） |
| **池 3 · Neon** | `openclaw/st-gemini-4-neon-off` | `google/gemini-4-neon` | `off` | 第三独立旗舰池（关闭思考） |
| **池 4 · Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-medium` | `google/gemini-3.5-flash-lite` | `medium` | 记忆总结 / 自动填表插件 / 小手机省流池 |
| **池 4 · Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-off` | `google/gemini-3.5-flash-lite` | `off` | 毫秒级瞬回辅助任务 |

---

## 方式 B：已有全局 OpenClaw 用户手动安装插件

如果您电脑上已经安装了全局 `openclaw`：

1. 将本仓库中的 `./plugins/st-ultra-pure` 文件夹复制到任意固定目录。
2. 参考 [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) 将插件配置与 `st-*` 模型条目合并进您的 `openclaw.json`（将 `plugins.load.paths` 改为您实际存放 `st-ultra-pure` 的绝对路径）。
3. 执行 `openclaw config validate` 校验无误后重启 Gateway 即可生效。

### 插件配置项说明（`plugins.entries.st-ultra-pure.config`）

| 配置键 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | `true` | 是否启用酒馆零底座直通净化。 |
| `interceptAllOpenAiRequests` | `boolean` | `true`（方式 B 模板为 `false`） | 除 `st-*` 档位外，是否同时拦截净化所有 `/v1/chat/completions` 请求。 |
| `unfoldMultiTurnHistory` | `boolean` | `true` | 是否将 OpenClaw 压扁的历史文本还原为原生多轮对话步骤。 |
| `firstTurnPlaceholder` | `string` | `"[Start]"` | 当角色卡以 `assistant` 开场白起手时自动插入的首轮 `user` 占位文本。 |
| `customSystemPrompt` | `string` | `""` | 可选的全局前置/兜底系统提示词（默认留空）。 |
| `debugDumpLastPayload` | `boolean` | `false` | 是否将最近一次脱敏请求摘要写入 `OPENCLAW_STATE_DIR/st-last-payload-summary.json`。 |

---

## 复杂酒馆预设兼容性与边界注意事项

在实际搭配复杂酒馆（SillyTavern）破限预设、世界书或工具调用预设时，有以下 4 个底层边界细节值得留意：

1. **最早锚点提取、`## Runtime` 签名逆向剥离与防静默吞卡保护（Fail-Safe `v1.0.8`）**：
   - `extractPureTavernSystemPrompt` 始终选取宿主提示词中**最早出现**的上下文锚点（`## Conversation Context` vs `## Subagent Context`），即使角色卡内嵌同名标题也绝不误删前缀；同时通过 `O(n)` 线性逆向扫描精准匹配尾部的 OpenClaw 机器签名（`Reasoning=...`、`Runtime: name=...`、`openclaw.inbound_meta`），超长世界书内含自定义 `## Runtime` 标题也不会误截断或发生正则回溯卡顿。即便未来新版 OpenClaw 修改了标题名称，Fail-Safe 状态机也会在剥离已知内置底座后 **100% 原样保留剩余角色卡文本**。
2. **历史聊天行首 `User: ` 切分、`firstTurnPlaceholder` 与 Gemini 4 护尾对齐（`v1.0.8`）**：
   - `parsePackedHistoryTurns` 仅匹配历史区行首带空格的 `User: `、`Assistant: ` 或 `Tool:<id>: `（支持 `call_id|fc_id` 复合标识）——YAML 状态栏里无尾随空格的裸键名 `User:` 绝不会被误切分，末尾的 `[Current message - respond to this]` 当轮输入及后置破限区则独立保护为完整单轮。
   - 若过往历史楼层里刻意使用了英文剧本式顶格 `User: `（带空格）且不希望切分，可设 `"unfoldMultiTurnHistory": false`；以 `assistant` 开场白起手的角色卡会自动前置 `"firstTurnPlaceholder"`（默认 `"[Start]"`），而以 `assistant` 结尾或尾部带空 `User: ` 护尾的请求会自动补齐非空白 `"[Continue]"`，彻底杜绝 Gemini 4 抛出 `HTTP 400 INVALID_ARGUMENT` 报错。
3. **「带工具」预设（防截断等）的当轮原生透传与历史归并差异**：
   - 当酒馆开启**工具调用抗截断**、状态栏或思维链函数调用预设时，当前轮次的 `origPayload.tools` 与 `generation_config.tool_choice` / `toolConfig` 会被 **100% 原封不动保留**（含 `thought` / `function_call` / `function_result` 步骤透传）并正常返回原生流式 `tool_calls`，同时图片与视频槽采用浅克隆引用保留，发大图/视频不阻塞主线程。
   - 而历史旧轮次里的 `Tool:` 消息在还原时会被转为带 `[Tool:...]` 前缀的 `user` 文本块（而非 Gemini 原生 `functionResponse` 对象结构）——这对防截断、状态栏和思维链预设完全够用，还能**顺带规避 Gemini 4 对历史函数调用与 `thoughtSignature` 严格配对校验引发的 HTTP `400` 报错**。
4. **`interceptAllOpenAiRequests` 拦截范围与 `@D 0` 深度注入小贴士**：
   - **方式 A（独立绿色便携套件）**默认 `interceptAllOpenAiRequests: true` 开箱即用；**方式 B（共用全局 OpenClaw 网关）**的 [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) 已默认设为 `false`，仅精准净化 `st-*` 酒馆专属档位而不影响其他客户端。
   - *`@D 0` 与尾部伪 Prefill 贴士*：OpenClaw 的 `/v1/chat/completions` 入口会将所有 `system` / `developer` 消息统一抽离合并至顶部 `system_instruction` / `systemInstruction`，并以最后一条 `user`（或 `tool`）消息作为收尾锚点。因此对依赖沉底“近因权重”的 `@D 0` 状态栏或导演指令，建议在酒馆中将其注入角色设为 **`User`**；若尾部使用 `assistant` 伪 Prefill，请在其后紧跟一条轻量 `user` 护尾条目。

---

## 运行测试套件

```bash
npm test
```

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源发布。
