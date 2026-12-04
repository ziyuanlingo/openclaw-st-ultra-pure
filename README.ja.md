# 🎀 openclaw-st-ultra-pure

[English](./README.md) | [简体中文](./README.zh-CN.md) | **日本語**

**SillyTavern 向け OpenClaw（Google AI Ultra プラン対応）ゼロオーバーヘッド透過プロキシプラグイン＆ワンクリック構築キット**

[![Version](https://img.shields.io/badge/Version-v1.0.8-ec6aa0.svg)](https://github.com/ziyuanlingo/openclaw-st-ultra-pure/releases/tag/v1.0.8)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![OpenClaw](https://img.shields.io/badge/OpenClaw-2026.12.1-00b894.svg)](https://docs.openclaw.ai/providers/google-ai-ultra-plan)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg)](./plugins/st-ultra-pure/index.mjs)

---

## 開発の背景と解決する課題

OpenClaw は **Google AI Ultra** サブスクリプションアカウントでの直接 OAuth ログイン（`openclaw models auth login --provider google`）に公式対応しており、追加の API 従量課金なしで **4つの独立した日次クォータプール**（`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-4-neon`、`gemini-3.5-flash-lite`／いずれも `1M` コンテキスト・最大 `65K` 出力）を利用でき、さらに OpenAI 互換の `/v1/chat/completions` エンドポイントも標準搭載しています。

しかし、初期状態の OpenClaw Gateway にそのまま **SillyTavern** を接続してロールプレイ（RP）を行うと、**4つの深刻な内部ボトルネック**が発生します：

1. **約 14,000〜16,000 トークンの巨大な内蔵プロンプト肥大化**：最初の一言を送る前から、数十個のビルトインツール定義（10,000+ トークン）と約 7,600 文字の固定システムベース（`You are a personal assistant...`、`Execution Bias`、`Care`、`Workspace`、`Runtime`、`### Message Context`、`Model:`）が強制注入されます。また、旧設定の `systemPromptOverride` は廃止されており、`openclaw doctor` でエラーとなります。
2. **隠しメタツール `toolSearch` の混入（約 2,500+ 文字）**：`tools.deny: ["*"]` を設定しても、OpenClaw `2026.12+` では `toolSearch` と `codeMode` を明示的に無効化しない限り、`dispatch_action`・`tool_describe`・`tool_search` の3つのツールが自動的に送信されてしまいます。
3. **隠しタイムスタンプ `⟦openclaw:ctx⟧` と末尾 `input[1]` / `contents[1]` ランタイム日時封筒**：毎ターンのメッセージに現在日時を含む `Conversation info: ⟦openclaw:ctx⟧` JSON ブロックや末尾の `input[1]` / `contents[1]` `OpenClaw runtime context:`（`## Temporal Context` / `Current date`）ステップが自動挿入されるため、トークンを浪費してファンタジーや時代劇カードの没入感を壊すだけでなく、先に除去しないとマルチターン展開の妨げになります。
4. **マルチターン履歴の単一テキスト圧縮**：SillyTavern が送信した複数ターンの `[user, assistant, ...]` 履歴が、ネイティブな Google Interactions `input` ステップや Gemini `contents` マルチターン配列ではなく 1つの文字列（`[Chat messages since your last reply - for context]`）に平坦化されてしまいます。

**`openclaw-st-ultra-pure`** は、OpenClaw 公式サポートの `before_model_request` プラグインフックと明示的ツールグループ除外ポリシーを用いてこれら 4つの問題を完全に解決し（`openclaw config validate`・`openclaw doctor` 完全適合）、Windows / macOS / Linux 対応の**日・英・中 3言語ワンクリックポータブル構築ウィザード**を提供します。

---

## `st-ultra-pure` の仕組み（完全 0 バイトのベース透過）

1. **第1段階（明示的 `group:*` ＆バンドルツール除外 ＋ `toolSearch: false` ・SillyTavern 側ツール呼び出し／切断対策に100%対応）**：クライアント側のツールまでブロックしてしまうワイルドカード `"*"` や `toolsAllow: []` を避け、OpenClaw の全13内蔵 `group:*` ツールグループ・バンドル MCP/LSP ツール（`bundle-mcp`・`bundle-lsp`）・メタ検索ツール（`toolSearch`・`codeMode`・`swarm`・`updatePlan`）のみを精密に無効化します。通常の会話では上流へのツール送信は **完全ゼロ（`hasTools: false`）** となり、**SillyTavern 側で「ツール呼び出しによる切断対策（Function Calling プリセット）」や拡張機能の `tools` / `tool_choice` を使用した場合は 100% そのまま Gemini へ透過され、`tool_calls` として正常に返却されます！**
2. **第2段階（`before_model_request` マルチトランスポート最終書き換え）**：Google AI Ultra サブスクリプション標準の **Google Interactions API**（`/v1beta/interactions`：`input` + `system_instruction`）、**`google-generative-ai` / `google-vertex`**（`contents` + `systemInstruction` / `config.systemInstruction`）、**`openai-compatible` / `anthropic-messages`**（`messages` + `system`）、および **`openai-responses`**（`input` + `instructions`）へ送信される直前のペイロードを精密にクレンジングします：
   - **ベースプロンプト 0 バイト残留**：`<!-- openclaw:attempt:STABLE/DYNAMIC/PERMISSION -->` やキャッシュ／再配置境界マーカーを除去し、最初に出現する `## Conversation Context` / `## Subagent Context` から SillyTavern 自身の `system` / `developer` プロンプトのみを抽出します（`system` 未送信時はフィールド自体を削除し、完全な 0 バイト透過を実現）。
   - **`O(n)` 線形スキャンによる全ランタイム封筒＆`⟦openclaw:ctx⟧` の完全除去**：`OpenClaw runtime context:` や `<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>`・`<active_memory_plugin>` 封筒、区切りなし `RUNTIME_CONTEXT_PROMPT_HEADERS` / `Temporal Context` / `Conversation data` / `Heartbeat outcome` キャリア、Google 3分割ランタイムラッパー、`⟦openclaw:ctx⟧` JSON/コンテキストブロック、配信ヒント、曜日付き外枠タイムスタンプをすべて削除します（本文中の `[2077-10-23 09:42]` のような RP 用ステータス時刻はそのまま保持）。
   - **3フェーズ・マルチターン復元、空白テキストブロック完全排除＆ゼロコピーメディア保持**：末尾の `input[1]` / `contents[1]` ランタイムキャリアを先に除去した上で、平坦化された `User: / Assistant:` 文字列を `{ type: "user_input" | "model_output", content }` ステップまたは Gemini `{ role: "user" | "model", parts }` 交互配列へ再展開します（Google Interactions の HTTP `400` 原因となる空白 `{ type: "text" }` を完全排除し、`assistant` の挨拶開始（`[Start]`）や末尾 `model` ガード（`[Continue]`）、`[テキスト, 画像, テキスト]` の順序、画像・動画スロット `videoSlots` の `===` オブジェクト参照をディープコピーなしで保持）。

---

## クイックスタート（方法 A：ワンクリックポータブル導入 — 推奨）

Node.js が未インストール、または非対応バージョンでも心配ありません！OpenClaw `2026.12.1` は Node.js `>=24.16.0 <25 || >=26.1.0` を必要とします（Node `25.x` および `26.0.x` は `nodejs/node#61954` の `node:sqlite` 不具合により上流で除外されています）。互換 Node.js が見つからない場合、ブートストラップが自動的にポータブル版 `Node v24.23.0` を SHA-256 検証付きで `./runtime/node` にダウンロードし、PC のグローバル環境を一切汚さずに構築します。

### ステップ 1：セットアップウィザードの実行

- **Windows**：フォルダを展開（または `git clone`）し、**`setup.cmd`** をダブルクリック
- **macOS / Linux**：
  ```bash
  chmod +x setup.sh && ./setup.sh
  ```

ウィザードは **日本語 / English / 简体中文** に対応しており、ポータブル Node.js 取得時の公式 `SHASUMS256.txt` SHA-256 検証、ローカル HTTP/HTTPS プロキシの自動検出（`7890`・`10808`、`host:port`、裸の IPv6 `[::1]:7890`、`user:pass@host:port`、または環境変数のプロキシ設定もクリーンアップして直接接続する `none`）、`./app` への検証済み固定バージョン `openclaw@2026.12.1` インストール（`-y` / `--yes`・`--lang`・`--port`・`--proxy`・`--token`・`--target-dir`・`--skip-install`・`--latest` の `--flag=val` / `--flag val` 指定に対応）、ランダムなローカル API キー（`st-oc-...`）を含む `./state/openclaw.json`（POSIX 権限 `0600` 保護・クラウド同期や公開リポジトリには含めないでください）および 4つの純 ASCII 起動スクリプトの生成を自動で行います。

### ステップ 2：Google AI Ultra アカウントでログイン

- **Windows**：**`1_Login_Google_Ultra.cmd`** をダブルクリック
- **macOS / Linux**：**`./1_login_google_ultra.sh`** を実行

自動で開くブラウザから、**Google AI Ultra** を契約している Google アカウントでログインして認可します。
> ⚠️ **アカウントローテーション（複数アカウント切り替え）に関するリスク警告**：OpenClaw は仕様上複数の Google アカウントを追加・ローテーションする機能を備えていますが、**複数アカウントのローテーション運用は推奨しません**。同一端末・同一 IP から複数アカウントを頻繁に切り替えると、Google 側の不正検知（風控／リスク制御）や利用制限を誘発する恐れがあるため、**個人の単一アカウントに固定して利用すること**を強く推奨します。（※ また、OAuth トークンは PC 固有の DPoP ハードウェア鍵に紐づくため、`./state` フォルダを別 PC へコピーせず、各 PC でログインしてください。）

### ステップ 3：Gateway を起動して SillyTavern から接続

1. ローカルプロキシを起動します（**Windows**：**`2_Start_ST_Gateway.cmd`** をダブルクリック ｜ **macOS/Linux**：**`./2_start_st_gateway.sh`**）。使い終わったらウィンドウを閉じるだけで完全終了し、バックグラウンドに常駐しません！
2. **SillyTavern** 上部の **API接続（プラグアイコン）** を開き、以下を設定します：
   - **API**：`Chat Completion`
   - **Chat Completion Source**：`Custom (OpenAI-compatible)`
   - **Custom Endpoint (Base URL)**：`http://127.0.0.1:18789/v1`
   - **Custom API Key**：ウィザード完了時または Gateway 起動ウィンドウに表示される `st-oc-...` キーを入力（※旧バージョンから更新した場合は既存キーがそのまま維持されます）
3. **Connect** をクリックすると、モデル選択プルダウンから以下の思考レベル別モデルをワンクリックで切り替えられます！

---

## プリセット済みモデル＆思考レベル一覧

Google AI Ultra には **4つの独立した日次クォータプール**（毎日太平洋時間の深夜0時にリセット）があります：

| クォータプール | SillyTavern モデル名 | 実モデル ID | 思考レベル | おすすめ用途 |
| :--- | :--- | :--- | :--- | :--- |
| **プール 1: Carbon** | `openclaw/st-gemini-4-carbon-high` | `google/gemini-4-carbon` | `high` | 重厚なストーリー展開・長文 RP |
| **プール 1: Carbon** | `openclaw/st-gemini-4-carbon-medium` | `google/gemini-4-carbon` | `medium` | **一番おすすめ**：表現力と速度の最適バランス |
| **プール 1: Carbon** | `openclaw/st-gemini-4-carbon-adaptive` | `google/gemini-4-carbon` | `adaptive` | 動的アダプティブ思考 |
| **プール 1: Carbon** | `openclaw/st-gemini-4-carbon-low` | `google/gemini-4-carbon` | `low` | 軽快な日常会話 |
| **プール 1: Carbon** | `openclaw/st-gemini-4-carbon-off` | `google/gemini-4-carbon` | `off` | 思考オフ／プリセット側 CoT 制御用 |
| **プール 2: Hydrogen** | `openclaw/st-gemini-4-hydrogen-high` | `google/gemini-4-hydrogen` | `high` | 第2フラッグシップ枠（High） |
| **プール 2: Hydrogen** | `openclaw/st-gemini-4-hydrogen-medium` | `google/gemini-4-hydrogen` | `medium` | 第2フラッグシップ枠（Medium） |
| **プール 2: Hydrogen** | `openclaw/st-gemini-4-hydrogen-low` | `google/gemini-4-hydrogen` | `low` | 第2フラッグシップ枠（Low） |
| **プール 2: Hydrogen** | `openclaw/st-gemini-4-hydrogen-off` | `google/gemini-4-hydrogen` | `off` | 第2フラッグシップ枠（Off） |
| **プール 3: Neon** | `openclaw/st-gemini-4-neon-high` | `google/gemini-4-neon` | `high` | 第3独立プール（High） |
| **プール 3: Neon** | `openclaw/st-gemini-4-neon-medium` | `google/gemini-4-neon` | `medium` | 第3独立プール（Medium） |
| **プール 3: Neon** | `openclaw/st-gemini-4-neon-low` | `google/gemini-4-neon` | `low` | 第3独立プール（Low） |
| **プール 3: Neon** | `openclaw/st-gemini-4-neon-off` | `google/gemini-4-neon` | `off` | 第3独立プール（Off） |
| **プール 4: Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-medium` | `google/gemini-3.5-flash-lite` | `medium` | 要約・ステータス表更新・軽量枠 |
| **プール 4: Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-off` | `google/gemini-3.5-flash-lite` | `off` | 高速補助タスク |

---

## 方法 B：既存の OpenClaw 環境への手動プラグイン導入

すでにグローバルの `openclaw` を運用している場合：

1. 本リポジトリの `./plugins/st-ultra-pure` フォルダを任意の固定パスへコピーします。
2. [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) の設定を既存の `openclaw.json` にマージします（`plugins.load.paths` を実際の絶対パスに変更してください）。
3. `openclaw config validate` で検証後、Gateway を再起動すれば適用完了です。

### プラグイン設定オプション（`plugins.entries.st-ultra-pure.config`）

| オプション | 型 | 既定値 | 説明 |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | `true` | SillyTavern リクエストのゼロベース透過処理を有効化します。 |
| `interceptAllOpenAiRequests` | `boolean` | `true`（方法 B スニペットでは `false`） | `st-*` エージェントに加え、すべての `/v1/chat/completions` リクエストを対象にします。 |
| `unfoldMultiTurnHistory` | `boolean` | `true` | 平坦化された履歴文字列をネイティブのマルチターン配列へ再展開します。 |
| `firstTurnPlaceholder` | `string` | `"[Start]"` | `assistant` の挨拶から始まるカードで先頭に自動挿入される `user` メッセージ。 |
| `customSystemPrompt` | `string` | `""` | SillyTavern 側で `system` 未送信時に適用する任意のプレフィックス／フォールバック。 |
| `debugDumpLastPayload` | `boolean` | `false` | 直近のリクエスト統計メタデータを `OPENCLAW_STATE_DIR/st-last-payload-summary.json` に出力します。 |

---

## 複雑なプリセット利用時の互換性と注意事項

複雑な SillyTavern プリセット・ワールドインフォ（世界書）・ツール呼び出し（切断対策など）と併用する際は、以下の 4 つの仕様・境界条件にご留意ください：

1. **最短マーカー抽出・`## Runtime` 線形署名除去とキャラカード消失防止（Fail-Safe `v1.0.8`）**：
   - `extractPureTavernSystemPrompt` は常に**最も手前に出現する**ホスト境界見出し（`## Conversation Context` vs `## Subagent Context`）を選択するため、カード内部に同名の見出しが含まれていても先頭テキストが欠損しません。また、末尾の `## Runtime` / `### Message Context` は `O(n)` 線形逆方向スキャンで機械署名（`Reasoning=...` / `Runtime: name=...` / `openclaw.inbound_meta`）のみを除去するため、長大な世界書内の `## Runtime` 見出しも誤切断や ReDoS 遅延なしで保護されます。万が一将来のアップデートで見出し名が変更された場合も Fail-Safe 機構がカード本文を 100% 保持します。
2. **過去ログ内の行頭 `User: ` / `Assistant: ` 分割・`firstTurnPlaceholder`・Gemini 4 末尾ガード（`v1.0.8`）**：
   - `parsePackedHistoryTurns` は過去履歴セクション内の行頭 `User: `・`Assistant: `・`Tool:<id>: `（複合 `call_id|fc_id` を含む、**コロン直後に半角スペースがある行のみ**）を検出して復元します。YAML ステータス欄の `User:`（スペースなし）や末尾の最新ターン `[Current message - respond to this]` が誤分割されることはありません。
   - **過去ターンの本文行頭** が英語の `User: `（スペース付き）で始まる場合のみ新ターンとして分割されます（無効化は `"unfoldMultiTurnHistory": false`）。`assistant` の挨拶開始時は `"firstTurnPlaceholder"`（既定値 `"[Start]"`）を先頭に付与し、末尾が `assistant` ターンまたは空の `User: ` ガードで終わる場合は非空白の `"[Continue]"` を自動補完して Gemini 4 の `HTTP 400 INVALID_ARGUMENT` エラーを防止します。
3. **ツール呼び出しプリセットの単一ターン透過と過去 `Tool:` 履歴の扱い**：
   - SillyTavern 側で「ツール呼び出しによる切断対策」やステータス欄・思考補助ツールを有効にした場合、現在ターンの `origPayload.tools` と `generation_config.tool_choice` / `toolConfig`（および `thought`・`function_call`・`function_result` ステップ）は 100% そのまま透過され、ネイティブのストリーミング `tool_calls` が返却されます。
   - 一方、過去ターンの古い `Tool:` メッセージは `[Tool:...]` プレフィックス付きの `user` テキストブロックへ変換され、Gemini 4 の厳格な関数呼び出し／`thoughtSignature` ペアリング検証による HTTP `400` エラーを自動的に回避します。
4. **`interceptAllOpenAiRequests` の適用範囲と `@D 0` 注入ロールのコツ**：
   - **方法 A（専用ポータブルキット）** では `interceptAllOpenAiRequests` が既定で `true`、**方法 B（既存 OpenClaw 共用環境）** の [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) では `st-*` のみを対象とするよう `false` に設定されています。
   - *`@D 0` と疑似 Prefill の補足*：OpenClaw の `/v1/chat/completions` 入口はすべての `system` / `developer` メッセージを最上部の `system_instruction` / `systemInstruction` に集約し、最後の `user`（または `tool`）メッセージを末尾アンカーとします。末尾の近接効果（Recency Bias）を効かせたい `@D 0` 指示は SillyTavern 側の注入ロールを **`User`** に設定し、末尾で `assistant` 疑似 Prefill を使う場合は直後に極小の `user` エントリを置いてください。

---

## テストの実行

```bash
npm test
```

## ライセンス

[MIT License](./LICENSE) のもとで公開されています。
