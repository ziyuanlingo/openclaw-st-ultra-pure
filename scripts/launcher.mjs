import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SUPPORTED_NODE_RANGE,
  buildSanitizedProxyEnv,
  formatProxyForDisplay,
  isDirectModuleExecution,
  isSupportedNodeVersion,
  normalizeProxyInput,
  normalizeUiLang,
  parseListenPort,
} from './setup.mjs';

const __filename = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(__filename);
const BASE_DIR = path.resolve(SCRIPT_DIR, '..');
const IS_WIN = process.platform === 'win32';

const MESSAGES = {
  en: {
    missingOpenClaw: 'OpenClaw is not installed yet at:',
    missingConfig: 'Gateway configuration file not found:',
    corruptConfig: 'Gateway configuration file is invalid or corrupted:',
    unsupportedNode: `Unsupported Node.js runtime (${process.version}); OpenClaw requires Node.js ${SUPPORTED_NODE_RANGE}.`,
    runSetupHint: 'Please run setup.cmd (Windows) or ./setup.sh (macOS/Linux) first.',
    loginBanner:
      'Google AI Ultra OAuth Sign-In (Shared across all 15 SillyTavern tiers; single-account use recommended to avoid upstream risk control)',
    scopeTip:
      'IMPORTANT: Keep "Use your Google Account to access generative AI capabilities" checked on the Google consent page!',
    statusBanner: 'Current Authenticated Accounts & Models:',
    gwBanner: 'SillyTavern Zero-Base Passthrough Gateway (Client Tools / Anti-Truncation Supported)',
    gwHint: 'Keep this window open while using SillyTavern; close it anytime to exit cleanly.',
    uiBanner: 'Opening OpenClaw Control UI in your default browser...',
    cliBanner: 'OpenClaw Portable CLI Shell Ready.',
  },
  ja: {
    missingOpenClaw: 'OpenClaw がまだインストールされていません:',
    missingConfig: '設定ファイルが見つかりません:',
    corruptConfig: '設定ファイルの JSON 形式が破損しているか無効です:',
    unsupportedNode: `非対応の Node.js バージョン (${process.version}) です。OpenClaw には Node.js ${SUPPORTED_NODE_RANGE} が必要です。`,
    runSetupHint: '先に setup.cmd (Windows) または ./setup.sh (macOS/Linux) を実行してください。',
    loginBanner:
      'Google AI Ultra OAuth ログイン（全15モデル枠で自動共有 ※アカウント制限回避のため単一アカウント固定での利用を推奨）',
    scopeTip:
      '【重要】Google 認可画面で「Use your Google Account to access generative AI capabilities」に必ずチェックを入れてください！',
    statusBanner: '現在の認証済みアカウントとモデル状態：',
    gwBanner: 'SillyTavern ゼロベース透過プロキシ（クライアント側ツール呼び出し／切断対策対応）',
    gwHint: 'SillyTavern 利用中はこのウィンドウを開いたままにし、終了時は閉じてください。',
    uiBanner: 'ブラウザで OpenClaw 管理パネル (Control UI) を開いています...',
    cliBanner: 'OpenClaw ポータブル CLI ターミナルが準備完了しました。',
  },
  zh: {
    missingOpenClaw: '尚未检测到 OpenClaw 核心包安装目录:',
    missingConfig: '未找到网关配置文件:',
    corruptConfig: '网关配置文件损坏或格式无效:',
    unsupportedNode: `当前 Node.js 版本 (${process.version}) 不受支持；OpenClaw 需要 Node.js ${SUPPORTED_NODE_RANGE}。`,
    runSetupHint: '请先运行 setup.cmd (Windows) 或 ./setup.sh (macOS/Linux) 完成初始化部署。',
    loginBanner:
      'Google AI Ultra 官方 OAuth 登录向导（登录一次全部 15 个酒馆档位自动共享；建议固定单账号使用，不建议多号轮换以防触发风控）',
    scopeTip:
      '【重要提示】在 Google 授权页请务必勾选 "Use your Google Account to access generative AI capabilities"！',
    statusBanner: '当前已绑定的账号与模型状态检查：',
    gwBanner: 'SillyTavern 酒馆零底座透明直通网关（原生支持酒馆工具调用抗截断）',
    gwHint: '保持本窗口开启即可在酒馆对话；不玩时直接点击右上角关闭即可彻底退出！',
    uiBanner: '正在为您打开 OpenClaw 本地可视化管理面板 (Control UI)...',
    cliBanner: 'OpenClaw 专属便携命令行环境已就绪。',
  },
};

