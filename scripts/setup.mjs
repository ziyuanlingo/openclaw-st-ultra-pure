import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';

export const VERIFIED_OPENCLAW_SPEC = 'openclaw@2026.12.1';
export const SUPPORTED_NODE_RANGE = '>=24.16.0 <25 || >=26.1.0';

const NODE_SEMVER_RE =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

const SCRUBBED_PROXY_ENV_KEYS = new Set([
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'ftp_proxy',
  'cgi_http_proxy',
  'npm_config_proxy',
  'npm_config_https_proxy',
  'openclaw_proxy_url',
  'openclaw_proxy_active',
  'openclaw_proxy_loopback_mode',
  'openclaw_proxy_ca_file',
]);

export const BUILTIN_TOOL_DENYLIST = [
  'group:openclaw',
  'group:plugins',
  'group:fs',
  'group:runtime',
  'group:web',
  'group:memory',
  'group:sessions',
  'group:ui',
  'group:messaging',
  'group:automation',
  'group:nodes',
  'group:agents',
  'group:media',
  'bundle-mcp',
  'bundle-lsp',
  'tool_search',
  'tool_describe',
  'dispatch_action',
  'transcripts',
  'search',
  'find',
  'grep',
  'glob',
  'github_read',
  'github_search',
  'structured_output',
];

export function generateRandomApiToken() {
  return `st-oc-${crypto.randomBytes(18).toString('base64url')}`;
}

/**
 * Matches OpenClaw 2026.12+ exact `engines.node` requirement: `>=24.16.0 <25 || >=26.1.0`
 * and `openclaw/node-version.mjs` (rejects v25.x, v26.0.x, and <=26 pre-release builds
 * due to `nodejs/node#61954` `node:sqlite` incompatibilities).
 */
export function isSupportedNodeVersion(versionStr) {
  if (typeof versionStr !== 'string') return false;
  const m = NODE_SEMVER_RE.exec(versionStr.trim());
  if (!m) return false;
  const maj = Number(m[1]);
  const min = Number(m[2]);
  const patch = Number(m[3]);
  const prerelease = m[4];
  if (!Number.isSafeInteger(maj) || !Number.isSafeInteger(min) || !Number.isSafeInteger(patch)) {
    return false;
  }
  if (prerelease && maj <= 26) return false;
  if (maj === 24) return min >= 16;
  if (maj === 26) return min >= 1;
  return maj >= 27;
}

export function assertSupportedNodeRuntime(versionStr = process.version) {
  if (!isSupportedNodeVersion(versionStr)) {
    throw new Error(
      `Unsupported Node.js runtime ${versionStr ?? 'unknown'}. OpenClaw requires Node.js ${SUPPORTED_NODE_RANGE} (Node 25.x and 26.0.x are excluded upstream due to node:sqlite incompatibilities). Run setup.cmd (Windows) or ./setup.sh (macOS/Linux) to auto-provision portable Node.js.`
    );
  }
}

export function isDirectModuleExecution(entryArg = process.argv[1], moduleFile = __filename) {
  if (!entryArg || typeof entryArg !== 'string' || typeof moduleFile !== 'string') return false;
  const resolvedEntry = path.resolve(entryArg);
  const resolvedModule = path.resolve(moduleFile);
  if (resolvedEntry === resolvedModule) return true;
  try {
    const realEntry = fs.realpathSync.native(resolvedEntry);
    const realModule = fs.realpathSync.native(resolvedModule);
    return process.platform === 'win32'
      ? realEntry.toLowerCase() === realModule.toLowerCase()
      : realEntry === realModule;
  } catch {
    return process.platform === 'win32'
      ? resolvedEntry.toLowerCase() === resolvedModule.toLowerCase()
      : false;
  }
}

export function normalizeUiLang(raw) {
  if (typeof raw !== 'string') return '';
  const norm = raw.trim().toLowerCase();
  if (!norm) return '';
  if (norm === '1' || norm === 'en' || norm.startsWith('en-') || norm.startsWith('en_')) return 'en';
  if (norm === '2' || norm === 'ja' || norm.startsWith('ja-') || norm.startsWith('ja_')) return 'ja';
  if (norm === '3' || norm === 'zh' || norm.startsWith('zh-') || norm.startsWith('zh_')) return 'zh';
  return '';
}

export function parseListenPort(raw, fallback = null) {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 && raw <= 65535 ? raw : fallback;
  }
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const port = Number(trimmed);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : fallback;
}

function isValidAuthToken(value) {
  return typeof value === 'string' && value.length > 0 && !/[\s\x00-\x1F\x7F]/.test(value);
}

/**
 * Normalizes and validates outbound HTTP/HTTPS proxy URLs to match OpenClaw's `ProxyConfigSchema`
 * (`http://` or `https://` URL, supporting bare `host:port`, bare IPv6 `[::1]:7890`, and
 * `user:pass@host:port`, while mapping `none|direct|off|false` to `''` and rejecting unsupported
 * schemes like `socks5://`).
 */
