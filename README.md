# 🎀 openclaw-st-ultra-pure

**English** | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md)

**Zero-Overhead SillyTavern (OpenAI-Compatible) Passthrough Plugin & One-Click Portable Gateway Kit for OpenClaw (`Google AI Ultra Plan`)**

[![Version](https://img.shields.io/badge/Version-v1.0.13-ec6aa0.svg)](https://github.com/ziyuanlingo/openclaw-st-ultra-pure/releases/tag/v1.0.13)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![OpenClaw](https://img.shields.io/badge/OpenClaw-2026.12%2B-00b894.svg)](https://docs.openclaw.ai/providers/google-ai-ultra-plan)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg)](./plugins/st-ultra-pure/index.mjs)

---

## Why This Exists

OpenClaw officially supports signing in directly with a **Google AI Ultra** subscription account via OAuth (`openclaw models auth login --provider google`) to run Gemini 4 & 3.5 plan models (`gemini-4-carbon`, `gemini-4-hydrogen`, `gemini-4-neon`, and `gemini-3.5-flash-lite`, each with `1M` context and `65K` max output) at zero extra API cost within a **dedicated monthly token quota pool** (shared across plan models with cache-hit discounts, and completely separate from your limits in Antigravity, Google AI Studio, or the Gemini app), plus built-in `/v1/chat/completions` OpenAI-compatible proxying.

However, connecting **SillyTavern** directly to a stock OpenClaw Gateway suffers from **four severe hidden bottlenecks**:

1. **~14,000–16,000 Tokens of Built-In Agent Bloat**: Even on `/v1/chat/completions`, OpenClaw injects dozens of built-in coding/workspace tools (~10,000+ tokens) plus ~7,600 characters of hardcoded assistant persona (`You are a personal assistant...`, `Execution Bias`, `Care`, `Workspace`, `Runtime`, `### Message Context`, and `Model:`), while legacy `systemPromptOverride` has been deprecated and rejected by `openclaw doctor`.
2. **Hidden `toolSearch` Meta-Tools (~2,500+ Chars)**: Even with `tools.deny: ["*"]`, OpenClaw `2026.12+` still injects three hidden discovery tools (`dispatch_action`, `tool_describe`, `tool_search`) unless `toolSearch` and `codeMode` are explicitly disabled.
3. **Hidden `⟦openclaw:ctx⟧` Timestamp User Block**: OpenClaw prepends a hidden `Conversation info: ⟦openclaw:ctx⟧` JSON `user` message containing the current real-world date/time on every turn—wasting tokens and breaking immersion in fantasy/historical roleplay cards.
4. **Flattened Multi-Turn History**: Multi-turn `[user, assistant, ...]` arrays sent by SillyTavern are flattened into a single string (`[Chat messages since your last reply - for context]\nUser: ...\nAssistant: ...`) instead of native multi-turn Gemini `contents`.

**`openclaw-st-ultra-pure`** solves all four issues cleanly via official OpenClaw plugin hooks (`openclaw doctor` & `openclaw config validate` 100% clean) and provides a **self-contained one-click setup wizard** (`EN / 日本語 / 简体中文`) for Windows, macOS, and Linux.

---

## How `st-ultra-pure` Achieves True 0-Byte Overhead

1. **Stage 1 (Explicit `group:*` Built-In Tool Denylist + `toolSearch: false`)**: Disables 100% of OpenClaw's built-in tools (`group:openclaw`, `group:plugins`, `group:fs`, etc.) and `toolSearch` / `codeMode` **without** using wildcard `"*"` or `toolsAllow: []`. When SillyTavern sends plain text, `hasTools: false` (0 tools sent upstream); **when SillyTavern sends its own client `tools` / `tool_choice` (such as anti-truncation function-calling presets), they pass through 100% intact and return native OpenAI `tool_calls` SSE chunks!**
2. **Stage 2 (`before_model_request`)**: Intercepts the final upstream payload across **Google Interactions API** (`/v1beta/interactions:createPerUserQuota` used by Google AI Ultra OAuth subscriptions: `input` + `system_instruction`), `google-generative-ai` / Vertex (`contents` + `systemInstruction`), OpenAI Chat Completions / Responses API, and Anthropic Messages (preserving Claude Code OAuth headers):
   - **0-Byte Base Overhead**: Strips `<!-- openclaw:attempt:STABLE/DYNAMIC -->` cache boundary comments and extracts *only* SillyTavern's own `system` / `developer` prompts from `## Conversation Context` into `system_instruction` / `systemInstruction` (deleting the field completely when SillyTavern sends none).
   - **Temporal & Sentinel Metadata Purge**: Strips trailing `OpenClaw runtime context: ... End OpenClaw runtime context.` temporal date steps, `⟦openclaw:ctx⟧` JSON metadata blocks, `<active_memory_plugin>` blocks, and envelope timestamps.
   - **Native Multi-Turn Unfolding**: Unfolds OpenClaw's packed `User: / Assistant:` string back into strictly alternating native `{ type: "user_input" | "model_output", content }` steps (or Gemini `contents` turns), automatically handling SillyTavern cards that begin with an `assistant` greeting.

---

## Quick Start (Method A: One-Click Portable Kit — Recommended)

No pre-installed Node.js or global CLI required! If your system does not have a compatible Node.js (`>=24.16.0 <25 || >=26.1.0`), the bootstrapper automatically downloads and SHA-256 verifies portable Node.js `v24.23.0` into `./runtime/node` without touching your global environment.

### 1. Run the Setup Wizard

- **Windows**: Extract or clone this folder and double-click **`setup.cmd`**
- **macOS / Linux**:
  ```bash
  chmod +x setup.sh && ./setup.sh
  ```

The wizard supports **English / 日本語 / 简体中文**, verifies the official Node.js `SHASUMS256.txt` SHA-256 checksum when downloading a portable runtime, auto-detects local HTTP proxies (such as Clash `7890`, v2rayN HTTP `10809`, or `"none"` for direct connection), installs the exact verified `openclaw@2026.12.1` release locally into `./app` (pass `--latest` if you explicitly want bleeding-edge), and generates `./state/openclaw.json` (`0600` permissions on POSIX; never upload `./state` to cloud sync or public repos) with a unique cryptographically random local API token (`st-oc-...`) plus four launcher scripts.

### 2. Sign In with Google AI Ultra

- **Windows**: Double-click **`1_Login_Google_Ultra.cmd`**
- **macOS / Linux**: Run **`./1_login_google_ultra.sh`**

Sign in with your Google account subscribed to **Google AI Ultra** in the browser window that opens.
> ⚠️ **Account Rotation & Risk-Control Warning**: Although OpenClaw technically supports adding multiple Google accounts for profile rotation, **multi-account rotation is NOT recommended**—switching or rotating multiple accounts on the same machine/IP may trigger upstream Google risk-control checks or rate/account restrictions. Stick to a single personal account for safe daily use, and keep the default `127.0.0.1` (`loopback`) local binding strictly for personal self-use—never expose the gateway to the public internet or share a single account's quota across multiple users. *(Also note: OAuth tokens are DPoP hardware-bound to your machine; do not copy `./state` across different PCs—sign in directly on each machine.)*

### 3. Start the Gateway & Connect SillyTavern

1. Start the local gateway (**Windows**: double-click **`2_Start_ST_Gateway.cmd`** | **macOS/Linux**: **`./2_start_st_gateway.sh`**). Simply close the window when done—zero background daemons remain!
2. In **SillyTavern**, open **API Connections** (plug icon) and set:
   - **API**: `Chat Completion`
   - **Chat Completion Source**: `Custom (OpenAI-compatible)`
   - **Custom Endpoint (Base URL)**: `http://127.0.0.1:18789/v1`
   - **Custom API Key**: Copy the `st-oc-...` key printed by the setup wizard or gateway startup banner *(local installations upgraded from earlier versions keep their existing key)*
3. Click **Connect** and select any pre-configured model + thinking tier directly from SillyTavern's **Available Models** dropdown!
   *(Note on `3_Open_Control_UI`: Method A's standalone portable kit strips all built-in OpenClaw tools for true 0-byte SillyTavern overhead, so the Control UI dashboard is intended solely for checking gateway/quota/model status—its sidebar setup assistant not invoking internal tools is expected by design. If you want a full-featured daily assistant alongside SillyTavern, use Method B below.)*

---

## Pre-Configured Model & Thinking Dropdown Tiers

Google AI Ultra provides a **dedicated monthly token quota pool** in OpenClaw (shared across all plan models below with cache-hit discounts, resetting on a monthly cycle, and completely separate from your Antigravity / AI Studio quotas; once the monthly pool is exhausted, wait for the monthly refresh or attach a Gemini API key):

| Model Family | SillyTavern Dropdown ID | Underlying Model | Thinking Level | Recommended Use |
| :--- | :--- | :--- | :--- | :--- |
| **Carbon** | `openclaw/st-gemini-4-carbon-high` | `google/gemini-4-carbon` | `high` | Deep plot & complex long-form RP |
| **Carbon** | `openclaw/st-gemini-4-carbon-medium` | `google/gemini-4-carbon` | `medium` | **Sweet Spot**: Best balance of prose & speed |
| **Carbon** | `openclaw/st-gemini-4-carbon-adaptive` | `google/gemini-4-carbon` | `adaptive` | Dynamic adaptive thinking budget |
| **Carbon** | `openclaw/st-gemini-4-carbon-low` | `google/gemini-4-carbon` | `low` | Fast casual chat |
| **Carbon** | `openclaw/st-gemini-4-carbon-off` | `google/gemini-4-carbon` | `off` | Thinking off / preset-managed CoT |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-high` | `google/gemini-4-hydrogen` | `high` | Fast everyday flagship (High) |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-medium` | `google/gemini-4-hydrogen` | `medium` | Fast everyday flagship (Medium) |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-low` | `google/gemini-4-hydrogen` | `low` | Fast everyday flagship (Low) |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-off` | `google/gemini-4-hydrogen` | `off` | Fast everyday flagship (Off) |
| **Neon** | `openclaw/st-gemini-4-neon-high` | `google/gemini-4-neon` | `high` | Balanced reasoning & tool-calling RP (High) |
| **Neon** | `openclaw/st-gemini-4-neon-medium` | `google/gemini-4-neon` | `medium` | Balanced reasoning & tool-calling RP (Medium) |
| **Neon** | `openclaw/st-gemini-4-neon-low` | `google/gemini-4-neon` | `low` | Balanced reasoning & tool-calling RP (Low) |
| **Neon** | `openclaw/st-gemini-4-neon-off` | `google/gemini-4-neon` | `off` | Balanced reasoning & tool-calling RP (Off) |
| **Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-medium` | `google/gemini-3.5-flash-lite` | `medium` | Low-quota summaries, worldbook tables & memory |
| **Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-off` | `google/gemini-3.5-flash-lite` | `off` | Instant lightweight auxiliary tasks |

---

## Method B: Manual Plugin Install (For Existing OpenClaw Users)

If you already run a global `openclaw` installation:

1. Copy `./plugins/st-ultra-pure` to any permanent directory on your machine, and create an empty folder for `workspace-empty`.
2. Merge [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) into your `openclaw.json` (updating `/ABSOLUTE/PATH/TO/...` placeholders to your actual paths). All `tools.deny` rules (including explicit `tool_search` / `tool_describe` / `dispatch_action` blocks), `contextInjection: "never"`, and empty `workspace` bindings in the snippet are **scoped per `st-*` agent** (with `interceptAllOpenAiRequests: false`), so your existing `main` personal assistant keeps 100% of its built-in tools, memory, and `SOUL.md` persona untouched! *(Tip: `toolSearch` is only supported under top-level `tools` in OpenClaw's schema; if your `main` assistant does not rely on dynamic tool search either, you may optionally also add `"tools": { "toolSearch": false }` at the top level as a double safeguard.)*
3. Verify with `openclaw config validate` and restart your Gateway.

---

## Preset Compatibility & Edge-Case Notes

When pairing `st-ultra-pure` with complex SillyTavern presets, worldbooks, or tool-calling workflows, keep the following five architectural details in mind:

1. **`## Runtime` & `### Message Context` Tail Stripping + Fail-Safe Card Protection (`v1.0.4+`)**:
   - OpenClaw appends its own runtime metadata (`## Runtime` and `### Message Context`) to the end of the system prompt. `extractPureTavernSystemPrompt` matches OpenClaw's multi-line machine signatures (`Reasoning=...` / `Runtime: agent=...` / `openclaw.inbound_meta`) at the tail rather than naive heading strings—so custom worldbooks containing regular `## Runtime` or `### Message Context` headings are preserved intact. Furthermore, if a future OpenClaw release ever renames `## Conversation Context`, `v1.0.4+` falls back to stripping known OpenClaw preamble blocks while **preserving all remaining user prompt text intact** so character cards are never silently wiped.
2. **Column-0 `User: ` / `Assistant: ` Turn Splitting & Custom `firstTurnPlaceholder` (`v1.0.4+`)**:
   - Because OpenClaw's `/v1/chat/completions` ingress flattens prior conversation history into plain text (`[Chat messages since your last reply - for context]`), `parsePackedHistoryTurns` reconstructs native Gemini multi-turn `contents` by matching column-0 `User: `, `Assistant: `, or `Tool: ` prefixes **followed by a space** (`v1.0.4+` ignores bare YAML keys like `User:` without a trailing space, and keeps `[Current message - respond to this]` at the tail as a single unsplit turn).
   - Normal prose, YAML status blocks, and CJK dialogue are unaffected; if an **earlier historical message** contains a line starting at column 0 with English `User: ` or `Assistant: ` (with a space), it will split into a new turn (set `"unfoldMultiTurnHistory": false` if undesired). When a chat starts with an `assistant` greeting, you can also customize the synthetic leading user turn via `"firstTurnPlaceholder"` (default `"[Start]"`, e.g. `"[开始]"`).
3. **Client Tool Passthrough vs. Historical `Tool:` Turn Folding**:
   - When using SillyTavern **anti-truncation tool-calling presets**, status-bar tools, or structured CoT tools, `origPayload.tools` and `toolConfig` pass through 100% natively on the active turn and stream standard OpenAI `tool_calls` SSE chunks back to SillyTavern.
   - Historical `Tool:` messages from *previous* turns are intentionally folded into `[Tool:...]` user text blocks rather than Gemini native `functionResponse` objects. This works seamlessly for anti-truncation, status-bar, and CoT presets while **preventing HTTP `400 INVALID_ARGUMENT` errors** caused by Gemini 4's strict `functionCall` / `thoughtSignature` / `functionResponse` pairing validation. Only multi-step autonomous agent extensions that strictly require native historical `functionResponse` replay would notice this difference.
4. **`interceptAllOpenAiRequests` Scope & `@D 0` Depth Injection Tip**:
   - In **Method A (Standalone Portable Kit)**, `interceptAllOpenAiRequests` defaults to `true` so every `/v1/chat/completions` request is purified even if you select the default `openclaw` model ID in SillyTavern.
   - If you share a **single global OpenClaw Gateway (Method B)** with non-roleplay coding clients or personal assistants on `/v1/chat/completions`, set `"interceptAllOpenAiRequests": false` in `plugins.entries.st-ultra-pure.config` (already the default in [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json)) so zero-base stripping applies **exclusively** to `st-*` model IDs!
   - *`@D 0` & Pseudo-Prefill Tip*: OpenClaw's `/v1/chat/completions` ingress hoists all `system` / `developer` messages into top-level `systemInstruction` and anchors the conversation end on the final `user` (or `tool`) message. For in-chat `@D 0` director/status prompts that rely on strong tail recency bias, set their SillyTavern injection role to **`User`**; and if your preset uses an `assistant` pseudo-prefill near the end, keep a lightweight trailing `user` entry right after it.
5. **Long-Context Tool-Call Timeout, Zero-Leak SSE Keep-Alive & Atomic Setup Hardening (`v1.0.12–v1.0.13`)**:
   - OpenClaw enforces a 120s default cloud LLM first-event/idle timeout and buffers `tool_calls` before emitting OpenAI SSE chunks. `v1.0.12+` sets `models.providers.google.timeoutSeconds: 1800` (30 min) natively in generated configs/snippets and enables idle `: keep-alive` SSE comments every `15` seconds (`sseKeepAliveSeconds`, set `0` to disable) while clearing socket idle timeouts on `text/event-stream` responses.
   - `v1.0.13` further hardens SSE timer lifecycle cleanup across `res.end()`, client disconnects (`req.aborted` / `AbortSignal`), socket teardown, and dynamic disable/uninstall (`0` leaked timers), tightens envelope weekday timestamp matching (`Mon`–`Sun`) so RP log headers like `[Day 2077-10-23 09:42]` are preserved, protects `thoughtSignature` parts during Gemini/Interactions turn merging, supports multimodal adjacent-turn merging in Anthropic `/v1/messages`, and upgrades installer writes (`openclaw.json`, launchers) to atomic temp-file replacement with non-interactive version preservation and curl connect-timeout/retry guards.

---

## Running Tests

```bash
npm test
```

## License

Released under the [MIT License](./LICENSE).
