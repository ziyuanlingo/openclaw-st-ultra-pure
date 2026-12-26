# 🎀 openclaw-st-ultra-pure

[English](./README.md) | [简体中文](./README.zh-CN.md) | **日本語**

**SillyTavern 向け OpenClaw（Google AI Ultra プラン対応）ゼロオーバーヘッド透過プロキシプラグイン＆ワンクリック構築キット**

[![Version](https://img.shields.io/badge/Version-v1.0.13-ec6aa0.svg)](https://github.com/ziyuanlingo/openclaw-st-ultra-pure/releases/tag/v1.0.13)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![OpenClaw](https://img.shields.io/badge/OpenClaw-2026.12%2B-00b894.svg)](https://docs.openclaw.ai/providers/google-ai-ultra-plan)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-brightgreen.svg)](./plugins/st-ultra-pure/index.mjs)

---

## 開発の背景と解決する課題

OpenClaw は **Google AI Ultra** サブスクリプションアカウントでの直接 OAuth ログイン（`openclaw models auth login --provider google`）に公式対応しており、追加の API 従量課金なしで専用の**月次共有トークンクォータプール**（月単位で更新・キャッシュヒット割引あり、Antigravity や Google AI Studio／Gemini アプリの利用枠とは完全に独立して消費されない専用枠。`gemini-4-carbon`・`gemini-4-hydrogen`・`gemini-4-neon`・`gemini-3.5-flash-lite` の全モデルが `1M` コンテキスト・最大 `65K` 出力に対応）を利用でき、さらに OpenAI 互換の `/v1/chat/completions` エンドポイントも標準搭載しています。

しかし、初期状態の OpenClaw Gateway にそのまま **SillyTavern** を接続してロールプレイ（RP）を行うと、**4つの深刻な内部ボトルネック**が発生します：

1. **約 14,000〜16,000 トークンの巨大な内蔵プロンプト肥大化**：最初の一言を送る前から、数十個のビルトインツール定義（10,000+ トークン）と約 7,600 文字の固定システムベース（`You are a personal assistant...`、`Execution Bias`、`Care`、`Workspace`、`Runtime`、`### Message Context`、`Model:`）が強制注入されます。また、旧設定の `systemPromptOverride` は廃止されており、`openclaw doctor` でエラーとなります。
2. **隠しメタツール `toolSearch` の混入（約 2,500+ 文字）**：`tools.deny: ["*"]` を設定しても、OpenClaw `2026.12+` では `toolSearch` と `codeMode` を明示的に無効化しない限り、`dispatch_action`・`tool_describe`・`tool_search` の3つのツールが自動的に送信されてしまいます。
3. **`contents[0]` に挿入される隠しタイムスタンプブロック `⟦openclaw:ctx⟧`**：毎ターンのユーザーメッセージ直前に、現在の日時を含む `Conversation info: ⟦openclaw:ctx⟧` という隠し JSON `user` メッセージが自動挿入されるため、トークンを浪費するだけでなく、ファンタジーや時代劇カードの没入感（時代設定）を壊してしまいます。
4. **マルチターン履歴の単一テキスト圧縮**：SillyTavern が送信した複数ターンの `[user, assistant, ...]` 履歴が、ネイティブな Gemini マルチターン配列ではなく 1つの文字列（`[Chat messages since your last reply - for context]`）に平坦化されてしまいます。

**`openclaw-st-ultra-pure`** は、OpenClaw 公式サポートのプラグインフックを用いてこれら 4つの問題を完全に解決し（`openclaw config validate`・`openclaw doctor` 完全適合）、Windows / macOS / Linux 対応の**日・英・中 3言語ワンクリックポータブル構築ウィザード**を提供します。

---

## `st-ultra-pure` の仕組み（完全 0 バイトのベース透過）

1. **第1段階（明示的 `group:*` 内蔵ツール除外 ＋ `toolSearch: false` ・SillyTavern 側ツール呼び出し／切断対策に100%対応）**：クライアント側のツールまでブロックしてしまうワイルドカード `"*"` や `toolsAllow: []` を避け、OpenClaw の全13内蔵ツールグループのみを精密に無効化します。通常の会話では上流へのツール送信は **完全ゼロ（`hasTools: false`）** となり、**SillyTavern 側で「ツール呼び出しによる切断対策（Function Calling プリセット）」や拡張機能の `tools` / `tool_choice` を使用した場合は 100% そのまま Gemini へ透過され、`tool_calls` として正常に返却されます！**
2. **第2段階（`before_model_request` 最終リクエスト書き換え）**：Google AI Ultra サブスクリプション標準の **Google Interactions API**（`/v1beta/interactions:createPerUserQuota`：`input` + `system_instruction`）、`google-generative-ai` / Vertex（`contents` + `systemInstruction`）、OpenAI Chat / Responses API、および Anthropic Messages（Claude Code OAuth ヘッダー完全保持）の全トランスポートに対応し、送信直前のペイロードを精密にクレンジングします：
   - **ベースプロンプト 0 バイト残留**：`<!-- openclaw:attempt:STABLE/DYNAMIC -->` キャッシュ境界コメントと OpenClaw 固有の 7,000+ 文字を **100% 除去**し、`## Conversation Context` 内の SillyTavern 自身のプロンプトのみを抽出します（`system` 未送信時は `system_instruction` 自体を削除し、完全な 0 バイト透過を実現）。
   - **隠し日時ブロック `OpenClaw runtime context` ＆ `⟦openclaw:ctx⟧` の完全除去**：末尾に自動追加される `OpenClaw runtime context: ... End OpenClaw runtime context.` 日時ステップや `⟦openclaw:ctx⟧` JSON、タイムスタンプ接頭辞をすべて削除します。
   - **ネイティブ・マルチターン履歴の復元**：平坦化された `User: / Assistant:` 文字列を、Interactions API ネイティブの `{ type: "user_input" | "model_output", content }`（または Gemini `contents`）交互配列へ再展開します（`assistant` の挨拶から始まるキャラカードにも自動対応）。

---

## クイックスタート（方法 A：ワンクリックポータブル導入 — 推奨）

Node.js が未インストール、または非対応バージョンでも心配ありません！システムに互換 Node.js（`>=24.16.0 <25 || >=26.1.0`）が見つからない場合、ブートストラップが自動的にポータブル版 `Node v24.23.0` を SHA-256 検証付きで `./runtime/node` にダウンロードし、PC のグローバル環境を一切汚さずに構築します。

### ステップ 1：セットアップウィザードの実行

- **Windows**：フォルダを展開（または `git clone`）し、**`setup.cmd`** をダブルクリック
- **macOS / Linux**：
  ```bash
  chmod +x setup.sh && ./setup.sh
  ```

ウィザードは **日本語 / English / 简体中文** に対応しており、ポータブル Node.js 取得時の公式 `SHASUMS256.txt` SHA-256 検証、ローカル HTTP プロキシ（Clash `7890`・v2rayN HTTP `10809` など、不要な場合は `none` で直接接続）の自動検出、`./app` への検証済み固定バージョン `openclaw@2026.12.1` インストール（最新開発版を追う場合は `--latest`）、ランダムなローカル API キー（`st-oc-...`）を含む `./state/openclaw.json`（POSIX 権限 `0600` 保護・クラウド同期や公開リポジトリには含めないでください）および 4つの起動スクリプトの生成を自動で行います。

### ステップ 2：Google AI Ultra アカウントでログイン

- **Windows**：**`1_Login_Google_Ultra.cmd`** をダブルクリック
- **macOS / Linux**：**`./1_login_google_ultra.sh`** を実行

自動で開くブラウザから、**Google AI Ultra** を契約している Google アカウントでログインして認可します。
> ⚠️ **アカウントローテーション（複数アカウント切り替え）に関するリスク警告**：OpenClaw は仕様上複数の Google アカウントを追加・ローテーションする機能を備えていますが、**複数アカウントのローテーション運用は推奨しません**。同一端末・同一 IP から複数アカウントを頻繁に切り替えると、Google 側の不正検知（風控／リスク制御）や利用制限を誘発する恐れがあるため、**個人の単一アカウントに固定して利用すること**を強く推奨します。また、既定の `127.0.0.1`（`loopback`）ローカルバインドのまま個人利用に留め、外部ネットワークへの公開や複数人での単一アカウント枠の共有は絶対に行わないでください。（※ また、OAuth トークンは PC 固有の DPoP ハードウェア鍵に紐づくため、`./state` フォルダを別 PC へコピーせず、各 PC でログインしてください。）

### ステップ 3：Gateway を起動して SillyTavern から接続

1. ローカルプロキシを起動します（**Windows**：**`2_Start_ST_Gateway.cmd`** をダブルクリック ｜ **macOS/Linux**：**`./2_start_st_gateway.sh`**）。使い終わったらウィンドウを閉じるだけで完全終了し、バックグラウンドに常駐しません！
2. **SillyTavern** 上部の **API接続（プラグアイコン）** を開き、以下を設定します：
   - **API**：`Chat Completion`
   - **Chat Completion Source**：`Custom (OpenAI-compatible)`
   - **Custom Endpoint (Base URL)**：`http://127.0.0.1:18789/v1`
   - **Custom API Key**：ウィザード完了時または Gateway 起動ウィンドウに表示される `st-oc-...` キーを入力（※旧バージョンから更新した場合は既存キーがそのまま維持されます）
3. **Connect** をクリックすると、モデル選択プルダウンから以下の思考レベル別モデルをワンクリックで切り替えられます！
   （※ `3_Open_Control_UI` について：方法 A のポータブル版は SillyTavern の完全 0 ベース化のため全内蔵ツールを無効化しており、Control UI は Gateway／モデル状態の確認専用です。サイドバーの設定アシスタントが内部ツールを呼び出さないのは仕様通りの正常動作です。完全な内蔵ツールや `SOUL.md` を持つ日常用アシスタントと併用したい場合は、以下の方法 B をご利用ください。）

---

## プリセット済みモデル＆思考レベル一覧

Google AI Ultra プランでは、OpenClaw 専用の**月次共有トークンクォータプール**が提供されます（以下の全プラン対象モデルで同一の月次枠を共有し、キャッシュヒット割引が適用されます。Antigravity／AI Studio の枠とは完全に独立しており、月次枠を使い切った場合は次回の月次更新を待つか Gemini API キーを併用できます）：

| モデル系列 | SillyTavern モデル名 | 実モデル ID | 思考レベル | おすすめ用途 |
| :--- | :--- | :--- | :--- | :--- |
| **Carbon** | `openclaw/st-gemini-4-carbon-high` | `google/gemini-4-carbon` | `high` | 重厚なストーリー展開・長文 RP |
| **Carbon** | `openclaw/st-gemini-4-carbon-medium` | `google/gemini-4-carbon` | `medium` | **一番おすすめ**：表現力と速度の最適バランス |
| **Carbon** | `openclaw/st-gemini-4-carbon-adaptive` | `google/gemini-4-carbon` | `adaptive` | 動的アダプティブ思考 |
| **Carbon** | `openclaw/st-gemini-4-carbon-low` | `google/gemini-4-carbon` | `low` | 軽快な日常会話 |
| **Carbon** | `openclaw/st-gemini-4-carbon-off` | `google/gemini-4-carbon` | `off` | 思考オフ／プリセット側 CoT 制御用 |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-high` | `google/gemini-4-hydrogen` | `high` | 高速デイリー主力モデル（High） |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-medium` | `google/gemini-4-hydrogen` | `medium` | 高速デイリー主力モデル（Medium） |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-low` | `google/gemini-4-hydrogen` | `low` | 高速デイリー主力モデル（Low） |
| **Hydrogen** | `openclaw/st-gemini-4-hydrogen-off` | `google/gemini-4-hydrogen` | `off` | 高速デイリー主力モデル（Off） |
| **Neon** | `openclaw/st-gemini-4-neon-high` | `google/gemini-4-neon` | `high` | バランス推論＆ツール呼び出し（High） |
| **Neon** | `openclaw/st-gemini-4-neon-medium` | `google/gemini-4-neon` | `medium` | バランス推論＆ツール呼び出し（Medium） |
| **Neon** | `openclaw/st-gemini-4-neon-low` | `google/gemini-4-neon` | `low` | バランス推論＆ツール呼び出し（Low） |
| **Neon** | `openclaw/st-gemini-4-neon-off` | `google/gemini-4-neon` | `off` | バランス推論＆ツール呼び出し（Off） |
| **Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-medium` | `google/gemini-3.5-flash-lite` | `medium` | クォータ節約用の要約・ステータス表更新 |
| **Flash-Lite** | `openclaw/st-gemini-3-5-flash-lite-off` | `google/gemini-3.5-flash-lite` | `off` | クォータ節約用の高速補助タスク |

---

## 方法 B：既存の OpenClaw 環境への手動プラグイン導入

すでにグローバルの `openclaw` を運用している場合：

1. 本リポジトリの `./plugins/st-ultra-pure` フォルダを任意の固定パスへコピーし、空フォルダ `workspace-empty` を作成します。
2. [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) の設定を既存の `openclaw.json` にマージします（`/ABSOLUTE/PATH/TO/...` を実際の絶対パスに変更してください）。このテンプレートでは `tools.deny`（`tool_search` / `tool_describe` / `dispatch_action` の個別指定を含む）・`contextInjection: "never"`・空の `workspace` がすべて **各 `st-*` エージェント単位にスコープ隔離**（`interceptAllOpenAiRequests: false`）されているため、既存の `main` アシスタントの内蔵ツールや `SOUL.md`・メモリ機能を一切損ないません！（※補足：OpenClaw のスキーマ仕様上 `toolSearch` はトップレベルの `tools` 直下にのみ記述可能です。`main` アシスタントでも動的ツール検索を使用しない場合は、トップレベルに `"tools": { "toolSearch": false }` を併用すると二重の保護になります。）
3. `openclaw config validate` で検証後、Gateway を再起動すれば適用完了です。

---

## 複雑なプリセット利用時の互換性と注意事項

複雑な SillyTavern プリセット・ワールドインフォ（世界書）・ツール呼び出し（切断対策など）と併用する際は、以下の 5 つの仕様・境界条件にご留意ください：

1. **`## Runtime` / `### Message Context` 末尾除去とキャラカード消失防止（Fail-Safe `v1.0.4+`）**：
   - `extractPureTavernSystemPrompt` は単なる見出し文字列ではなく OpenClaw 固有の機械署名（`Reasoning=...` / `Runtime: agent=...` / `openclaw.inbound_meta`）の最終一致箇所のみを切り落とすため、ワールドインフォやプリセット内に通常の `## Runtime` 見出しがあっても誤切断されません。さらに `v1.0.4+` では、万が一将来の OpenClaw アップデートで `## Conversation Context` 見出し名が変更された場合でも、既知の内蔵ベースのみを剥がして**残りのキャラカード・世界書テキストを 100% 保護する Fail-Safe 機構**を備えています。
2. **過去ログ内の行頭 `User: ` / `Assistant: ` 分割と `firstTurnPlaceholder` 設定（`v1.0.4+`）**：
   - `parsePackedHistoryTurns` は過去履歴セクション内の行頭 `User: `・`Assistant: `・`Tool: `（**コロンの直後に半角スペースがある行のみ**）を検出してマルチターン配列へ復元します。そのため、YAML ステータス欄の `User:`（スペースなし）や末尾の最新ターン `[Current message - respond to this]` が誤分割されることはありません。
   - **過去ターンの本文行頭** が英語の `User: `（スペース付き）で始まる場合のみ新ターンとして分割されます（無効化したい場合は `"unfoldMultiTurnHistory": false`）。また、`assistant` の挨拶から始まるカードで先頭に自動挿入されるプレースホルダーは `"firstTurnPlaceholder"`（既定値 `"[Start]"`）で自由に変更可能です。
3. **ツール呼び出しプリセットの単一ターン透過と過去 `Tool:` 履歴の扱い**：
   - SillyTavern 側で「ツール呼び出しによる切断対策」やステータス欄・思考補助ツールを有効にした場合、現在ターンの `origPayload.tools` と `toolConfig` は 100% そのまま透過され、ネイティブのストリーミング `tool_calls` が返却されます。
   - 一方、過去ターンの古い `Tool:` メッセージは `[Tool:...]` プレフィックス付きの `user` テキストブロックへ変換され、Gemini 4 の厳格な関数呼び出し／`thoughtSignature` ペアリング検証による HTTP `400` エラーを自動的に回避します。
4. **`interceptAllOpenAiRequests` の適用範囲と `@D 0` 注入ロールのコツ**：
   - **方法 A（専用ポータブルキット）** では `interceptAllOpenAiRequests` が既定で `true`、**方法 B（既存 OpenClaw 共用環境）** の [`examples/openclaw.st-snippet.json`](./examples/openclaw.st-snippet.json) では `st-*` のみを対象とするよう `false` に設定されています。
   - *`@D 0` と疑似 Prefill の補足*：OpenClaw の `/v1/chat/completions` 入口はすべての `system` / `developer` メッセージを最上部の `systemInstruction` に集約し、最後の `user`（または `tool`）メッセージを末尾アンカーとします。末尾の近接効果（Recency Bias）を効かせたい `@D 0` 指示は SillyTavern 側の注入ロールを **`User`** に設定し、末尾で `assistant` 疑似 Prefill を使う場合は直後に極小の `user` エントリを置いてください。
5. **長文コンテキスト＋ツール呼び出しタイムアウト対策・ゼロリーク SSE Keep-Alive ＆アトミック導入強化（`v1.0.12–v1.0.13`）**：
   - OpenClaw は既定でクラウド LLM に `120s` の初回イベント／アイドルタイムアウトを適用し、`tool_calls` 完了まで SSE チャンクをバッファリングします。`v1.0.12+` では生成設定とスニペットに `models.providers.google.timeoutSeconds: 1800`（30分）を既定で設定し、プラグイン側で待機中の `text/event-stream` 応答へ `15` 秒ごとに `: keep-alive` コメントを送出（`sseKeepAliveSeconds` で変更可能、`0` で無効化）しつつソケットアイドルタイムアウトを解除します。
   - `v1.0.13` ではさらに、`res.end()`・クライアント切断（`req.aborted` / `AbortSignal`）・ソケット破棄・動的無効化／アンインストール時の 100% ゼロリークなタイマー即時回収、RP ログ見出し（`[Day 2077-10-23 09:42]` 等）を誤除去しない厳格な曜日限定タイムスタンプ検出、Gemini / Interactions 統合時の `thoughtSignature` 保護、Anthropic マルチモーダル隣接マージ、ならびに設定・起動スクリプトのアトミック書き換えとダウンロード接続タイムアウト／リトライ保護を強化しました。

---

## テストの実行

```bash
npm test
```

## ライセンス

[MIT License](./LICENSE) のもとで公開されています。