export function normalizeProxyInput(raw) {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new Error('Invalid proxy URL: expected a string (e.g. "http://127.0.0.1:7890" or "none").');
  }
  const trimmed = raw.trim();
  if (!trimmed || /^(none|direct|off|false)$/i.test(trimmed)) {
    return '';
  }
  if (/[\s\x00-\x1F\x7F]/.test(trimmed)) {
    throw new Error(`Invalid proxy URL "${raw}": must not contain whitespace or control characters.`);
  }

  const hasExplicitScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const candidate = hasExplicitScheme ? trimmed : `http://${trimmed}`;

  if (/^https?:\/\/(?:[^/?#@]+@)?(?:\[[^\]]+\]|[^/?#:]+):(?:$|[/?#])/i.test(candidate)) {
    throw new Error(`Invalid proxy URL "${raw}": missing port number after ":".`);
  }

  const explicitPortMatch = /^https?:\/\/(?:[^/?#@]+@)?(?:\[[^\]]+\]|[^/?#:]+):([^/?#]+)(?:$|[/?#])/i.exec(
    candidate
  );
  if (explicitPortMatch && parseListenPort(explicitPortMatch[1], null) === null) {
    throw new Error(
      `Invalid proxy port "${explicitPortMatch[1]}" in "${raw}": expected an integer between 1 and 65535.`
    );
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(
      `Invalid proxy URL "${raw}": expected an http:// or https:// URL (e.g. "http://127.0.0.1:7890", "[::1]:7890", or "none").`
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Unsupported proxy scheme "${parsed.protocol}" in "${raw}": OpenClaw requires an http:// or https:// forward proxy, or "none".`
    );
  }

  if (!parsed.hostname) {
    throw new Error(`Invalid proxy URL "${raw}": missing hostname.`);
  }

  if (
    !hasExplicitScheme &&
    !explicitPortMatch &&
    parsed.hostname !== 'localhost' &&
    !parsed.hostname.includes('.') &&
    !parsed.hostname.startsWith('[')
  ) {
    throw new Error(
      `Invalid proxy URL "${raw}": expected "host:port", "http://host:port", or "none".`
    );
  }

  if (parsed.port && parseListenPort(parsed.port, null) === null) {
    throw new Error(`Invalid proxy port "${parsed.port}" in "${raw}": expected 1..65535.`);
  }

  if (parsed.pathname === '/' && !parsed.search && !parsed.hash && !candidate.endsWith('/')) {
    return parsed.href.slice(0, -1);
  }
  return parsed.href;
}

export function formatProxyForDisplay(proxyUrl) {
  if (!proxyUrl) return 'Direct';
  try {
    const parsed = new URL(proxyUrl);
    if (parsed.password) {
      parsed.password = '***';
      const formatted = parsed.href;
      return parsed.pathname === '/' && !parsed.search && !parsed.hash && !proxyUrl.endsWith('/')
        ? formatted.slice(0, -1)
        : formatted;
    }
  } catch {
    /* fall through */
  }
  return proxyUrl;
}

function getEnvCaseInsensitive(env, targetKey) {
  if (!env) return '';
  if (typeof env[targetKey] === 'string' && env[targetKey].trim()) {
    return env[targetKey].trim();
  }
  const lower = targetKey.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && typeof v === 'string' && v.trim()) {
      return v.trim();
    }
  }
  return '';
}

/**
 * Scrubs all inherited proxy environment variables case-insensitively in direct mode,
 * deduplicates Windows `Path`/`PATH` keys, and sets both `NO_PROXY` and `no_proxy`.
 * Supports both `(baseEnv, proxyUrlString)` and `(baseEnv, { proxyUrl, prependPaths, includeNpmProxyConfig, delimiter })`.
 */
export function buildSanitizedProxyEnv(baseEnv = process.env, proxyOrOptions = '') {
  const opts =
    typeof proxyOrOptions === 'string' || proxyOrOptions === null
      ? {
          proxyUrl: proxyOrOptions ?? '',
          prependPaths: [],
          includeNpmProxyConfig: true,
          delimiter: path.delimiter,
        }
      : {
          proxyUrl: '',
          prependPaths: [],
          includeNpmProxyConfig: false,
          delimiter: path.delimiter,
          ...proxyOrOptions,
        };

  const normalizedProxy = normalizeProxyInput(opts.proxyUrl);
  const env = {};
  let existingPathKey = '';
  let existingPathVal = '';

  for (const [key, val] of Object.entries(baseEnv || {})) {
    if (val === undefined) continue;
    const lower = key.toLowerCase();
    if (SCRUBBED_PROXY_ENV_KEYS.has(lower)) continue;
    if (lower === 'path') {
      if (!existingPathKey) existingPathKey = key;
      if (!existingPathVal && typeof val === 'string') existingPathVal = val;
      continue;
    }
    env[key] = val;
  }

  const validPrefixes = Array.isArray(opts.prependPaths) ? opts.prependPaths.filter(Boolean) : [];
  if (validPrefixes.length > 0 || existingPathVal) {
    const pathKey = existingPathKey || 'PATH';
    const delim = opts.delimiter || path.delimiter;
    env[pathKey] = [...validPrefixes, ...(existingPathVal ? [existingPathVal] : [])].join(delim);
  }

  const noProxyValue = 'localhost,127.0.0.1,::1';
  env.NO_PROXY = noProxyValue;
  env.no_proxy = noProxyValue;

  if (normalizedProxy) {
    env.HTTP_PROXY = normalizedProxy;
    env.HTTPS_PROXY = normalizedProxy;
    env.http_proxy = normalizedProxy;
    env.https_proxy = normalizedProxy;
    if (opts.includeNpmProxyConfig) {
      env.npm_config_proxy = normalizedProxy;
      env.npm_config_https_proxy = normalizedProxy;
    }
  }

  return env;
}

/**
 * Locate `npm-cli.js` bundled next to the active `node` binary (or in `npm_execpath` / `PATH`)
 * so npm is always spawned with `shell: false`—eliminating Windows `[DEP0190]` deprecation
 * warnings and `cmd.exe` metacharacter (`&`, `(`, `)`, `[`, `]`) injection hazards.
 */
