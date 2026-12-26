# 🎀 openclaw-st-ultra-pure

[English](./README.md) | **简体中文** | [日本語](./README.ja.md)

**专为酒馆（SillyTavern）打造的 OpenClaw（Google AI Ultra 订阅计划）零底座透明直通插件与跨平台一键便携部署套件**

[![Version](https://img.shields.io/badge/Version-v1.0.13-ec6aa0.svg)](https://github.com/ziyuanlingo/openclaw-st-ultra-pure/releases/tag/v1.0.13)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![OpenClaw](https://img.shields.io/badge/OpenClaw-2026.12%2B-00b894.svg)](https://docs.openclaw.ai/providers/google-ai-ultra-plan)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg)](./plugins/st-ultra-pure/index.mjs)

---

## 为什么需要这个项目？

OpenClaw 官方现已支持直接登录 **Google AI Ultra** 订阅账号（`openclaw models auth login --provider google`），无需额外 API 费用即可使用订阅计划专属的 **月度共享 Token 额度池**（按月刷新、命中上下文缓存享额度折扣，且与您在 Antigravity、Google AI Studio 及 Gemini App 中的额度完全独立、互不挤占；涵盖 `gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-3.5-flash-lite` 四大模型系列，均支持 `1M` 上下文与 `65K` 最大输出），并且 Gateway 自带了 `/v1/chat/completions` OpenAI 兼容反代接口。

但如果您直接拿默认安装的 OpenClaw 接 **SillyTavern（酒馆）** 玩角色扮演（RP），会踩中 **4 个极隐蔽的底层大坑**：

1. **高达 ~14,000–16,000 Tokens 的内置底座膨胀**：默认状态下，还没发第一句话就会被塞入数十个内置工具定义（10,000+ tokens）以及约 7,600 字符无法用常规开关关闭的固定底座（`You are a personal assistant...`、`Execution Bias`、`Care`、`Workspace`、`Runtime`、`### Message Context`、`Model:`）；而旧版 `systemPromptOverride` 已被官方废弃（写入配置会被 `openclaw doctor` 拦截报错）。
2. **隐藏的 `toolSearch` 元工具泄漏（约 2,500+ 字符）**：即便配置了 `tools.deny: ["*"]`，OpenClaw `2026.12+` 默认仍会偷偷注入 `dispatch_action`、`tool_describe`、`tool_search` 三个检索工具，白白消耗配额并干扰文风。
3. **`contents[0]` 隐藏的 `⟦openclaw:ctx⟧` 时间戳块**：OpenClaw 默认会在每轮用户消息前偷偷塞入一条包含当前真实系统日期与时间的 `Conversation info: ⟦openclaw:ctx⟧` JSON `user` 消息——不仅浪费 tokens，更会导致古风、奇幻、架空世界观角色卡瞬间发生“现代日期穿帮”。
4. **多轮上下文被压扁成单条纯文本**：`/v1/chat/completions` 默认会把酒馆精心编排的多轮 `[user, assistant, ...]` 压扁拼成单条 `[Chat messages since your last reply - for context]` 字符串，丢失 Gemini 原生多轮角色边界。

**`openclaw-st-ultra-pure`** 通过官方合规的两阶段净化架构（配置层内置工具剥离 + `before_model_request` 终末载荷净化）彻底攻克以上全部痛点（100% 通过 `openclaw config validate` 与 `openclaw doctor` 体检），并附带了**支持中 / 英 / 日三语的一键绿色便携部署向导**，免去一切手动踩坑重复造轮子！

---

## 核心技术特性（真正的 0 字节底座残留）

1. **第一阶段（显式 `group:*` 内置工具组屏蔽 + 关闭 `toolSearch`/`codeMode` · 100% 兼容酒馆工具调用抗截断）**：不使用会误杀客户端工具的通配符 `"*"` 或 `toolsAllow: []`，而是精准屏蔽全部 13 个 OpenClaw 内置工具组。平时纯文本聊天时发往上游为 **0 工具（`hasTools: false`）**；**而当您在酒馆开启「工具调用抗截断 / 函数调用预设」或酒馆扩展插件发送自定义 `tools` 与 `tool_choice` 时，酒馆自身的工具定义会 100% 原封不动透传给 Gemini 并原样流式返回 `tool_calls`，完全不受影响！**
2. **第二阶段（`before_model_request` 终末请求重写）**：同时全覆盖 Google AI Ultra 订阅默认走的全新 **Google Interactions API**（`/v1beta/interactions:createPerUserQuota`，`input` + `system_instruction` 结构）、传统 `google-generative-ai` / Vertex（`contents` + `systemInstruction`）、OpenAI Chat Completions / Responses API 以及 Anthropic Messages（无损保留 Claude Code OAuth 计费头）传输层：
   - **0 字节底座直通**：自动清除 `<!-- openclaw:attempt:STABLE/DYNAMIC -->` 缓存分界注释，仅将 `## Conversation Context` 中属于酒馆自身的 `system` / `developer` 提示词无损提取进 `system_instruction`，将 7,000+ 字符的 OpenClaw 框架底座 100% 剥离清零（当酒馆未发 `system` 消息时直接删除该字段，做到真正的 **0 字节绝对透明直通**）。
   - **彻底铲除 `OpenClaw runtime context` 与 `⟦openclaw:ctx⟧` 时间块**：精准剔除追加在 `input[1]` 末尾的 `OpenClaw runtime context: ... End OpenClaw runtime context.` 现代日期块、`⟦openclaw:ctx⟧` JSON 与句首时间戳前缀，杜绝古风/奇幻卡时代穿帮并避免卡死多轮展开。
   - **原生多轮对话自动展开**：将压扁的 `User: / Assistant:` 历史重新拆解还原为严格交替的原生 `{ type: "user_input" | "model_output", content }` 步骤（或 Gemini `contents` 数组），完美兼容以 `assistant` 开场白起手的首轮对齐与多模态图片零拷贝传参。

---

## 三步极速上手（方式 A：推荐小白朋友一键绿色部署）

电脑没装过 Node.js 或版本不兼容？**完全没关系！** 若检测到本机没有符合 OpenClaw 要求（`>=24.16.0 <25 || >=26.1.0`）的 Node.js，引导脚本会自动下载并校验绿色便携版 `Node v24.23.0` 到当前目录的 `./runtime/node` 中，**100% 不污染系统环境**！

### 第 1 步：运行一键部署向导

- **Windows 用户**：解压或克隆本仓库后，直接双击运行 **`setup.cmd`**
- **macOS / Linux 用户**：
  ```bash
  chmod +x setup.sh && ./setup.sh
  ```

向导会自动对下载的绿色 Node 运行时执行官方 `SHASUMS256.txt` SHA-256 完整性验签，自动探测本机 HTTP 代理端口（如 Clash `7890`、v2rayN HTTP 端口 `10809` 等；海外直连直接输 `none`），将精确锁定的已验证版本 `openclaw@2026.12.1` 绿色安装至 `./app`（如需主动追新可传 `--latest`），并生成带唯一高熵随机密钥（`st-oc-...`）的 `./state/openclaw.json`（POSIX 下自动收紧为 `0600` 权限，请勿将 `./state` 目录放入公开仓库或云同步盘）与 4 个一键启动脚本。

### 第 2 步：登录绑定 Google AI Ultra 账号

- **Windows 用户**：双击运行 **`1_Login_Google_Ultra.cmd`**
- **macOS / Linux 用户**：运行 **`./1_login_google_ultra.sh`**

在自动弹出的浏览器窗口中登录您订阅了 **Google AI Ultra** 的 Google 账号并点击授权即可。
> ⚠️ **账号轮换与风控安全提醒**：虽然 OpenClaw 底层在技术上支持登录多个 Google 账号进行轮换，但**强烈不建议进行多账号轮换**——在同一设备或同一网络环境下频繁切换/轮换多个账号，可能会触发 Google 上游的风控审查或异常限流机制，建议**仅固定绑定单个自用账号**安心使用！请保持默认的 `127.0.0.1`（`loopback`）本地绑定仅供个人自用，切勿暴露至公网或多人合租共享单号配额。*(另注：Google OAuth 令牌绑定本机硬件 DPoP 密钥，请勿将 `./state` 目录直接拷给其他电脑，每台电脑各自登录即可。)*

### 第 3 步：启动反代网关并在酒馆连接

1. 启动网关（**Windows**：双击 **`2_Start_ST_Gateway.cmd`** | **macOS/Linux**：运行 **`./2_start_st_gateway.sh`**）。平时不玩酒馆时**直接点击右上角 `×` 关掉窗口即可彻底退出**，绝无任何后台常驻进程！
2. 打开 **SillyTavern（酒馆）** 顶部的 **插头图标（API 连接）**，填写：
   - **API 类型 (API)**：`Chat Completion`（聊天补全）
   - **聊天补全源 (Source)**：`Custom (OpenAI-compatible)`（自定义 OpenAI 兼容）
   - **自定义端点 (Base URL)**：`http://127.0.0.1:18789/v1`
   - **自定义 API 密钥 (API Key)**：填入部署完成或网关启动窗口打印的 `st-oc-...` 随机密钥（从旧版升级的用户会自动保留您原先配置的密钥）
3. 点击 **Connect（连接）**，直接在 **模型（Available Models）下拉菜单** 点选下方任意预置档位即可秒切模型与思考强度！
   *（关于 `3_Open_Control_UI` 面板说明：方式 A 绿色便携版专为酒馆 0 底座裁剪了全部内置工具，Control UI 仅用于查看网关/模型/额度状态，侧边栏设置助手不调用内部工具属正常设计；若需在同一网关保留带完整内置工具与 `SOUL.md` 的日常助手，请使用下方已做独立作用域隔离的方式 B。）*

---

## 酒馆下拉菜单预置模型与思考档位速查表

Google AI Ultra 计划在 OpenClaw 中提供**专用的月度共享 Token 额度池**（按月周期刷新，下方所有计划模型共享同一月度池，命中缓存享额度折扣，且与 Antigravity / AI Studio 额度完全独立互不占用；若当月额度耗尽，等待月度刷新或搭配 Gemini API Key 即可）：

| 模型系列 | 酒馆下拉框模型 ID | 底层真实模型 | 思考强度 | 推荐用途 |
| :--- | :--- | :--- | :--- | :--- |
| **Carbon** | `openclaw/st-gemini-4-carbon-high` | `google/gemini-4-carbon` | `high` | 深度长文剧情推演 / 复杂逻辑 RP |
| **Carbon** | `openclaw/st-gemini-4-carbon-medium` | `google/gemini-4-carbon` | `medium` | **主力甜点档**：文笔表现与响应速度最佳平衡 |
| **Carbon** | `openclaw/st-gemini-4-carbon-adaptive` | `google/gemini-4-carbon` | `adaptive` | 动态自适应思考预算 |
| **Carbon** | `openclaw/st-gemini-4-carbon-low` | `google/gemini-4-carbon` | `low` | 轻快日常闲聊 |
| **Carbon** | `openclaw/st-gemini-4-carbon-off` | `google/gemini-4-carbon` | `off` | 关闭思考 / 配合预设自卡 CoT |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-high` | `google/gemini-4-hydrogen` | `high` | 高速日常旗舰（深度思考） |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-medium` | `google/gemini-4-hydrogen` | `medium` | 高速日常旗舰（均衡档） |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-low` | `google/gemini-4-hydrogen` | `low` | 高速日常旗舰（轻快档） |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-off` | `google/gemini-4-hydrogen` | `off` | 高速日常旗舰（关闭思考） |
| **Neon** | `openclaw/st-gemini-4-neon-high` | `google/gemini-4-neon` | `high` | 均衡推理与工具调用高表现力（深度档） |
| **Neon** | `openclaw/st-gemini-4-neon-medium` | `google/gemini-4-neon` | `medium` | 均衡推理与工具调用（均衡档） |
| **Neon** | `openclaw/st-gemini-4-neon-low` | `google/gemini-4-neon` | `low` | 均衡推理与工具调用（轻快档） |
| **Neon** | `openclaw/st-gemini-4-neon-off` | `google/gemini-4-neon` | `off` | 均衡推理与工具调用（关闭思考） |
| **Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-medium` | `google/gemini-3.5-flash-lite` | `medium` | 省额记忆总结 / 自动填表插件 / 小手机辅助 |
| **Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-off` | `google/gemini-3.5-flash-lite` | `off` | 毫秒级省额瞬回辅助任务 |

---

## 方式 B：已有全局 OpenClaw 用户手动安装插件

如果您电脑上已经安装了全局 `openclaw`：

1. 将本仓库中的 `./plugins/st-ultra-pure` 文件夹复制到任意固定目录，并新建一个空文件夹作为 `workspace-empty`。
2. 参考 [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) 将插件配置与 `st-*` 模型条目合并进您的 `openclaw.json`（将 `/ABSOLUTE/PATH/TO/...` 替换为您本机的实际绝对路径）。该片段已将 `tools.deny`（含点名拦截 `tool_search` / `tool_describe` / `dispatch_action`）、`contextInjection: "never"` 与空目录 `workspace` **严格隔离在各个 `st-*` 条目内部**（且默认 `interceptAllOpenAiRequests: false`），合并后绝不会关闭您原有 `main` 日常助手的内置工具、记忆系统或 `SOUL.md` 引导！*（补充说明：在 OpenClaw 配置 Schema 中，`toolSearch` 仅支持写在顶层全局 `tools` 下；若您的主力 `main` 助手同样不依赖工具动态检索，也可在顶层一并添加 `"tools": { "toolSearch": false }` 作为双保险。）*
3. 执行 `openclaw config validate` 校验无误后重启 Gateway 即可生效。

---

## 复杂酒馆预设兼容性与边界注意事项

在实际搭配复杂酒馆（SillyTavern）破限预设、世界书或工具调用预设时，有以下 5 个底层边界细节值得留意：

1. **世界书/预设中的 `## Runtime` 标题与防静默吞卡保护（Fail-Safe `v1.0.4+`）**：
   - `extractPureTavernSystemPrompt` 仅匹配尾部的 OpenClaw 多行机器签名（`Reasoning=...`、`Runtime: agent=...`、`openclaw.inbound_meta` 的最后一次出现），因此酒馆预设或世界书中包含普通的 `## Runtime` / `### Message Context` 标题绝不会发生误截断。此外，`v1.0.4+` 新增了 **Fail-Safe 防吞卡状态机**：即便未来新版 OpenClaw 修改了 `## Conversation Context` 标题名称，插件也会在剥离已知内置底座后 **100% 原样保留剩余的角色卡与世界书文本**，绝不会发生人设被静默清空的情况。
2. **历史聊天行首 `User: ` 切分与自定义首轮占位词 `firstTurnPlaceholder`（`v1.0.4+`）**：
   - `parsePackedHistoryTurns` 在还原历史轮次时已收紧为严格对齐宿主的带空格格式 `/^(User|Assistant|Tool(?::[A-Za-z0-9_.:-]+)?): (.*)$/`——YAML 状态栏里无尾随空格的裸键名 `User:` 绝不会被误切分，且末尾的 `[Current message - respond to this]` 当轮输入及后置破限区已独立保护为完整单轮。
   - 若过往历史楼层里刻意使用了英文剧本式顶格 `User: `（带空格）且不希望切分，可设置 `"unfoldMultiTurnHistory": false`；对于以 `assistant` 开场白起手的角色卡，您还可通过 `"firstTurnPlaceholder"`（默认 `"[Start]"`，例如可改为 `"[开始]"`）自定义前置对齐占位词。
3. **「带工具」预设（防截断等）的当轮原生透传与历史归并差异**：
   - 当酒馆开启**工具调用抗截断**、状态栏或思维链函数调用预设时，当前轮次的 `origPayload.tools` 与 `toolConfig` 会被 **100% 原封不动保留**并正常返回原生流式 `tool_calls`（同时多模态图片已采用两层浅克隆零拷贝直通，发大图不阻塞主线程）。
   - 而历史旧轮次里的 `Tool:` 消息在还原时会被转为带 `[Tool:...]` 前缀的 `user` 文本块（而非 Gemini 原生 `functionResponse` 对象结构）——这对防截断、状态栏和思维链预设完全够用，还能**顺带规避 Gemini 4 对历史函数调用与 `thoughtSignature` 严格配对校验引发的 HTTP `400` 报错**。
4. **`interceptAllOpenAiRequests` 拦截范围与 `@D 0` 深度注入小贴士**：
   - **方式 A（独立绿色便携套件）**默认 `interceptAllOpenAiRequests: true` 开箱即用；**方式 B（共用全局 OpenClaw 网关）**的 [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) 已默认设为 `false`，仅精准净化 `st-*` 酒馆专属档位而不影响其他客户端。
   - *`@D 0` 与尾部伪 Prefill 贴士*：OpenClaw 的 `/v1/chat/completions` 入口会将所有 `system` / `developer` 消息统一抽离合并至顶部 `systemInstruction`，并以最后一条 `user`（或 `tool`）消息作为收尾锚点。因此对依赖沉底“近因权重”的 `@D 0` 状态栏或导演指令，建议在酒馆中将其注入角色设为 **`User`**；若尾部使用 `assistant` 伪 Prefill，请在其后紧跟一条轻量 `user` 护尾条目。
5. **超长上下文工具调用防超时、零泄漏 SSE 保活与原子安装加固（`v1.0.12–v1.0.13`）**：
   - OpenClaw 默认对云端模型施加 `120s` 首包/空闲超时，且 `/v1/chat/completions` 在整段 `tool_calls` 参数生成完毕前不会吐出增量 chunk。`v1.0.12+` 默认写入原生 `models.providers.google.timeoutSeconds: 1800`（30 分钟）彻底解除 120s 限制，并在插件层对空闲的 `text/event-stream` 响应每隔 `15` 秒自动发送 `: keep-alive` SSE 注释心跳（可通过 `sseKeepAliveSeconds` 调整，设为 `0` 关闭）及关闭 socket 空闲超时。
   - `v1.0.13` 进一步加固了 SSE 保活定时器在 `res.end()`、客户端早退断连（`req.aborted` / `AbortSignal`）、Socket 销毁与动态关闭/卸载下的 100% 零泄漏回收，将信封时间戳收紧至严格英文星期（`Mon`–`Sun`）以 100% 保留 `[Day 2077-10-23 09:42]` / `[Log 2099-01-01 00:00]` 等 RP 日志头，在 Gemini/Interactions 同角色合并时无损保护 `thoughtSignature`，补全 Anthropic 多模态同角色安全合并与纯 Responses 指令防误截断，并将配置与脚本写入升级为原子替换与带超时重试的引导下载。

---

## 运行单元测试

```bash
npm test
```

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源发布。