export function resolveUiLanguage(stateDir) {
  const langFile = path.join(stateDir, '.ui-lang');
  try {
    if (fs.existsSync(langFile)) {
      const saved = normalizeUiLang(fs.readFileSync(langFile, 'utf8'));
      if (saved) return saved;
    }
    const loc =
      process.env.LC_ALL ||
      process.env.LC_MESSAGES ||
      process.env.LANG ||
      Intl.DateTimeFormat().resolvedOptions().locale ||
      '';
    const detected = normalizeUiLang(loc);
    if (detected) return detected;
  } catch {
    /* ignore */
  }
  return 'en';
}

export function loadLauncherConfig(configPath) {
  if (!fs.existsSync(configPath)) {
    const err = new Error(`Configuration file not found: ${configPath}`);
    err.code = 'CONFIG_MISSING';
    throw err;
  }

  let parsed;
  try {
    const raw = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
    parsed = JSON.parse(raw);
  } catch (cause) {
    const err = new Error(`Malformed JSON in ${configPath}: ${cause.message}`);
    err.code = 'CONFIG_INVALID';
    throw err;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error(`Invalid root value in ${configPath}: expected a JSON object.`);
    err.code = 'CONFIG_INVALID';
    throw err;
  }

  const rawPort = parsed?.gateway?.port;
  const port = rawPort === undefined ? 18789 : parseListenPort(rawPort, null);
  if (port === null) {
    const err = new Error(`Invalid gateway.port in ${configPath}: expected integer 1..65535.`);
    err.code = 'CONFIG_INVALID';
    throw err;
  }

  const token = typeof parsed?.gateway?.auth?.token === 'string' ? parsed.gateway.auth.token.trim() : '';
  if (!token || /[\s\x00-\x1F\x7F]/.test(token)) {
    const err = new Error(
      `Invalid or missing gateway.auth.token in ${configPath}: expected a non-empty token string without whitespace or control characters.`
    );
    err.code = 'CONFIG_INVALID';
    throw err;
  }

  let proxyUrl = '';
  if (parsed.proxy !== undefined) {
    if (!parsed.proxy || typeof parsed.proxy !== 'object' || Array.isArray(parsed.proxy)) {
      const err = new Error(`Invalid proxy section in ${configPath}: expected a JSON object.`);
      err.code = 'CONFIG_INVALID';
      throw err;
    }

    const allowedProxyKeys = new Set(['enabled', 'proxyUrl', 'tls', 'loopbackMode']);
    for (const key of Object.keys(parsed.proxy)) {
      if (!allowedProxyKeys.has(key)) {
        const err = new Error(`Unknown proxy.${key} key in ${configPath}.`);
        err.code = 'CONFIG_INVALID';
        throw err;
      }
    }

    if (parsed.proxy.enabled !== undefined && typeof parsed.proxy.enabled !== 'boolean') {
      const err = new Error(`Invalid proxy.enabled in ${configPath}: expected a boolean.`);
      err.code = 'CONFIG_INVALID';
      throw err;
    }

    if (
      parsed.proxy.loopbackMode !== undefined &&
      parsed.proxy.loopbackMode !== 'gateway-only' &&
      parsed.proxy.loopbackMode !== 'proxy' &&
      parsed.proxy.loopbackMode !== 'block'
    ) {
      const err = new Error(
        `Invalid proxy.loopbackMode in ${configPath}: expected "gateway-only", "proxy", or "block".`
      );
      err.code = 'CONFIG_INVALID';
      throw err;
    }

    if (parsed.proxy.tls !== undefined) {
      if (!parsed.proxy.tls || typeof parsed.proxy.tls !== 'object' || Array.isArray(parsed.proxy.tls)) {
        const err = new Error(`Invalid proxy.tls in ${configPath}: expected a JSON object.`);
        err.code = 'CONFIG_INVALID';
        throw err;
      }
      for (const tlsKey of Object.keys(parsed.proxy.tls)) {
        if (tlsKey !== 'caFile') {
          const err = new Error(`Unknown proxy.tls.${tlsKey} key in ${configPath}.`);
          err.code = 'CONFIG_INVALID';
          throw err;
        }
      }
      if (
        parsed.proxy.tls.caFile !== undefined &&
        (typeof parsed.proxy.tls.caFile !== 'string' || parsed.proxy.tls.caFile.length === 0)
      ) {
        const err = new Error(`Invalid proxy.tls.caFile in ${configPath}: expected a non-empty string.`);
        err.code = 'CONFIG_INVALID';
        throw err;
      }
    }

    let validatedProxyUrl = '';
    if (parsed.proxy.proxyUrl !== undefined) {
      const rawProxyUrl = parsed.proxy.proxyUrl;
      if (
        typeof rawProxyUrl !== 'string' ||
        rawProxyUrl !== rawProxyUrl.trim() ||
        !/^https?:\/\//i.test(rawProxyUrl)
      ) {
        const err = new Error(
          `Invalid proxy.proxyUrl in ${configPath}: proxyUrl must use an explicit http:// or https:// URL.`
        );
        err.code = 'CONFIG_INVALID';
        throw err;
      }
      try {
        validatedProxyUrl = normalizeProxyInput(rawProxyUrl);
      } catch (cause) {
        const err = new Error(`Invalid proxy.proxyUrl in ${configPath}: ${cause.message}`);
        err.code = 'CONFIG_INVALID';
        throw err;
      }
      if (!validatedProxyUrl) {
        const err = new Error(
          `Invalid proxy.proxyUrl in ${configPath}: proxyUrl must use an explicit http:// or https:// URL.`
        );
        err.code = 'CONFIG_INVALID';
        throw err;
      }
    } else if (parsed.proxy.enabled === true) {
      const err = new Error(
        `Invalid proxy configuration in ${configPath}: proxy.proxyUrl is required when proxy.enabled is true.`
      );
      err.code = 'CONFIG_INVALID';
      throw err;
    }

    if (parsed.proxy.enabled !== false && validatedProxyUrl) {
      proxyUrl = validatedProxyUrl;
    }
  }

  return { cfg: parsed, port, token, proxyUrl };
}