export function resolveBundledNpmInvocation(execPathOrOptions = process.execPath) {
  const opts =
    typeof execPathOrOptions === 'string'
      ? { execPath: execPathOrOptions, env: process.env, platform: process.platform }
      : {
          execPath: process.execPath,
          env: process.env,
          platform: process.platform,
          ...execPathOrOptions,
        };

  const { execPath, env, platform } = opts;
  const nodeDir = path.dirname(execPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];

  const npmExecPath = getEnvCaseInsensitive(env, 'npm_execpath');
  if (npmExecPath && path.basename(npmExecPath).toLowerCase() === 'npm-cli.js') {
    candidates.push(npmExecPath);
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return {
          command: execPath,
          prefixArgs: [candidate],
          npmCliPath: candidate,
          shell: false,
        };
      }
    } catch {
      /* ignore */
    }
  }

  const pathVal = getEnvCaseInsensitive(env, 'PATH');
  const delim = platform === 'win32' ? ';' : ':';
  const shimNames = platform === 'win32' ? ['npm.cmd', 'npm'] : ['npm'];
  for (const rawDir of pathVal.split(delim).filter(Boolean)) {
    const cleanDir = rawDir.replace(/^"(.*)"$/, '$1');
    for (const shim of shimNames) {
      const shimPath = path.join(cleanDir, shim);
      try {
        if (!fs.existsSync(shimPath) || !fs.statSync(shimPath).isFile()) continue;
        const cliCandidates = [
          path.join(cleanDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
          path.join(cleanDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        ];
        if (platform !== 'win32') {
          try {
            const realShim = fs.realpathSync(shimPath);
            if (path.basename(realShim).toLowerCase() === 'npm-cli.js') {
              cliCandidates.unshift(realShim);
            }
          } catch {
            /* ignore */
          }
        }
        for (const cli of cliCandidates) {
          if (fs.existsSync(cli) && fs.statSync(cli).isFile()) {
            return {
              command: execPath,
              prefixArgs: [cli],
              npmCliPath: cli,
              shell: false,
            };
          }
        }
      } catch {
        /* ignore */
      }
    }
  }

  if (platform !== 'win32') {
    return { command: 'npm', prefixArgs: [], npmCliPath: '', shell: false };
  }

  const sysRoot =
    getEnvCaseInsensitive(env, 'SystemRoot') || getEnvCaseInsensitive(env, 'WINDIR') || 'C:\\Windows';
  const cmdExe = path.win32.join(sysRoot, 'System32', 'cmd.exe');
  return {
    command: cmdExe,
    prefixArgs: ['/d', '/s', '/c'],
    npmCliPath: '',
    shell: false,
    isCmdFallback: true,
  };
}

function quoteCmdFallbackArg(arg) {
  if (/[&|<>%\r\n\0]/.test(arg)) {
    throw new Error(`Unsafe Windows cmd.exe argument rejected: ${JSON.stringify(arg)}`);
  }
  const escaped = arg.replace(/\^/g, '^^');
  if (!escaped.includes(' ') && !escaped.includes('"')) return escaped;
  return `"${escaped.replace(/"/g, '""')}"`;
}

export function runBundledNpm(
  npmArgs,
  { cwd, env, execPath = process.execPath, platform = process.platform } = {}
) {
  const resolved = resolveBundledNpmInvocation({ execPath, env, platform });
  let res;
  if (resolved.isCmdFallback) {
    const cmdLine = ['npm.cmd', ...npmArgs.map(quoteCmdFallbackArg)].join(' ');
    res = spawnSync(resolved.command, [...resolved.prefixArgs, cmdLine], {
      cwd,
      env,
      stdio: 'inherit',
      shell: false,
      windowsVerbatimArguments: true,
    });
  } else {
    res = spawnSync(resolved.command, [...resolved.prefixArgs, ...npmArgs], {
      cwd,
      env,
      stdio: 'inherit',
      shell: false,
    });
  }
  return { result: res, npmCliPath: resolved.npmCliPath };
}

/**
 * Ensures `openclaw/scripts/postinstall-bundled-plugins.mjs` completes when npm 11+
 * `allowScripts` skips dependency lifecycle scripts.
 */
export function ensureOpenClawPostinstall(
  appDirOrOptions,
  nodeExecPath = process.execPath,
  legacyEnv = process.env
) {
  const opts =
    typeof appDirOrOptions === 'string'
      ? { appDir: appDirOrOptions, execPath: nodeExecPath, env: legacyEnv, npmCliPath: '', force: false }
      : {
          execPath: process.execPath,
          env: process.env,
          npmCliPath: '',
          force: false,
          ...appDirOrOptions,
        };

  const { appDir, execPath, env, npmCliPath, force } = opts;
  if (!appDir) return { executed: false };

  const ocRoot = path.join(appDir, 'node_modules', 'openclaw');
  const postinstallScript = path.join(ocRoot, 'scripts', 'postinstall-bundled-plugins.mjs');
  if (!fs.existsSync(postinstallScript)) {
    return { executed: false };
  }

  const markerContract = path.join(ocRoot, 'scripts', 'lib', 'package-lifecycle-marker.mjs');
  const lifecyclePending = path.join(ocRoot, '.openclaw-lifecycle-pending');
  const legacyGuard = path.join(ocRoot, 'dist', 'openclaw-install-guard');
  const needsLifecycleRun =
    force ||
    fs.existsSync(lifecyclePending) ||
    fs.existsSync(legacyGuard) ||
    !fs.existsSync(markerContract);

  if (!needsLifecycleRun) {
    return { executed: false };
  }

  const childEnv = {
    ...env,
    ...(npmCliPath ? { npm_execpath: npmCliPath } : {}),
  };
  const res = spawnSync(execPath, [postinstallScript], {
    cwd: ocRoot,
    env: childEnv,
    stdio: 'inherit',
    shell: false,
  });
  if (res.error || res.status !== 0) {
    const detail = res.error ? res.error.message : `status ${res.status}`;
    throw new Error(`OpenClaw postinstall lifecycle script failed (${detail})`);
  }
  return { executed: true };
}

const I18N = {
  en: {
    banner: 'OpenClaw x SillyTavern (Google AI Ultra) — Zero-Overhead Setup Wizard',
    askProxy: 'Outbound HTTP proxy URL (press Enter for default, or type "none" for direct connection)',
    invalidProxy:
      'Invalid proxy URL. Enter an http:// or https:// URL (e.g. http://127.0.0.1:7890, [::1]:7890) or "none".',
    askPort: 'Local Gateway listen port',
    invalidPort: 'Invalid port. Please enter an integer between 1 and 65535 (e.g. 18789).',
    askToken: 'Local API Bearer Key for SillyTavern',
    invalidToken: 'Invalid token. Please enter a non-empty API key without spaces or control characters.',
    installing: 'Installing verified openclaw (2026.12.1) into ./app (self-contained)...',
    installedOk: 'OpenClaw package installed successfully.',
    writingCfg: 'Generating zero-overhead ./state/openclaw.json and pure-ASCII launcher scripts...',
    doneTitle: 'Setup Complete! Follow these 3 steps to use in SillyTavern:',
    step1Win: '1. Double-click  1_Login_Google_Ultra.cmd  to sign in with your Google AI Ultra account.',
    step2Win: '2. Double-click  2_Start_ST_Gateway.cmd    to start the local reverse proxy (close window to stop).',
    step1Posix: '1. Run  ./1_login_google_ultra.sh  to sign in with your Google AI Ultra account.',
    step2Posix: '2. Run  ./2_start_st_gateway.sh    to start the local reverse proxy (Ctrl+C to stop).',
    step3: '3. In SillyTavern -> API Connections -> Chat Completion -> Custom (OpenAI-compatible):',
    apiUrlLabel: '   - Custom Endpoint (Base URL)',
    apiKeyLabel: '   - Custom API Key            ',
    modelHint: '   - Click Connect and pick any openclaw/st-gemini-* model + thinking tier from the dropdown!',
  },
  ja: {
    banner: 'OpenClaw x SillyTavern (Google AI Ultra) — ゼロオーバーヘッド自動構築ウィザード',
    askProxy: '外部接続用 HTTP プロキシ URL（Enter で既定値、直接接続する場合は "none" と入力）',
    invalidProxy:
      '無効なプロキシ URL です。http:// または https:// URL（例: http://127.0.0.1:7890、[::1]:7890）、または "none" を入力してください。',
    askPort: 'ローカル Gateway 待受ポート番号',
    invalidPort: '無効なポート番号です。1〜65535 の整数（例: 18789）を入力してください。',
    askToken: 'SillyTavern 接続用ローカル API キー',
    invalidToken: '無効なキーです。空白や制御文字を含まない空でない文字列を入力してください。',
    installing: './app フォルダに検証済みの openclaw (2026.12.1) をローカルインストールしています...',
    installedOk: 'OpenClaw パッケージのインストールが完了しました。',
    writingCfg: 'ゼロベース設定 ./state/openclaw.json と起動スクリプトを生成しています...',
    doneTitle: 'セットアップ完了！以下の3ステップで SillyTavern から利用できます：',
    step1Win: '1. 1_Login_Google_Ultra.cmd をダブルクリックして Google AI Ultra アカウントでログインします。',
    step2Win: '2. 2_Start_ST_Gateway.cmd   をダブルクリックしてローカルプロキシを起動します（ウィンドウを閉じると完全終了）。',
    step1Posix: '1. ./1_login_google_ultra.sh を実行して Google AI Ultra アカウントでログインします。',
    step2Posix: '2. ./2_start_st_gateway.sh   を実行してローカルプロキシを起動します（Ctrl+C で終了）。',
    step3: '3. SillyTavern の「API接続」->「Chat Completion」->「Custom (OpenAI-compatible)」に以下を入力：',
    apiUrlLabel: '   - Custom Endpoint (Base URL)',
    apiKeyLabel: '   - Custom API Key            ',
    modelHint: '   - Connect を押すと、モデル一覧から openclaw/st-gemini-*（思考レベル別）をそのまま選択できます！',
  },
  zh: {
    banner: 'OpenClaw x SillyTavern (Google AI Ultra) — 酒馆零底座透明反代一键部署向导',
    askProxy: '外网 HTTP 代理地址（直接回车使用默认值；海外直连无需代理请输入 "none"）',
    invalidProxy:
      '代理地址格式无效，请输入 http:// 或 https:// 代理地址（如 http://127.0.0.1:7890 或 [::1]:7890），或输入 "none" 直连。',
    askPort: '本地反代网关监听端口',
    invalidPort: '端口号无效，请输入 1 到 65535 之间的整数（如 18789）。',
    askToken: '本地酒馆连接密钥 (API Key)',
    invalidToken: '密钥格式无效，请输入非空且不含空格或控制字符的字符串。',
    installing: '正在将经兼容性验证的 openclaw (2026.12.1) 绿色安装至 ./app 目录（不污染全局环境）...',
    installedOk: 'OpenClaw 核心包安装完成！',
    writingCfg: '正在动态生成零硬编码 ./state/openclaw.json 与纯 ASCII 防乱码启动脚本...',
    doneTitle: '部署大功告成！只需三步即可在酒馆（SillyTavern）畅享 Google AI Ultra 额度：',
    step1Win: '1. 双击运行  1_Login_Google_Ultra.cmd  登录您的 Google AI Ultra 账号（建议固定单号使用以防触发风控）。',
    step2Win: '2. 双击运行  2_Start_ST_Gateway.cmd    启动酒馆纯净反代网关（不玩时直接关窗即退，零后台常驻）。',
    step1Posix: '1. 运行  ./1_login_google_ultra.sh  登录您的 Google AI Ultra 账号（建议固定单号使用以防触发风控）。',
    step2Posix: '2. 运行  ./2_start_st_gateway.sh    启动酒馆纯净反代网关（Ctrl+C 即可彻底停止）。',
    step3: '3. 打开酒馆顶部的「API 连接」->「Chat Completion」->「Custom (OpenAI-compatible)」填入：',
    apiUrlLabel: '   - 自定义端点 (Base URL)',
    apiKeyLabel: '   - 自定义 API Key      ',
    modelHint: '   - 点击 Connect 连接后，直接在模型下拉菜单点选任意 openclaw/st-gemini-* 模型与思考档位即可！',
  },
};

export function parseCliArgs(argv, defaultTargetDir = REPO_ROOT) {
  const out = {
    lang: '',
    proxy: undefined,
    port: undefined,
    token: undefined,
    yes: false,
    skipInstall: false,
    latest: false,
    targetDir: defaultTargetDir,
  };

  const readValue = (arg, index, flagName) => {
    const eqIdx = arg.indexOf('=');
    if (eqIdx !== -1) {
      return { value: arg.slice(eqIdx + 1), nextIndex: index };
    }
    if (index + 1 >= argv.length) {
      throw new Error(`Missing value for CLI option ${flagName}`);
    }
    return { value: argv[index + 1], nextIndex: index + 1 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '-y' || arg === '--yes') {
      out.yes = true;
    } else if (arg === '--skip-install') {
      out.skipInstall = true;
    } else if (arg === '--latest') {
      out.latest = true;
    } else if (arg === '--lang' || arg.startsWith('--lang=')) {
      const { value, nextIndex } = readValue(arg, i, '--lang');
      i = nextIndex;
      const normalized = normalizeUiLang(value);
      if (!normalized) {
        throw new Error(`Invalid --lang value "${value}": expected "en", "ja", or "zh".`);
      }
      out.lang = normalized;
    } else if (arg === '--proxy' || arg.startsWith('--proxy=')) {
      const { value, nextIndex } = readValue(arg, i, '--proxy');
      i = nextIndex;
      out.proxy = normalizeProxyInput(value);
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const { value, nextIndex } = readValue(arg, i, '--port');
      i = nextIndex;
      const parsedPort = parseListenPort(value, null);
      if (parsedPort === null) {
        throw new Error(`Invalid --port value "${value}": expected an integer between 1 and 65535.`);
      }
      out.port = parsedPort;
    } else if (arg === '--token' || arg.startsWith('--token=')) {
      const { value, nextIndex } = readValue(arg, i, '--token');
      i = nextIndex;
      const trimmedToken = value.trim();
      if (!isValidAuthToken(trimmedToken)) {
        throw new Error(
          'Invalid --token value: expected a non-empty token string without whitespace or control characters.'
        );
      }
      out.token = trimmedToken;
    } else if (arg === '--target-dir' || arg.startsWith('--target-dir=')) {
      const { value, nextIndex } = readValue(arg, i, '--target-dir');
      i = nextIndex;
      const trimmedDir = value.trim();
      if (!trimmedDir || /[\r\n\0]/.test(trimmedDir)) {
        throw new Error('Invalid --target-dir value: expected a non-empty directory path.');
      }
      out.targetDir = path.resolve(trimmedDir);
    }
  }
  return out;
}

function detectSystemLang() {
  const raw =
    process.env.LC_ALL ||
    process.env.LC_MESSAGES ||
    process.env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale ||
    '';
  return normalizeUiLang(raw) || 'en';
}

function probeLocalPort(port, timeoutMs = 250) {
  return new Promise(resolve => {
    const socket = new net.Socket();
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, '127.0.0.1');
  });
}

