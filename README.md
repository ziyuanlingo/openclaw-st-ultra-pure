# 🎀 openclaw-st-ultra-pure

**English** | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md)

**Zero-Overhead SillyTavern (OpenAI-Compatible) Passthrough Plugin & One-Click Portable Gateway Kit for OpenClaw (`Google AI Ultra Plan`)**

[![Version](https://img.shields.io/badge/Version-v1.0.8-ec6aa0.svg)](https://github.com/ziyuanlingo/openclaw-st-ultra-pure/releases/tag/v1.0.8)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![OpenClaw](https://img.shields.io/badge/OpenClaw-2026.12.1-00b894.svg)](https://docs.openclaw.ai/providers/google-ai-ultra-plan)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg)](./plugins/st-ultra-pure/index.mjs)

---

## Why This Exists

OpenClaw officially supports signing in directly with a **Google AI Ultra** subscription account via OAuth (`openclaw models auth login --provider google`) to access four independent daily quota pools (`gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-4-neon`, and `gemini-3.5-flash-lite`, each with `1M` context and `65K` max output) at zero extra API cost, plus built-in `/v1/chat/completions` OpenAI-compatible proxying.

However, connecting **SillyTavern** directly to a stock OpenClaw Gateway suffers from **four severe hidden bottlenecks**:

1. **~14,000–16,000 Tokens of Built-In Agent Bloat**: Even on `/v1/chat/completions`, OpenClaw injects dozens of built-in coding/workspace tools (~10,000+ tokens) plus ~7,600 characters of hardcoded assistant persona (`You are a personal assistant...`, `Execution Bias`, `Care`, `Workspace`, `Runtime`, `### Message Context`, and `Model:`), while legacy `systemPromptOverride` has been deprecated and rejected by `openclaw doctor`.
2. **Hidden `toolSearch` Meta-Tools (~2,500+ Chars)**: Even with `tools.deny: ["*"]`, OpenClaw `2026.12+` still injects three hidden discovery tools (`dispatch_action`, `tool_describe`, `tool_search`) unless `toolSearch` and `codeMode` are explicitly disabled.
3. **Hidden `⟦openclaw:ctx⟧` & Trailing `OpenClaw runtime context` Date Envelopes**: OpenClaw injects hidden `Conversation info: ⟦openclaw:ctx⟧` JSON blocks and appends a trailing `input[1]` / `contents[1]` `OpenClaw runtime context:` (`## Temporal Context` / `Current date`) step on every turn—wasting tokens, breaking immersion in fantasy/historical roleplay cards, and blocking naive history unfolding if not stripped first.
4. **Flattened Multi-Turn History**: Multi-turn `[user, assistant, ...]` arrays sent by SillyTavern are flattened into a single string (`[Chat messages since your last reply - for context]\nUser: ...\nAssistant: ...`) instead of native multi-turn Google Interactions `input` steps or Gemini `contents`.

**`openclaw-st-ultra-pure`** solves all four issues cleanly via OpenClaw's official `before_model_request` hook and explicit tool-group policy (`openclaw doctor` & `openclaw config validate` 100% clean) and provides a **self-contained one-click setup wizard** (`EN / 日本語 / 简体中文`) for Windows, macOS, and Linux.

---

## How `st-ultra-pure` Achieves True 0-Byte Overhead

1. **Stage 1 (Explicit `group:*` & Bundled Tool Denylist + `toolSearch: false`)**: Disables 100% of OpenClaw's 13 built-in `group:*` tool groups, bundled MCP/LSP tools (`bundle-mcp`, `bundle-lsp`), and discovery meta-tools (`toolSearch`, `codeMode`, `swarm`, `updatePlan`) **without** using wildcard `"*"` or `toolsAllow: []`. When SillyTavern sends plain text, `hasTools: false` (0 tools sent upstream); **when SillyTavern sends its own client `tools` / `tool_choice` (such as anti-truncation function-calling presets), they pass through 100% intact and return native OpenAI `tool_calls` SSE chunks!**
2. **Stage 2 (`before_model_request` Multi-Transport Purification)**: Intercepts the final outbound payload right before transmission across **Google Interactions API** (`/v1beta/interactions` used by Google AI Ultra OAuth subscriptions: `input` + `system_instruction`), **`google-generative-ai` / `google-vertex`** (`contents` + `systemInstruction` / `config.systemInstruction`), **`openai-compatible` / `anthropic-messages`** (`messages` + `system`), and **`openai-responses`** (`input` + `instructions`):
   - **0-Byte Base Overhead**: Strips `<!-- openclaw:attempt:STABLE/DYNAMIC/PERMISSION -->` and cache/relocatable boundary markers, and extracts *only* SillyTavern's own `system` / `developer` prompts from the earliest `## Conversation Context` / `## Subagent Context` boundary into `system_instruction` / `systemInstruction` (deleting the field completely when SillyTavern sends none).
   - **Linear `O(n)` Sentinel & Runtime-Envelope Purge**: Strips delimited `OpenClaw runtime context:` / `<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>` / `<active_memory_plugin>` envelopes, undelimited `RUNTIME_CONTEXT_PROMPT_HEADERS` / `Temporal Context` / `Conversation data` / `Heartbeat outcome` carriers, Google 3-part runtime wrapper lines, `⟦openclaw:ctx⟧` JSON/context blocks, delivery/requester hints, and weekday envelope timestamps (while keeping in-story `[YYYY-MM-DD HH:MM]` HUD timestamps intact on both User and Assistant turns).
   - **3-Phase Multi-Turn Unfolding, Zero Blank Text Blocks & Zero-Copy Media**: Drops empty trailing `input[1]` / `contents[1]` runtime-context carriers *before* unfolding packed `User: / Assistant:` history into strictly alternating `{ type: "user_input" | "model_output", content }` steps or Gemini `{ role: "user" | "model", parts }` turns—enforcing **zero blank/whitespace `{ type: "text" }` blocks**, handling opening `assistant` greetings (`[Start]`) and trailing `model` guards (`[Continue]`), preserving interleaved `[text, image, text]` ordering, and keeping exact `===` `image` / `video` (`videoSlots`) object references without deep-copying Base64 buffers.

---

## Quick Start (Method A: One-Click Portable Kit — Recommended)

No pre-installed Node.js or global CLI required! OpenClaw `2026.12.1` requires Node.js `>=24.16.0 <25 || >=26.1.0` (Node `25.x` and `26.0.x` are excluded upstream due to `node:sqlite` incompatibility `nodejs/node#61954`). If your system does not have a compatible Node.js runtime, the bootstrapper automatically downloads and SHA-256 verifies portable Node.js `v24.23.0` into `./runtime/node` without touching your global environment.

### 1. Run the Setup Wizard

- **Windows**: Extract or clone this folder and double-click **`setup.cmd`**
- **macOS / Linux**:
  ```bash
  chmod +x setup.sh && ./setup.sh
  ```

The wizard supports **English / 日本語 / 简体中文**, verifies the official Node.js `SHASUMS256.txt` SHA-256 checksum when downloading a portable runtime, auto-detects local HTTP/HTTPS proxies (such as `7890`, `10808`, bare `host:port`, bare IPv6 `[::1]:7890`, `user:pass@host:port`, or `"none"` for direct connection with inherited proxy env vars scrubbed), installs the exact verified `openclaw@2026.12.1` release locally into `./app` (supporting CLI flags `-y` / `--yes`, `--lang`, `--port`, `--proxy`, `--token`, `--target-dir`, `--skip-install`, and `--latest` in `--flag=val` or `--flag val` form), and generates `./state/openclaw.json` (`0600` permissions on POSIX; never upload `./state` to cloud sync or public repos) with a unique cryptographically random local API token (`st-oc-...`) plus four pure-ASCII launcher scripts.

### 2. Sign In with Google AI Ultra

- **Windows**: Double-click **`1_Login_Google_Ultra.cmd`**
- **macOS / Linux**: Run **`./1_login_google_ultra.sh`**

Sign in with your Google account subscribed to **Google AI Ultra** in the browser window that opens.
> ⚠️ **Account Rotation & Risk-Control Warning**: Although OpenClaw technically supports adding multiple Google accounts for profile rotation, **multi-account rotation is NOT recommended**—switching or rotating multiple accounts on the same machine/IP may trigger upstream Google risk-control checks or rate/account restrictions. Stick to a single personal account for safe daily use. *(Also note: OAuth tokens are DPoP hardware-bound to your machine; do not copy `./state` across different PCs—sign in directly on each machine.)*

### 3. Start the Gateway & Connect SillyTavern

1. Start the local gateway (**Windows**: double-click **`2_Start_ST_Gateway.cmd`** | **macOS/Linux**: **`./2_start_st_gateway.sh`**). Simply close the window when done—zero background daemons remain!
2. In **SillyTavern**, open **API Connections** (plug icon) and set:
   - **API**: `Chat Completion`
   - **Chat Completion Source**: `Custom (OpenAI-compatible)`
   - **Custom Endpoint (Base URL)**: `http://127.0.0.1:18789/v1`
   - **Custom API Key**: Copy the `st-oc-...` key printed by the setup wizard or gateway startup banner *(local installations upgraded from earlier versions keep their existing key)*
3. Click **Connect** and select any pre-configured model + thinking tier directly from SillyTavern's **Available Models** dropdown!

---

## Pre-Configured Model & Thinking Dropdown Tiers

Google AI Ultra provides **4 separate daily quota pools** (resetting daily at midnight PT):

| Quota Pool | SillyTavern Dropdown ID | Underlying Model | Thinking Level | Recommended Use |
| :--- | :--- | :--- | :--- | :--- |
| **Pool 1: Carbon** | `openclaw/st-gemini-4-carbon-high` | `google/gemini-4-carbon` | `high` | Deep plot & complex long-form RP |
| **Pool 1: Carbon** | `openclaw/st-gemini-4-carbon-medium` | `google/gemini-4-carbon` | `medium` | **Sweet Spot**: Best balance of prose & speed |
| **Pool 1: Carbon** | `openclaw/st-gemini-4-carbon-adaptive` | `google/gemini-4-carbon` | `adaptive` | Dynamic adaptive thinking budget |
| **Pool 1: Carbon** | `openclaw/st-gemini-4-carbon-low` | `google/gemini-4-carbon` | `low` | Fast casual chat |
| **Pool 1: Carbon** | `openclaw/st-gemini-4-carbon-off` | `google/gemini-4-carbon` | `off` | Thinking off / preset-managed CoT |
| **Pool 2: Hydrogen** | `openclaw/st-gemini-4-hydrogen-high` | `google/gemini-4-hydrogen` | `high` | Secondary flagship pool (High) |
| **Pool 2: Hydrogen** | `openclaw/st-gemini-4-hydrogen-medium` | `google/gemini-4-hydrogen` | `medium` | Secondary flagship pool (Medium) |
| **Pool 2: Hydrogen** | `openclaw/st-gemini-4-hydrogen-low` | `google/gemini-4-hydrogen` | `low` | Secondary flagship pool (Low) |
| **Pool 2: Hydrogen** | `openclaw/st-gemini-4-hydrogen-off` | `google/gemini-4-hydrogen` | `off` | Secondary flagship pool (Off) |
| **Pool 3: Neon** | `openclaw/st-gemini-4-neon-high` | `google/gemini-4-neon` | `high` | Third independent pool (High) |
| **Pool 3: Neon** | `openclaw/st-gemini-4-neon-medium` | `google/gemini-4-neon` | `medium` | Third independent pool (Medium) |
| **Pool 3: Neon** | `openclaw/st-gemini-4-neon-low` | `google/gemini-4-neon` | `low` | Third independent pool (Low) |
| **Pool 3: Neon** | `openclaw/st-gemini-4-neon-off` | `google/gemini-4-neon` | `off` | Third independent pool (Off) |
| **Pool 4: Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-medium` | `google/gemini-3.5-flash-lite` | `medium` | Summaries, worldbook tables & memory |
| **Pool 4: Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-off` | `google/gemini-3.5-flash-lite` | `off` | Instant auxiliary tasks |

---

## Method B: Manual Plugin Install (For Existing OpenClaw Users)

If you already run a global `openclaw` installation:

1. Copy `./plugins/st-ultra-pure` to any permanent directory on your machine.
2. Merge [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) into your `openclaw.json` (updating `plugins.load.paths` to point to your `st-ultra-pure` folder).
3. Verify with `openclaw config validate` and restart your Gateway.

### Plugin Configuration Options (`plugins.entries.st-ultra-pure.config`)

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | `true` | Enable zero-base passthrough for SillyTavern requests. |
| `interceptAllOpenAiRequests` | `boolean` | `true` (`false` in Method B snippet) | Purify all `/v1/chat/completions` sessions in addition to `st-*` agents. |
| `unfoldMultiTurnHistory` | `boolean` | `true` | Unfold OpenClaw's packed history string into native multi-turn steps. |
| `firstTurnPlaceholder` | `string` | `"[Start]"` | Leading `user` message inserted when a chat starts with an `assistant` greeting. |
| `customSystemPrompt` | `string` | `""` | Optional prefix/fallback system prompt when SillyTavern sends none. |
| `debugDumpLastPayload` | `boolean` | `false` | Write sanitized metadata of the last request to `OPENCLAW_STATE_DIR/st-last-payload-summary.json`. |

---

## Preset Compatibility & Edge-Case Notes

When pairing `st-ultra-pure` with complex SillyTavern presets, worldbooks, or tool-calling workflows, keep the following four architectural details in mind:

1. **Earliest-Marker Extraction, `## Runtime` Signature Stripping & Fail-Safe Card Protection (`v1.0.8`)**:
   - `extractPureTavernSystemPrompt` always selects the **earliest** host marker (`## Conversation Context` vs. `## Subagent Context`) so character cards containing nested headings never lose prefix text, and strips OpenClaw's trailing `## Runtime` / `### Message Context` blocks using linear backward machine-signature checks (`Reasoning=...`, `Runtime: name=...`, `openclaw.inbound_meta`)—preserving custom worldbooks that contain regular `## Runtime` headings in `O(n)` time. If a future OpenClaw release ever renames its context heading, the Fail-Safe preamble stripper preserves all remaining user prompt text intact.
2. **Column-0 `User: ` / `Assistant: ` Turn Splitting, `firstTurnPlaceholder` & Gemini 4 Tail Guard (`v1.0.8`)**:
   - `parsePackedHistoryTurns` reconstructs native multi-turn steps by matching column-0 `User: `, `Assistant: `, or `Tool:<id>: ` prefixes **followed by a space**—ignoring bare YAML keys like `User:` without a trailing space and keeping `[Current message - respond to this]` at the tail as a single unsplit turn.
   - If an **earlier historical message** starts a column-0 line with English `User: ` or `Assistant: `, set `"unfoldMultiTurnHistory": false` if you do not want it split. Chats starting with an `assistant` greeting prepend `"firstTurnPlaceholder"` (`"[Start]"`), while presets ending on an `assistant` turn or empty `User: ` guard automatically append `"[Continue]"` so Gemini 4 never rejects requests with `HTTP 400 INVALID_ARGUMENT` or empty text blocks.
3. **Client Tool Passthrough vs. Historical `Tool:` Turn Folding**:
   - When using SillyTavern **anti-truncation tool-calling presets**, status-bar tools, or structured CoT tools, `origPayload.tools` and `generation_config.tool_choice` / `toolConfig` pass through 100% natively on the active turn (preserving `thought`, `function_call`, and `function_result` steps) and stream standard OpenAI `tool_calls` SSE chunks back to SillyTavern.
   - Historical `Tool:` messages (including compound `call_id|fc_id` identifiers) are folded into `[Tool:...]` user text blocks rather than Gemini native `functionResponse` objects, working seamlessly for RP presets while **preventing HTTP `400 INVALID_ARGUMENT` errors** from Gemini 4's strict `functionCall` / `thoughtSignature` pairing rules.
4. **`interceptAllOpenAiRequests` Scope & `@D 0` Depth Injection Tip**:
   - In **Method A (Standalone Portable Kit)**, `interceptAllOpenAiRequests` defaults to `true` so every `/v1/chat/completions` request is purified even if you select the default `openclaw` model ID in SillyTavern. In **Method B (Shared Global Gateway)**, [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) sets `"interceptAllOpenAiRequests": false` so stripping applies **exclusively** to `st-*` model IDs.
   - *`@D 0` & Pseudo-Prefill Tip*: OpenClaw's `/v1/chat/completions` ingress hoists all `system` / `developer` messages into top-level `system_instruction` / `systemInstruction` and anchors the conversation end on the final `user` (or `tool`) message. For in-chat `@D 0` director/status prompts that rely on tail recency bias, set their SillyTavern injection role to **`User`**; and if your preset uses an `assistant` pseudo-prefill near the end, keep a lightweight trailing `user` entry right after it.

---

## Running Tests

```bash
npm test
```

## License

Released under the [MIT License](./LICENSE).