export function buildLauncherEnv({
  baseDir = BASE_DIR,
  nodeBin = process.execPath,
  stateDir = path.join(baseDir, 'state'),
  configPath = path.join(stateDir, 'openclaw.json'),
  proxyUrl = '',
  baseEnv = process.env,
} = {}) {
  const env = buildSanitizedProxyEnv(baseEnv, {
    proxyUrl,
    prependPaths: [path.dirname(nodeBin), path.join(baseDir, 'app', 'node_modules', '.bin')],
    includeNpmProxyConfig: false,
  });
  env.OPENCLAW_HOME = stateDir;
  env.OPENCLAW_STATE_DIR = stateDir;
  env.OPENCLAW_CONFIG_PATH = configPath;
  return env;
}

function runLauncherMain() {
  const stateDir = path.join(BASE_DIR, 'state');
  const configPath = path.join(stateDir, 'openclaw.json');
  const lang = resolveUiLanguage(stateDir);
  const t = MESSAGES[lang] || MESSAGES.en;

  const portableNode = IS_WIN
    ? path.join(BASE_DIR, 'runtime', 'node', 'node.exe')
    : path.join(BASE_DIR, 'runtime', 'node', 'bin', 'node');
  const hasPortableNode = fs.existsSync(portableNode);
  const nodeBin = hasPortableNode ? portableNode : process.execPath;

  if (!hasPortableNode && !isSupportedNodeVersion(process.version)) {
    console.error(`[Error] ${t.unsupportedNode}`);
    console.error(t.runSetupHint);
    process.exit(1);
  }

  const openclawEntry = path.join(BASE_DIR, 'app', 'node_modules', 'openclaw', 'openclaw.mjs');
  if (!fs.existsSync(openclawEntry)) {
    console.error(`[Error] ${t.missingOpenClaw} ${openclawEntry}`);
    console.error(t.runSetupHint);
    process.exit(1);
  }

  let loaded;
  try {
    loaded = loadLauncherConfig(configPath);
  } catch (err) {
    if (err?.code === 'CONFIG_MISSING') {
      console.error(`[Error] ${t.missingConfig} ${configPath}`);
    } else {
      console.error(`[Error] ${t.corruptConfig} ${configPath}`);
      console.error(`  ${err.message}`);
    }
    console.error(t.runSetupHint);
    process.exit(1);
  }

  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  if (!IS_WIN) {
    try {
      fs.chmodSync(stateDir, 0o700);
    } catch {
      /* ignore */
    }
  }

  const { port: cfgPort, token: cfgToken, proxyUrl: cfgProxy } = loaded;
  const env = buildLauncherEnv({
    baseDir: BASE_DIR,
    nodeBin,
    stateDir,
    configPath,
    proxyUrl: cfgProxy,
    baseEnv: process.env,
  });

  function runOpenClaw(args) {
    const res = spawnSync(nodeBin, [openclawEntry, ...args], {
      cwd: BASE_DIR,
      env,
      stdio: 'inherit',
      shell: false,
    });
    if (res.error) {
      console.error(`[Error] Failed to launch OpenClaw: ${res.error.message}`);
      return 1;
    }
    return res.status ?? 1;
  }

  const mode = (process.argv[2] || '').toLowerCase();
  const extraArgs = process.argv.slice(3);

  if (mode === 'login') {
    console.log('============================================================================');
    console.log(`  ${t.loginBanner}`);
    console.log(`  ${t.scopeTip}`);
    console.log('============================================================================\n');
    const code = runOpenClaw([
      'models',
      'auth',
      'login',
      '--provider',
      'google',
      '--method',
      'oauth',
      '--agent',
      'main',
      ...extraArgs,
    ]);
    console.log('\n============================================================================');
    console.log(`  ${t.statusBanner}`);
    console.log('============================================================================');
    runOpenClaw(['models', 'status', '--agent', 'main']);
    process.exit(code);
  } else if (mode === 'gateway') {
    console.log('============================================================================');
    console.log(`  ${t.gwBanner}`);
    console.log(`  * Base URL : http://127.0.0.1:${cfgPort}/v1`);
    console.log(`  * API Key  : ${cfgToken}`);
    console.log(`  * Proxy    : ${formatProxyForDisplay(cfgProxy)}`);
    console.log(`  * ${t.gwHint}`);
    console.log('============================================================================\n');
    process.exit(runOpenClaw(['gateway', 'run', ...extraArgs]));
  } else if (mode === 'dashboard') {
    console.log(`${t.uiBanner}\n`);
    process.exit(runOpenClaw(['dashboard', ...extraArgs]));
  } else if (mode === 'cli') {
    if (extraArgs.length > 0) {
      process.exit(runOpenClaw(extraArgs));
    }
    console.log(`${t.cliBanner}\n`);
    const shell = IS_WIN
      ? path.win32.join(
          process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows',
          'System32',
          'cmd.exe'
        )
      : process.env.SHELL || '/bin/bash';
    const shellArgs = IS_WIN ? ['/k'] : [];
    const res = spawnSync(shell, shellArgs, { cwd: BASE_DIR, env, stdio: 'inherit', shell: false });
    process.exit(res.status ?? 0);
  } else {
    console.error(`Unknown launcher mode: ${mode}`);
    process.exit(1);
  }
}

if (isDirectModuleExecution(process.argv[1], __filename)) {
  runLauncherMain();
}