export async function detectDefaultProxy(env = process.env, probeFn = probeLocalPort) {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) {
    const raw = (env?.[key] ?? getEnvCaseInsensitive(env, key) ?? '').trim();
    if (!raw) continue;
    try {
      const normalized = normalizeProxyInput(raw);
      if (normalized) return normalized;
    } catch {
      /* ignore unsupported scheme such as socks5:// and continue probing */
    }
  }
  const commonPorts = [7890, 7897, 10808, 10809, 1080, 2080];
  for (const p of commonPorts) {
    if (await probeFn(p)) {
      return `http://127.0.0.1:${p}`;
    }
  }
  return 'none';
}

export function buildOpenClawConfig({
  baseDir,
  port = 18789,
  token = generateRandomApiToken(),
  proxyUrl = '',
}) {
  const validPort = parseListenPort(port, null);
  if (validPort === null) {
    throw new Error(`Invalid Gateway port "${port}": expected an integer between 1 and 65535.`);
  }
  const normalizedProxy = normalizeProxyInput(proxyUrl);
  const trimmedToken = typeof token === 'string' ? token.trim() : '';
  if (!isValidAuthToken(trimmedToken)) {
    throw new Error(
      'Invalid Gateway auth token: expected a non-empty string without whitespace or control characters.'
    );
  }

  const normBase = path.resolve(baseDir).replace(/\\/g, '/');
  const workspacePath = `${normBase}/workspace-empty`;
  const pluginPath = `${normBase}/plugins/st-ultra-pure`;

  return {
    gateway: {
      mode: 'local',
      resources: {
        profile: 'lean',
      },
      port: validPort,
      bind: 'loopback',
      auth: {
        mode: 'token',
        token: trimmedToken,
      },
      uploads: {
        enabled: true,
      },
      http: {
        endpoints: {
          chatCompletions: {
            enabled: true,
          },
        },
      },
    },
    ...(normalizedProxy
      ? {
          proxy: {
            enabled: true,
            proxyUrl: normalizedProxy,
            loopbackMode: 'gateway-only',
          },
        }
      : {}),
    browser: {
      enabled: false,
    },
    telemetry: {
      enabled: false,
    },
    update: {
      checkOnStart: false,
    },
    memory: {
      citations: 'off',
      search: {
        enabled: false,
        rememberAcrossConversations: false,
        provider: 'none',
      },
    },
    tools: {
      // Explicit built-in group denylist (never `"*"`!) so OpenClaw built-in & bundled-plugin tools are 100% disabled
      // while SillyTavern's own client `tools` / `tool_choice` (anti-truncation) pass through 100% intact!
      deny: [...BUILTIN_TOOL_DENYLIST],
      toolSearch: false,
      codeMode: false,
      swarm: false,
      updatePlan: false,
    },
    agents: {
      ownership: 'explicit',
      defaults: {
        systemAgent: {
          agentId: 'main',
        },
        authInheritance: {
          agentId: 'main',
        },
        workspace: workspacePath,
        skipBootstrap: true,
        skipOptionalBootstrapFiles: ['SOUL.md', 'USER.md', 'HEARTBEAT.md', 'IDENTITY.md'],
        contextInjection: 'never',
        startupContext: {
          enabled: false,
        },
        skills: [],
        compaction: {
          enabled: false,
        },
        model: {
          primary: 'google/gemini-4-carbon',
        },
        thinkingDefault: 'medium',
        reasoningDefault: 'off',
        verboseDefault: 'off',
      },
      entries: {
        main: {
          name: 'OpenClaw Control UI Main',
          workspace: `${workspacePath}/main`,
          model: 'google/gemini-4-carbon',
          thinkingDefault: 'medium',
        },
        'st-gemini-4-carbon-high': {
          name: 'SillyTavern · Gemini 4 Carbon (High)',
          model: 'google/gemini-4-carbon',
          thinkingDefault: 'high',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-carbon-medium': {
          name: 'SillyTavern · Gemini 4 Carbon (Medium)',
          model: 'google/gemini-4-carbon',
          thinkingDefault: 'medium',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-carbon-adaptive': {
          name: 'SillyTavern · Gemini 4 Carbon (Adaptive)',
          model: 'google/gemini-4-carbon',
          thinkingDefault: 'adaptive',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-carbon-low': {
          name: 'SillyTavern · Gemini 4 Carbon (Low)',
          model: 'google/gemini-4-carbon',
          thinkingDefault: 'low',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-carbon-off': {
          name: 'SillyTavern · Gemini 4 Carbon (Off)',
          model: 'google/gemini-4-carbon',
          thinkingDefault: 'off',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-hydrogen-high': {
          name: 'SillyTavern · Gemini 4 Hydrogen (High)',
          model: 'google/gemini-4-hydrogen',
          thinkingDefault: 'high',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-hydrogen-medium': {
          name: 'SillyTavern · Gemini 4 Hydrogen (Medium)',
          model: 'google/gemini-4-hydrogen',
          thinkingDefault: 'medium',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-hydrogen-low': {
          name: 'SillyTavern · Gemini 4 Hydrogen (Low)',
          model: 'google/gemini-4-hydrogen',
          thinkingDefault: 'low',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-hydrogen-off': {
          name: 'SillyTavern · Gemini 4 Hydrogen (Off)',
          model: 'google/gemini-4-hydrogen',
          thinkingDefault: 'off',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-neon-high': {
          name: 'SillyTavern · Gemini 4 Neon (High)',
          model: 'google/gemini-4-neon',
          thinkingDefault: 'high',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-neon-medium': {
          name: 'SillyTavern · Gemini 4 Neon (Medium)',
          model: 'google/gemini-4-neon',
          thinkingDefault: 'medium',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-neon-low': {
          name: 'SillyTavern · Gemini 4 Neon (Low)',
          model: 'google/gemini-4-neon',
          thinkingDefault: 'low',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-4-neon-off': {
          name: 'SillyTavern · Gemini 4 Neon (Off)',
          model: 'google/gemini-4-neon',
          thinkingDefault: 'off',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-3-5-flash-lite-medium': {
          name: 'SillyTavern · Gemini 3.5 Flash-Lite (Medium)',
          model: 'google/gemini-3.5-flash-lite',
          thinkingDefault: 'medium',
          contextInjection: 'never',
          skills: [],
        },
        'st-gemini-3-5-flash-lite-off': {
          name: 'SillyTavern · Gemini 3.5 Flash-Lite (Off)',
          model: 'google/gemini-3.5-flash-lite',
          thinkingDefault: 'off',
          contextInjection: 'never',
          skills: [],
        },
      },
    },
    plugins: {
      slots: {
        memory: 'none',
      },
      load: {
        paths: [pluginPath],
      },
      entries: {
        'active-memory': {
          enabled: false,
        },
        'st-ultra-pure': {
          enabled: true,
          hooks: {
            allowConversationAccess: true,
            allowPromptModification: true,
            allowModelRequest: true,
          },
          config: {
            enabled: true,
            interceptAllOpenAiRequests: true,
            unfoldMultiTurnHistory: true,
            firstTurnPlaceholder: '[Start]',
            customSystemPrompt: '',
            debugDumpLastPayload: false,
          },
        },
      },
    },
  };
}

