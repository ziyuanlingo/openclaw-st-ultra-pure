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
  'update_plan',
  'progress_card',
];

export function extractExpectedOpenClawVersion(spec = VERIFIED_OPENCLAW_SPEC) {
  const raw = String(spec ?? '').trim();
  const atIdx = raw.lastIndexOf('@');
  return atIdx > 0 ? raw.slice(atIdx + 1).trim() : '';
}

export function compareOpenClawVersions(verA, verB) {
  const parseVer = raw => {
    const s = String(raw ?? '').trim().replace(/^v/i, '');
    if (!s) return null;
    const [corePart, ...preParts] = s.split('-');
    const coreStrs = corePart.split('.');
    if (coreStrs.some(seg => !/^\d+$/.test(seg))) return null;
    return {
      core: coreStrs.map(Number),
      pre: preParts.join('-'),
    };
  };
  const a = parseVer(verA);
  const b = parseVer(verB);
  if (!a || !b) return Number.NaN;
  const len = Math.max(a.core.length, b.core.length);
  for (let i = 0; i < len; i++) {
    const av = a.core[i] ?? 0;
    const bv = b.core[i] ?? 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  if (!a.pre && !b.pre) return 0;
  if (!a.pre && b.pre) return 1;
  if (a.pre && !b.pre) return -1;
  return a.pre.localeCompare(b.pre);
}

export function shouldRollbackHigherVersion(answer) {
  const s = String(answer ?? '').trim().toLowerCase();
  return s === 'y' || s === 'yes';
}

export function decideOpenClawInstallAction({
  hasEntry,
  installedVer = '',
  expectedVer = extractExpectedOpenClawVersion(VERIFIED_OPENCLAW_SPEC),
  latest = false,
  isInteractive = false,
  rollbackAnswer = '',
} = {}) {
  if (!hasEntry || latest) {
    return { action: 'install', reason: latest ? 'latest-requested' : 'missing-install' };
  }
  if (!expectedVer || installedVer === expectedVer) {
    return { action: 'keep', reason: 'matched-baseline' };
  }
  const cmp = compareOpenClawVersions(installedVer, expectedVer);
  if (cmp > 0) {
    if (isInteractive) {
      return shouldRollbackHigherVersion(rollbackAnswer)
        ? { action: 'install', reason: 'user-confirmed-rollback' }
        : { action: 'keep', reason: 'user-kept-newer' };
    }
    // Non-interactive (`-y`) preserves a user's intentionally newer installation instead of silently downgrading.
    return { action: 'keep', reason: 'non-interactive-kept-newer' };
  }
  return { action: 'install', reason: Number.isNaN(cmp) ? 'unparseable-version' : 'older-than-baseline' };
}

export function atomicWriteFileSync(targetPath, content, options = {}) {
  const encoding = typeof options === 'string' ? options : options.encoding ?? 'utf8';
  const mode = typeof options === 'object' && options !== null ? options.mode : undefined;
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`
  );
  try {
    fs.writeFileSync(tmpPath, content, mode !== undefined ? { encoding, mode } : { encoding });
    if (!IS_WIN && mode !== undefined) {
      try {
        fs.chmodSync(tmpPath, mode);
      } catch {
        /* ignore */
      }
    }
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    throw err;
  }
}

export function readInstalledOpenClawVersion(appDir) {
  try {
    const ocPkgPath = path.join(appDir, 'node_modules', 'openclaw', 'package.json');
    if (!fs.existsSync(ocPkgPath)) return '';
    const pkg = JSON.parse(stripUtf8Bom(fs.readFileSync(ocPkgPath, 'utf8')));
    return typeof pkg?.version === 'string' ? pkg.version.trim() : '';
  } catch {
    return '';
  }
}

export function stripUtf8Bom(text) {
  return String(text ?? '').replace(/^\uFEFF/, '');
}

export function generateRandomApiToken() {
  return `st-oc-${crypto.randomBytes(18).toString('base64url')}`;
}

/**
 * Matches OpenClaw 2026.12+ exact `engines.node` requirement: `>=24.16.0 <25 || >=26.1.0`
 * (rejects v25.x, v26.0.x, and pre-release builds due to `node:sqlite` incompatibilities).
 */
export function isSupportedNodeVersion(versionStr) {
  const m = String(versionStr ?? '')
    .trim()
    .match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const maj = Number(m[1]);
  const min = Number(m[2]);
  if (maj === 24 && min >= 16) return true;
  if (maj === 26 && min >= 1) return true;
  if (maj > 26) return true;
  return false;
}

export function assertSupportedNodeRuntime(versionStr = process.version) {
  if (!isSupportedNodeVersion(versionStr)) {
    throw new Error(
      `Unsupported Node.js runtime ${versionStr}. OpenClaw requires Node.js >=24.16.0 <25 || >=26.1.0.`
    );
  }
}

export function parseListenPort(raw, ...rest) {
  const fallback = rest.length > 0 ? rest[0] : 18789;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (fallback === undefined) {
      throw new Error('Listen port cannot be empty (expected integer 1..65535).');
    }
    return fallback;
  }
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) {
    if (fallback === undefined) {
      throw new Error(`Invalid listen port "${raw}" (expected integer 1..65535).`);
    }
    return fallback;
  }
  const num = Number(s);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    if (fallback === undefined) {
      throw new Error(`Listen port out of range: "${raw}" (expected 1..65535).`);
    }
    return fallback;
  }
  return num;
}

/**
 * Normalize and strictly validate an outbound HTTP/HTTPS proxy URL aligned with OpenClaw's `ProxyConfigSchema`:
 * - Empty / `"none"` / `"direct"` -> `""`
 * - Bare `host:port`, bare IPv6 `[::1]:7890`, or bare `user:pass@host:port` -> prepends `http://`
 * - Rejects `socks5://` (unsupported by OpenClaw `ProxyConfigSchema`), invalid ports (`0`, `>65535`), and garbage strings.
 */
export function normalizeProxyInput(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.toLowerCase() === 'none' || s.toLowerCase() === 'direct') return '';

  if (/^socks\d*[a-z]*:\/\//i.test(s)) {
    throw new Error(
      `Unsupported proxy protocol in "${s}": OpenClaw ProxyConfigSchema only accepts http:// or https:// URLs (e.g. http://127.0.0.1:7890 or http://127.0.0.1:10809).`
    );
  }

  let candidate = s;
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(candidate)) {
    if (
      /^(?:[^/\s@]+@)?(?:\[[0-9a-fA-F:]+\]|[A-Za-z0-9._-]+):\d+$/.test(candidate)
    ) {
      candidate = `http://${candidate}`;
    } else {
      throw new Error(
        `Invalid proxy URL "${s}". Expected http://host:port, https://host:port, [::1]:7890, or "none".`
      );
    }
  }

  const explicitPortMatch = candidate.match(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^/?#@]*@)?(?:\[[^\]]+\]|[^/:?#]+):(\d+)(?:[/?#]|$)/);
  if (explicitPortMatch) {
    const pNum = Number(explicitPortMatch[1]);
    if (!Number.isInteger(pNum) || pNum < 1 || pNum > 65535) {
      throw new Error(`Invalid proxy port in "${s}" (expected 1..65535).`);
    }
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(
      `Invalid proxy URL "${s}". Expected http://host:port, https://host:port, [::1]:7890, or "none".`
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(
      `Invalid proxy protocol "${parsed.protocol}" in "${s}". Only http:// and https:// are supported.`
    );
  }
  if (!parsed.hostname) {
    throw new Error(`Proxy URL "${s}" is missing a valid hostname.`);
  }
  if (parsed.port) {
    const pNum = Number(parsed.port);
    if (!Number.isInteger(pNum) || pNum < 1 || pNum > 65535) {
      throw new Error(`Invalid proxy port "${parsed.port}" in "${s}" (expected 1..65535).`);
    }
  }

  // Strip trailing slash only when path is bare `/` with no query/hash for clean config representation
  if (parsed.pathname === '/' && !parsed.search && !parsed.hash && !candidate.endsWith('/')) {
    return parsed.toString().replace(/\/$/, '');
  }
  return parsed.toString();
}

export function formatProxyForDisplay(proxyUrl) {
  const s = String(proxyUrl ?? '').trim();
  if (!s) return 'Direct';
  try {
    const u = new URL(s);
    if (u.password) {
      u.password = '***';
    }
    const formatted = u.toString();
    return u.pathname === '/' && !u.search && !u.hash && !s.endsWith('/')
      ? formatted.replace(/\/$/, '')
      : formatted;
  } catch {
    return s.replace(/(:\/\/[^:/?#\s]+:)[^@/?#\s]+(@)/, '$1***$2');
  }
}

export function buildSanitizedProxyEnv(baseEnv, proxyUrl) {
  const env = {};
  const pathValues = [];

  for (const [k, v] of Object.entries(baseEnv || {})) {
    const lower = k.toLowerCase();
    if (
      lower === 'http_proxy' ||
      lower === 'https_proxy' ||
      lower === 'all_proxy' ||
      lower === 'no_proxy' ||
      lower === 'cgi_http_proxy' ||
      lower === 'npm_config_proxy' ||
      lower === 'npm_config_https_proxy' ||
      lower.startsWith('openclaw_proxy')
    ) {
      continue;
    }
    if (lower === 'path') {
      if (typeof v === 'string' && v.length > 0) pathValues.push(v);
      continue;
    }
    env[k] = v;
  }

  if (pathValues.length > 0) {
    env.PATH = pathValues.join(path.delimiter);
  }

  const cleanProxy = normalizeProxyInput(proxyUrl);
  if (cleanProxy) {
    env.HTTP_PROXY = cleanProxy;
    env.http_proxy = cleanProxy;
    env.HTTPS_PROXY = cleanProxy;
    env.https_proxy = cleanProxy;
    env.npm_config_proxy = cleanProxy;
    env.npm_config_https_proxy = cleanProxy;
  }
  env.NO_PROXY = 'localhost,127.0.0.1,::1';
  env.no_proxy = 'localhost,127.0.0.1,::1';
  return env;
}

/**
 * Locate `npm-cli.js` bundled next to `node` or on `PATH` so npm is ALWAYS invoked with `shell: false`—
 * completely eliminating Node `[DEP0190]` warnings and special-character (`&`, `(`, `)`) injection hazards.
 */
export function resolveBundledNpmInvocation(nodeExecPath = process.execPath, env = process.env) {
  const nodeDir = path.dirname(nodeExecPath);
  const candidates = [
    path.join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];

  const pathVar = env?.PATH || env?.Path || '';
  for (const dir of String(pathVar).split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    candidates.push(path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }

  for (const c of candidates) {
    if (fs.existsSync(c)) {
      return { command: nodeExecPath, prefixArgs: [c], npmCliPath: c, shell: false };
    }
  }

  if (IS_WIN) {
    const comspec = env?.ComSpec || env?.COMSPEC || path.join(env?.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    return {
      command: comspec,
      prefixArgs: ['/d', '/s', '/c', 'npm.cmd'],
      npmCliPath: '',
      shell: false,
      windowsCmdFallback: true,
    };
  }
  return { command: 'npm', prefixArgs: [], npmCliPath: '', shell: false };
}

export function runBundledNpm(args, { cwd, env = process.env, nodeExecPath = process.execPath, stdio = 'inherit' } = {}) {
  const inv = resolveBundledNpmInvocation(nodeExecPath, env);
  if (inv.windowsCmdFallback) {
    for (const a of args) {
      if (/[&|<>^%\r\n"]/.test(String(a))) {
        throw new Error(`Unsafe argument character for Windows cmd fallback: ${a}`);
      }
    }
    const cmdLine = `"npm.cmd ${args.map(a => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}"`;
    return spawnSync(inv.command, ['/d', '/s', '/c', cmdLine], {
      cwd,
      env,
      stdio,
      shell: false,
      windowsVerbatimArguments: true,
    });
  }
  return spawnSync(inv.command, [...inv.prefixArgs, ...args], {
    cwd,
    env,
    stdio,
    shell: false,
  });
}

export function ensureOpenClawPostinstall(appDir, nodeExecPath = process.execPath, env = process.env) {
  const ocRoot = path.join(appDir, 'node_modules', 'openclaw');
  if (!fs.existsSync(ocRoot)) return;
  const pendingMarker = path.join(ocRoot, '.openclaw-lifecycle-pending');
  const installGuard = path.join(ocRoot, 'dist', 'openclaw-install-guard');
  const postinstallScript = path.join(ocRoot, 'scripts', 'postinstall-bundled-plugins.mjs');
  if ((fs.existsSync(pendingMarker) || !fs.existsSync(installGuard)) && fs.existsSync(postinstallScript)) {
    const npmInv = resolveBundledNpmInvocation(nodeExecPath, env);
    const childEnv = {
      ...env,
      ...(npmInv.npmCliPath ? { npm_execpath: npmInv.npmCliPath } : {}),
    };
    const res = spawnSync(nodeExecPath, [postinstallScript], {
      cwd: ocRoot,
      env: childEnv,
      stdio: 'inherit',
      shell: false,
    });
    if (res.error) {
      throw res.error;
    }
    if (res.status !== 0) {
      throw new Error(`OpenClaw postinstall script exited with status ${res.status}`);
    }
  }
}

const I18N = {
  en: {
    banner: 'OpenClaw x SillyTavern (Google AI Ultra) — Zero-Overhead Setup Wizard (v1.0.13)',
    askProxy: 'Outbound HTTP proxy URL (press Enter for default, or type "none" for direct connection)',
    invalidProxy:
      'Invalid proxy URL. Use http://127.0.0.1:7890, http://127.0.0.1:10809, [::1]:7890, or "none" (socks5:// is not supported by OpenClaw).',
    askPort: 'Local Gateway listen port',
    invalidPort: 'Invalid listen port. Please enter an integer between 1 and 65535.',
    askToken: 'Local API Bearer Key for SillyTavern',
    askRollback: (cur, base) =>
      `Newer openclaw (${cur}) is currently installed. Roll back to verified baseline (${base})? [y/N]: `,
    keepNewerVer: cur => `Keeping currently installed openclaw (${cur}).`,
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
    keyRedactNote: '(keep secret — redact before sharing screenshots)',
    modelHint: '   - Click Connect and pick any openclaw/st-gemini-* model + thinking tier from the dropdown!',
  },
  ja: {
    banner: 'OpenClaw x SillyTavern (Google AI Ultra) — ゼロオーバーヘッド自動構築ウィザード (v1.0.13)',
    askProxy: '外部接続用 HTTP プロキシ URL（Enter で既定値、直接接続する場合は "none" と入力）',
    invalidProxy:
      '無効なプロキシ URL です。http://127.0.0.1:7890、http://127.0.0.1:10809、[::1]:7890、または "none" を入力してください（socks5:// は非対応）。',
    askPort: 'ローカル Gateway 待受ポート番号',
    invalidPort: '無効なポート番号です。1〜65535 の整数を入力してください。',
    askToken: 'SillyTavern 接続用ローカル API キー',
    askRollback: (cur, base) =>
      `検証済みベースライン (${base}) より新しい openclaw (${cur}) が検出されました。ベースライン (${base}) にロールバックしますか？ [y/N]: `,
    keepNewerVer: cur => `現在の openclaw (${cur}) をそのまま維持します。`,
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
    keyRedactNote: '（※秘密情報：スクショ共有時は必ず伏せてください）',
    modelHint: '   - Connect を押すと、モデル一覧から openclaw/st-gemini-*（思考レベル別）をそのまま選択できます！',
  },
  zh: {
    banner: 'OpenClaw x SillyTavern (Google AI Ultra) — 酒馆零底座透明反代一键部署向导 (v1.0.13)',
    askProxy: '外网 HTTP 代理地址（直接回车使用默认值；海外直连无需代理请输入 "none"）',
    invalidProxy:
      '代理地址格式无效：请填写 http://127.0.0.1:7890、http://127.0.0.1:10809、[::1]:7890 或 "none"（OpenClaw 仅支持 HTTP/HTTPS 代理，v2rayN 请填 HTTP 端口如 10809）。',
    askPort: '本地反代网关监听端口',
    invalidPort: '监听端口无效：请输入 1 到 65535 之间的整数端口号。',
    askToken: '本地酒馆连接密钥 (API Key)',
    askRollback: (cur, base) =>
      `检测到当前已安装更新版本的 openclaw (${cur})，是否回退至经兼容性验证的稳定基线 (${base})？[y/N]: `,
    keepNewerVer: cur => `已保留当前安装的 openclaw (${cur})。`,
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
    keyRedactNote: '（请勿外泄，截屏求助请注意打码）',
    modelHint: '   - 点击 Connect 连接后，直接在模型下拉菜单点选任意 openclaw/st-gemini-* 模型与思考档位即可！',
  },
};

function normalizeSupportedLang(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'en') return 'en';
  if (s === 'ja' || s === 'jp') return 'ja';
  if (s === 'zh' || s === 'zh-cn' || s === 'zh_cn') return 'zh';
  throw new Error(`Unsupported --lang value "${raw}" (expected: en, ja, or zh).`);
}

export function parseCliArgs(argv) {
  const out = {
    lang: '',
    proxy: undefined,
    port: undefined,
    token: undefined,
    yes: false,
    skipInstall: false,
    latest: false,
    targetDir: REPO_ROOT,
  };

  const readRequiredVal = (flag, idx) => {
    if (idx + 1 >= argv.length) {
      throw new Error(`Missing value for CLI option ${flag}`);
    }
    return argv[idx + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '-y' || arg === '--yes') {
      out.yes = true;
    } else if (arg === '--skip-install') {
      out.skipInstall = true;
    } else if (arg === '--latest') {
      out.latest = true;
    } else if (arg.startsWith('--lang=')) {
      out.lang = normalizeSupportedLang(arg.slice(7));
    } else if (arg === '--lang') {
      out.lang = normalizeSupportedLang(readRequiredVal('--lang', i));
      i++;
    } else if (arg.startsWith('--proxy=')) {
      out.proxy = normalizeProxyInput(arg.slice(8));
    } else if (arg === '--proxy') {
      out.proxy = normalizeProxyInput(readRequiredVal('--proxy', i));
      i++;
    } else if (arg.startsWith('--port=')) {
      out.port = parseListenPort(arg.slice(7), undefined);
    } else if (arg === '--port') {
      out.port = parseListenPort(readRequiredVal('--port', i), undefined);
      i++;
    } else if (arg.startsWith('--token=')) {
      const tok = arg.slice(8).trim();
      if (!tok) throw new Error('--token cannot be empty.');
      out.token = tok;
    } else if (arg === '--token') {
      const tok = String(readRequiredVal('--token', i)).trim();
      if (!tok) throw new Error('--token cannot be empty.');
      out.token = tok;
      i++;
    } else if (arg.startsWith('--target-dir=')) {
      const dir = arg.slice(13).trim();
      if (!dir) throw new Error('--target-dir cannot be empty.');
      out.targetDir = path.resolve(dir);
    } else if (arg === '--target-dir') {
      const dir = String(readRequiredVal('--target-dir', i)).trim();
      if (!dir) throw new Error('--target-dir cannot be empty.');
      out.targetDir = path.resolve(dir);
      i++;
    } else {
      throw new Error(`Unknown CLI option: ${arg}`);
    }
  }
  return out;
}

function detectSystemLang() {
  const raw = (process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || '').toLowerCase();
  if (raw.startsWith('ja')) return 'ja';
  if (raw.startsWith('zh')) return 'zh';
  return 'en';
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
    socket.unref?.();
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, '127.0.0.1');
  });
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

// Prioritize `10809` (v2rayN HTTP) over `10808` (pure SOCKS5 on older v2rayN; mixed on newer builds)
// and omit `1080` (pure SOCKS5, incompatible with OpenClaw's HTTP/HTTPS `ProxyConfigSchema`).
export const DEFAULT_PROXY_PROBE_PORTS = [7890, 10809, 10808, 7897, 2080];

export const PORTABLE_KIT_ASSET_RELPATHS = [
  'plugins/st-ultra-pure/index.mjs',
  'plugins/st-ultra-pure/package.json',
  'plugins/st-ultra-pure/openclaw.plugin.json',
  'scripts/setup.mjs',
  'scripts/launcher.mjs',
  'scripts/bootstrap.ps1',
  'setup.cmd',
  'setup.sh',
];

async function detectDefaultProxy() {
  const rawEnvCandidate =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    '';
  if (rawEnvCandidate.trim()) {
    try {
      const envProxy = normalizeProxyInput(rawEnvCandidate);
      if (envProxy) return envProxy;
    } catch {
      // Silently ignore unsupported `socks5://` or malformed ambient env vars and fall back to HTTP port probing
    }
  }
  const results = await Promise.all(DEFAULT_PROXY_PROBE_PORTS.map(p => probeLocalPort(p)));
  const hitIdx = results.findIndex(Boolean);
  if (hitIdx !== -1) {
    return `http://127.0.0.1:${DEFAULT_PROXY_PROBE_PORTS[hitIdx]}`;
  }
  return 'none';
}

export async function resolveInitialProxyChoice(existingCfg, detectFn = detectDefaultProxy) {
  if (isPlainObject(existingCfg)) {
    try {
      if (existingCfg?.proxy?.enabled !== false && typeof existingCfg?.proxy?.proxyUrl === 'string') {
        const saved = normalizeProxyInput(existingCfg.proxy.proxyUrl);
        if (saved) return saved;
      }
    } catch {
      return detectFn();
    }
    // Existing valid `openclaw.json` without an enabled `proxy` block means the user previously
    // chose `"none"` (direct connection)—preserve `"none"` instead of re-probing local ports!
    return 'none';
  }
  return detectFn();
}

export function sanitizePluginUserConfig(existingPluginConfig) {
  const src = isPlainObject(existingPluginConfig) ? existingPluginConfig : {};
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    interceptAllOpenAiRequests:
      typeof src.interceptAllOpenAiRequests === 'boolean' ? src.interceptAllOpenAiRequests : true,
    unfoldMultiTurnHistory:
      typeof src.unfoldMultiTurnHistory === 'boolean' ? src.unfoldMultiTurnHistory : true,
    firstTurnPlaceholder:
      typeof src.firstTurnPlaceholder === 'string' && src.firstTurnPlaceholder.trim()
        ? src.firstTurnPlaceholder
        : '[Start]',
    customSystemPrompt: typeof src.customSystemPrompt === 'string' ? src.customSystemPrompt : '',
    debugDumpLastPayload: typeof src.debugDumpLastPayload === 'boolean' ? src.debugDumpLastPayload : false,
    sseKeepAliveSeconds:
      typeof src.sseKeepAliveSeconds === 'number' && Number.isFinite(src.sseKeepAliveSeconds)
        ? src.sseKeepAliveSeconds <= 0
          ? 0
          : Math.min(3600, Math.floor(src.sseKeepAliveSeconds))
        : 15,
  };
}

export function syncPortableAssetsToTargetDir(baseDir, repoRoot = REPO_ROOT) {
  const resolvedTarget = path.resolve(baseDir);
  const resolvedRepo = path.resolve(repoRoot);
  fs.mkdirSync(resolvedTarget, { recursive: true });

  let sameDir = false;
  try {
    const realTarget = fs.realpathSync(resolvedTarget);
    const realRepo = fs.realpathSync(resolvedRepo);
    sameDir = IS_WIN ? realTarget.toLowerCase() === realRepo.toLowerCase() : realTarget === realRepo;
  } catch {
    sameDir = IS_WIN ? resolvedTarget.toLowerCase() === resolvedRepo.toLowerCase() : resolvedTarget === resolvedRepo;
  }

  if (sameDir) {
    return { synced: false, copiedFiles: [] };
  }

  const copiedFiles = [];
  for (const rel of PORTABLE_KIT_ASSET_RELPATHS) {
    const src = path.join(resolvedRepo, ...rel.split('/'));
    if (!fs.existsSync(src)) continue;
    const dst = path.join(resolvedTarget, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    if (!IS_WIN && rel.endsWith('.sh')) {
      try {
        fs.chmodSync(dst, 0o755);
      } catch {
        /* ignore */
      }
    }
    copiedFiles.push(rel);
  }
  return { synced: true, copiedFiles };
}

export function buildOpenClawConfig({
  baseDir,
  port = 18789,
  token,
  proxyUrl = '',
  existingPluginConfig = null,
}) {
  const normBase = path.resolve(baseDir).replace(/\\/g, '/');
  const workspacePath = `${normBase}/workspace-empty`;
  const pluginPath = `${normBase}/plugins/st-ultra-pure`;
  const safePort = parseListenPort(port, 18789);
  const safeToken = typeof token === 'string' && token.trim() ? token.trim() : generateRandomApiToken();
  const safeProxy = normalizeProxyInput(proxyUrl);

  return {
    gateway: {
      mode: 'local',
      resources: {
        profile: 'lean',
      },
      port: safePort,
      bind: 'loopback',
      auth: {
        mode: 'token',
        token: safeToken,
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
    ...(safeProxy
      ? {
          proxy: {
            enabled: true,
            proxyUrl: safeProxy,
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
      // Explicit built-in group denylist (never `"*"`!) so OpenClaw built-in tools are 100% disabled
      // while SillyTavern's own client `tools` / `tool_choice` (anti-truncation) pass through 100% intact!
      deny: [...BUILTIN_TOOL_DENYLIST],
      toolSearch: false,
      codeMode: false,
      swarm: false,
      updatePlan: false,
    },
    models: {
      providers: {
        google: {
          // Override OpenClaw's hardcoded 120s cloud LLM idle/first-event watchdog for long context + tool_calls.
          timeoutSeconds: 1800,
        },
      },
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
          workspace: workspacePath,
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
          config: sanitizePluginUserConfig(existingPluginConfig),
        },
      },
    },
  };
}

/**
 * Generate 100% pure-ASCII + CRLF `.cmd` wrappers on Windows (using `goto` labels rather than
 * parenthesized `if (...)` blocks so directory paths or `%*` arguments containing `)` never break `cmd.exe`)
 * or `.sh` wrappers on macOS/Linux.
 */
export function writeLauncherScripts({ baseDir, port, lang = 'en', platform = process.platform }) {
  const safePort = parseListenPort(port, 18789);
  const stateDir = path.join(baseDir, 'state');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  atomicWriteFileSync(path.join(stateDir, '.ui-lang'), `${lang}\n`, { encoding: 'utf8', mode: 0o600 });

  if (platform === 'win32') {
    const buildWinCmd = (mode, pauseAfter = true, customTitle = '') => {
      const lines = [
        '@echo off',
        'setlocal',
        'chcp 65001 >nul',
        ...(customTitle ? [`title ${customTitle}`] : []),
        'if exist "%~dp0runtime\\node\\node.exe" goto :portable',
        `node "%~dp0scripts\\launcher.mjs" ${mode} %*`,
        'set "OC_EXIT=%ERRORLEVEL%"',
        'goto :done',
        ':portable',
        `"%~dp0runtime\\node\\node.exe" "%~dp0scripts\\launcher.mjs" ${mode} %*`,
        'set "OC_EXIT=%ERRORLEVEL%"',
        ':done',
        ...(pauseAfter
          ? ['if defined CI goto :quit', 'if defined OPENCLAW_NO_PAUSE goto :quit', 'echo.', 'pause']
          : []),
        ':quit',
        'endlocal & exit /b %OC_EXIT%',
        '',
      ];
      return lines.join('\r\n');
    };

    atomicWriteFileSync(path.join(baseDir, '1_Login_Google_Ultra.cmd'), buildWinCmd('login', true), 'ascii');
    atomicWriteFileSync(
      path.join(baseDir, '2_Start_ST_Gateway.cmd'),
      buildWinCmd('gateway', true, `OpenClaw ST Pure Gateway 127.0.0.1:${safePort}`),
      'ascii'
    );
    atomicWriteFileSync(path.join(baseDir, '3_Open_Control_UI.cmd'), buildWinCmd('dashboard', true), 'ascii');
    atomicWriteFileSync(path.join(baseDir, '4_OpenClaw_CLI.cmd'), buildWinCmd('cli', false), 'ascii');
  } else {
    const buildPosixSh = mode =>
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'BASE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
        'if [[ -x "$BASE_DIR/runtime/node/bin/node" ]]; then',
        `  exec "$BASE_DIR/runtime/node/bin/node" "$BASE_DIR/scripts/launcher.mjs" ${mode} \${1+"$@"}`,
        'else',
        `  exec node "$BASE_DIR/scripts/launcher.mjs" ${mode} \${1+"$@"}`,
        'fi',
        '',
      ].join('\n');

    for (const [name, mode] of [
      ['1_login_google_ultra.sh', 'login'],
      ['2_start_st_gateway.sh', 'gateway'],
      ['3_open_control_ui.sh', 'dashboard'],
      ['4_openclaw_cli.sh', 'cli'],
    ]) {
      atomicWriteFileSync(path.join(baseDir, name), buildPosixSh(mode), { encoding: 'utf8', mode: 0o755 });
    }
  }
}

export function isDirectModuleExecution(argv1 = process.argv[1], moduleFilename = __filename) {
  if (!argv1) return false;
  try {
    const a = fs.realpathSync(path.resolve(argv1));
    const b = fs.realpathSync(path.resolve(moduleFilename));
    return IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    const a = path.resolve(argv1);
    const b = path.resolve(moduleFilename);
    return IS_WIN ? a.toLowerCase() === b.toLowerCase() : a === b;
  }
}

async function runInteractiveWizard() {
  assertSupportedNodeRuntime(process.version);

  const args = parseCliArgs(process.argv.slice(2));
  const rl = !args.yes && process.stdin.isTTY ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;

  try {
    const baseDir = args.targetDir;
    const appDir = path.join(baseDir, 'app');
    const stateDir = path.join(baseDir, 'state');
    const workspaceDir = path.join(baseDir, 'workspace-empty');
    const existingCfgPath = path.join(stateDir, 'openclaw.json');

    let existingCfg = null;
    try {
      if (fs.existsSync(existingCfgPath)) {
        existingCfg = JSON.parse(stripUtf8Bom(fs.readFileSync(existingCfgPath, 'utf8')));
      }
    } catch {
      /* ignore corrupted previous file during fresh setup */
    }

    let savedLang = '';
    try {
      const uiLangFile = path.join(stateDir, '.ui-lang');
      if (fs.existsSync(uiLangFile)) {
        const sl = stripUtf8Bom(fs.readFileSync(uiLangFile, 'utf8')).trim().toLowerCase();
        if (['en', 'ja', 'zh'].includes(sl)) savedLang = sl;
      }
    } catch {
      /* ignore */
    }

    let lang = ['en', 'ja', 'zh'].includes(args.lang) ? args.lang : '';
    if (!lang) {
      const defLang = savedLang || detectSystemLang();
      if (rl) {
        console.log('============================================================================');
        console.log('  Select Language / 言語を選択 / 请选择语言:');
        console.log('    [1] English   [2] 日本語   [3] 简体中文');
        console.log('============================================================================');
        const ans = (await rl.question(`Choice [default: ${defLang === 'zh' ? '3' : defLang === 'ja' ? '2' : '1'}]: `)).trim();
        if (ans === '1' || ans.toLowerCase() === 'en') lang = 'en';
        else if (ans === '2' || ans.toLowerCase() === 'ja') lang = 'ja';
        else if (ans === '3' || ans.toLowerCase().startsWith('zh')) lang = 'zh';
        else lang = defLang;
      } else {
        lang = defLang;
      }
    }

    const t = I18N[lang] || I18N.en;
    console.log(`\n=== ${t.banner} ===\n`);

    let proxyUrl = args.proxy;
    if (proxyUrl === undefined) {
      const detectedProxy = await resolveInitialProxyChoice(existingCfg, detectDefaultProxy);
      if (rl) {
        for (;;) {
          const ans = (await rl.question(`${t.askProxy} [${formatProxyForDisplay(detectedProxy) === 'Direct' ? 'none' : formatProxyForDisplay(detectedProxy)}]: `)).trim();
          const candidate = ans || detectedProxy;
          try {
            proxyUrl = normalizeProxyInput(candidate);
            break;
          } catch {
            console.error(`[!] ${t.invalidProxy}`);
          }
        }
      } else {
        proxyUrl = normalizeProxyInput(detectedProxy);
      }
    }

    const savedPort = parseListenPort(existingCfg?.gateway?.port, 18789);
    let port = args.port;
    if (!port) {
      if (rl) {
        for (;;) {
          const ans = (await rl.question(`${t.askPort} [${savedPort}]: `)).trim();
          if (!ans) {
            port = savedPort;
            break;
          }
          try {
            port = parseListenPort(ans, undefined);
            break;
          } catch {
            console.error(`[!] ${t.invalidPort}`);
          }
        }
      } else {
        port = savedPort;
      }
    }

    let defaultToken = '';
    if (typeof existingCfg?.gateway?.auth?.token === 'string' && existingCfg.gateway.auth.token.trim()) {
      defaultToken = existingCfg.gateway.auth.token.trim();
    }
    if (!defaultToken) {
      defaultToken = generateRandomApiToken();
    }

    let token = args.token;
    if (!token) {
      if (rl) {
        const ans = (await rl.question(`${t.askToken} [${defaultToken}]: `)).trim();
        token = ans || defaultToken;
      } else {
        token = defaultToken;
      }
    }

    fs.mkdirSync(appDir, { recursive: true });
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workspaceDir, { recursive: true });
    if (!IS_WIN) {
      try {
        fs.chmodSync(stateDir, 0o700);
      } catch {
        /* ignore */
      }
    }

    const appPkgPath = path.join(appDir, 'package.json');
    if (!fs.existsSync(appPkgPath)) {
      atomicWriteFileSync(
        appPkgPath,
        JSON.stringify({ name: 'openclaw-portable-app', private: true, version: '1.0.0' }, null, 2) + '\n',
        'utf8'
      );
    }

    if (!args.skipInstall) {
      const ocEntry = path.join(appDir, 'node_modules', 'openclaw', 'openclaw.mjs');
      const hasEntry = fs.existsSync(ocEntry);
      const expectedVer = extractExpectedOpenClawVersion(VERIFIED_OPENCLAW_SPEC);
      const installedVer = readInstalledOpenClawVersion(appDir);
      const installEnv = buildSanitizedProxyEnv(process.env, proxyUrl);

      let rollbackAnswer = '';
      const cmp = hasEntry && expectedVer ? compareOpenClawVersions(installedVer, expectedVer) : Number.NaN;
      if (hasEntry && !args.latest && cmp > 0 && rl) {
        rollbackAnswer = await rl.question(`\n[?] ${t.askRollback(installedVer, expectedVer)}`);
      }
      const decision = decideOpenClawInstallAction({
        hasEntry,
        installedVer,
        expectedVer,
        latest: args.latest,
        isInteractive: Boolean(rl),
        rollbackAnswer,
      });

      if (decision.action === 'keep' && (decision.reason === 'user-kept-newer' || decision.reason === 'non-interactive-kept-newer')) {
        console.log(`[*] ${t.keepNewerVer(installedVer)}`);
      }

      if (decision.action === 'install') {
        const pkgSpec = args.latest ? 'openclaw@latest' : VERIFIED_OPENCLAW_SPEC;
        console.log(`\n[*] ${t.installing}`);
        const res = runBundledNpm(
          [
            'install',
            pkgSpec,
            '--no-audit',
            '--no-fund',
            '--fetch-retries=3',
            '--fetch-retry-mintimeout=2000',
            '--fetch-retry-maxtimeout=15000',
            '--fetch-timeout=60000',
          ],
          {
            cwd: appDir,
            env: installEnv,
            nodeExecPath: process.execPath,
            stdio: 'inherit',
          }
        );
        if (res.error) throw res.error;
        if (res.status !== 0) {
          throw new Error(`npm install ${pkgSpec} exited with status ${res.status}`);
        }
        ensureOpenClawPostinstall(appDir, process.execPath, installEnv);
        console.log(`[+] ${t.installedOk}`);
      } else {
        ensureOpenClawPostinstall(appDir, process.execPath, installEnv);
      }
    }

    console.log(`[*] ${t.writingCfg}`);
    syncPortableAssetsToTargetDir(baseDir, REPO_ROOT);
    const cfg = buildOpenClawConfig({
      baseDir,
      port,
      token,
      proxyUrl,
      existingPluginConfig: existingCfg?.plugins?.entries?.['st-ultra-pure']?.config,
    });
    const outCfgPath = path.join(stateDir, 'openclaw.json');
    atomicWriteFileSync(outCfgPath, JSON.stringify(cfg, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    writeLauncherScripts({ baseDir, port, lang });

    console.log('\n============================================================================');
    console.log(`  ${t.doneTitle}`);
    console.log('----------------------------------------------------------------------------');
    console.log(`  ${IS_WIN ? t.step1Win : t.step1Posix}`);
    console.log(`  ${IS_WIN ? t.step2Win : t.step2Posix}`);
    console.log(`  ${t.step3}`);
    console.log(`  ${t.apiUrlLabel} : http://127.0.0.1:${port}/v1`);
    console.log(`  ${t.apiKeyLabel} : ${token}  ${t.keyRedactNote}`);
    console.log(`  ${t.modelHint}`);
    console.log('============================================================================\n');
  } finally {
    rl?.close();
  }
}

if (isDirectModuleExecution()) {
  runInteractiveWizard().catch(err => {
    console.error('[Setup Error]', err.message || err);
    process.exit(1);
  });
}