/**
 * Generate 100% pure-ASCII + CRLF `.cmd` wrappers on Windows (using `:portable` / `:done` `goto` labels
 * rather than parenthesized `if (...)` blocks so directory paths or `%*` arguments containing `)`,
 * `[`, `]`, `&`, spaces, or CJK characters never break `cmd.exe`) or LF `.sh` wrappers on macOS/Linux.
 */
export function writeLauncherScripts({ baseDir, port, lang = 'en', platform = process.platform }) {
  const safePort = parseListenPort(port, 18789);
  const safeLang = normalizeUiLang(lang) || 'en';
  const stateDir = path.join(baseDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const langFilePath = path.join(stateDir, '.ui-lang');
  fs.writeFileSync(langFilePath, `${safeLang}\n`, { encoding: 'utf8', mode: 0o600 });
  if (platform !== 'win32') {
    try {
      fs.chmodSync(stateDir, 0o700);
      fs.chmodSync(langFilePath, 0o600);
    } catch {
      /* ignore */
    }
  }

  if (platform === 'win32') {
    const buildWinCmd = (mode, pauseAfter = true, customTitle = '') => {
      const lines = [
        '@echo off',
        'setlocal',
        'chcp 65001 >nul 2>&1',
        ...(customTitle ? [`title ${customTitle}`] : []),
        'if exist "%~dp0runtime\\node\\node.exe" goto :portable',
        `node "%~dp0scripts\\launcher.mjs" ${mode} %*`,
        'goto :done',
        ':portable',
        `"%~dp0runtime\\node\\node.exe" "%~dp0scripts\\launcher.mjs" ${mode} %*`,
        ':done',
        'set "EXIT_CODE=%ERRORLEVEL%"',
        ...(pauseAfter ? ['echo.', 'pause'] : []),
        'exit /b %EXIT_CODE%',
        '',
      ];
      return lines.join('\r\n');
    };

    fs.writeFileSync(path.join(baseDir, '1_Login_Google_Ultra.cmd'), buildWinCmd('login', true), 'ascii');
    fs.writeFileSync(
      path.join(baseDir, '2_Start_ST_Gateway.cmd'),
      buildWinCmd('gateway', true, `OpenClaw ST Pure Gateway (127.0.0.1:${safePort})`),
      'ascii'
    );
    fs.writeFileSync(path.join(baseDir, '3_Open_Control_UI.cmd'), buildWinCmd('dashboard', true), 'ascii');
    fs.writeFileSync(path.join(baseDir, '4_OpenClaw_CLI.cmd'), buildWinCmd('cli', false), 'ascii');
  } else {
    const buildPosixSh = mode =>
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
        'if [[ -x "$BASE_DIR/runtime/node/bin/node" ]]; then',
        `  exec "$BASE_DIR/runtime/node/bin/node" "$BASE_DIR/scripts/launcher.mjs" ${mode} "$@"`,
        'else',
        `  exec node "$BASE_DIR/scripts/launcher.mjs" ${mode} "$@"`,
        'fi',
        '',
      ].join('\n');

    for (const [name, mode] of [
      ['1_login_google_ultra.sh', 'login'],
      ['2_start_st_gateway.sh', 'gateway'],
      ['3_open_control_ui.sh', 'dashboard'],
      ['4_openclaw_cli.sh', 'cli'],
    ]) {
      const shPath = path.join(baseDir, name);
      fs.writeFileSync(shPath, buildPosixSh(mode), { encoding: 'utf8', mode: 0o755 });
      try {
        fs.chmodSync(shPath, 0o755);
      } catch {
        /* ignore */
      }
    }
  }
}

async function runInteractiveWizard() {
  assertSupportedNodeRuntime(process.version);

  const args = parseCliArgs(process.argv.slice(2));
  const rl =
    !args.yes && process.stdin.isTTY
      ? readline.createInterface({ input: process.stdin, output: process.stdout })
      : null;

  try {
    let lang = normalizeUiLang(args.lang);
    if (!lang) {
      const defLang = detectSystemLang();
      if (rl) {
        console.log('============================================================================');
        console.log('  Select Language / 言語を選択 / 请选择语言:');
        console.log('    [1] English   [2] 日本語   [3] 简体中文');
        console.log('============================================================================');
        const ans = (
          await rl.question(`Choice [default: ${defLang === 'zh' ? '3' : defLang === 'ja' ? '2' : '1'}]: `)
        ).trim();
        lang = normalizeUiLang(ans) || defLang;
      } else {
        lang = defLang;
      }
    }

    const t = I18N[lang] || I18N.en;
    console.log(`\n=== ${t.banner} ===\n`);

    let proxyUrl = args.proxy;
    if (proxyUrl === undefined) {
      const detectedProxy = await detectDefaultProxy();
      if (rl) {
        while (proxyUrl === undefined) {
          const ans = (await rl.question(`${t.askProxy} [${detectedProxy}]: `)).trim();
          try {
            proxyUrl = normalizeProxyInput(ans || detectedProxy);
          } catch {
            console.error(`[!] ${t.invalidProxy}`);
          }
        }
      } else {
        proxyUrl = normalizeProxyInput(detectedProxy);
      }
    }

    let port = args.port ?? null;
    if (port === null) {
      if (rl) {
        while (port === null) {
          const ans = (await rl.question(`${t.askPort} [18789]: `)).trim();
          if (!ans) {
            port = 18789;
          } else {
            const parsed = parseListenPort(ans, null);
            if (parsed !== null) {
              port = parsed;
            } else {
              console.error(`[!] ${t.invalidPort}`);
            }
          }
        }
      } else {
        port = 18789;
      }
    }

    const baseDir = args.targetDir;
    const appDir = path.join(baseDir, 'app');
    const stateDir = path.join(baseDir, 'state');
    const workspaceDir = path.join(baseDir, 'workspace-empty');
    const existingCfgPath = path.join(stateDir, 'openclaw.json');

    let defaultToken = '';
    try {
      if (fs.existsSync(existingCfgPath)) {
        const rawPrev = fs.readFileSync(existingCfgPath, 'utf8').replace(/^\uFEFF/, '');
        const prev = JSON.parse(rawPrev);
        const existingToken =
          typeof prev?.gateway?.auth?.token === 'string' ? prev.gateway.auth.token.trim() : '';
        if (isValidAuthToken(existingToken)) {
          defaultToken = existingToken;
        }
      }
    } catch {
      /* ignore unreadable or corrupted prior config during fresh regeneration */
    }
    if (!defaultToken) {
      defaultToken = generateRandomApiToken();
    }

    let token = args.token;
    if (!token) {
      if (rl) {
        while (!token) {
          const ans = (await rl.question(`${t.askToken} [${defaultToken}]: `)).trim();
          const candidate = ans || defaultToken;
          if (isValidAuthToken(candidate)) {
            token = candidate;
          } else {
            console.error(`[!] ${t.invalidToken}`);
          }
        }
      } else {
        token = defaultToken;
      }
    }

    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(workspaceDir, 'main'), { recursive: true });
    if (!IS_WIN) {
      try {
        fs.chmodSync(stateDir, 0o700);
      } catch {
        /* ignore */
      }
    }

    const appPkgPath = path.join(appDir, 'package.json');
    if (!fs.existsSync(appPkgPath)) {
      fs.writeFileSync(
        appPkgPath,
        JSON.stringify({ name: 'openclaw-portable-app', private: true, version: '1.0.0' }, null, 2) + '\n',
        'utf8'
      );
    }

    if (!args.skipInstall) {
      const ocEntry = path.join(appDir, 'node_modules', 'openclaw', 'openclaw.mjs');
      const installEnv = buildSanitizedProxyEnv(process.env, {
        proxyUrl,
        prependPaths: [path.dirname(process.execPath)],
        includeNpmProxyConfig: true,
      });

      if (!fs.existsSync(ocEntry) || args.latest) {
        const pkgSpec = args.latest ? 'openclaw@latest' : VERIFIED_OPENCLAW_SPEC;
        console.log(`\n[*] ${t.installing}`);
        const { result: res, npmCliPath } = runBundledNpm(
          ['install', pkgSpec, '--no-audit', '--no-fund'],
          { cwd: appDir, env: installEnv, execPath: process.execPath }
        );
        if (res.error || res.status !== 0) {
          const detail = res.error ? res.error.message : `status ${res.status}`;
          throw new Error(`npm install ${pkgSpec} failed (${detail})`);
        }
        ensureOpenClawPostinstall({
          appDir,
          execPath: process.execPath,
          env: installEnv,
          npmCliPath,
        });
        console.log(`[+] ${t.installedOk}`);
      } else {
        const resolved = resolveBundledNpmInvocation({ execPath: process.execPath, env: installEnv });
        ensureOpenClawPostinstall({
          appDir,
          execPath: process.execPath,
          env: installEnv,
          npmCliPath: resolved.npmCliPath,
        });
      }
    }

    console.log(`[*] ${t.writingCfg}`);
    const cfg = buildOpenClawConfig({ baseDir, port, token, proxyUrl });
    const outCfgPath = path.join(stateDir, 'openclaw.json');
    fs.writeFileSync(outCfgPath, JSON.stringify(cfg, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    if (!IS_WIN) {
      try {
        fs.chmodSync(outCfgPath, 0o600);
      } catch {
        /* ignore */
      }
    }
    writeLauncherScripts({ baseDir, port, lang });

    console.log('\n============================================================================');
    console.log(`  ${t.doneTitle}`);
    console.log('----------------------------------------------------------------------------');
    console.log(`  ${IS_WIN ? t.step1Win : t.step1Posix}`);
    console.log(`  ${IS_WIN ? t.step2Win : t.step2Posix}`);
    console.log(`  ${t.step3}`);
    console.log(`  ${t.apiUrlLabel} : http://127.0.0.1:${port}/v1`);
    console.log(`  ${t.apiKeyLabel} : ${token}`);
    console.log(`  ${t.modelHint}`);
    console.log('============================================================================\n');
  } finally {
    rl?.close();
  }
}

if (isDirectModuleExecution(process.argv[1], __filename)) {
  runInteractiveWizard().catch(err => {
    console.error('[Setup Error]', err.message || err);
    process.exit(1);
  });
}
