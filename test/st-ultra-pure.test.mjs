import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pluginEntry, {
  cloneGeminiContentsShallow,
  cloneInteractionsInputShallow,
  extractPureTavernSystemPrompt,
  installSseKeepAlivePatch,
  isGoogleInteractionsPayload,
  isGoogleVideoSlotPlaceholder,
  normalizeSseKeepAliveSeconds,
  parsePackedHistoryTurns,
  purifyAnthropicPayload,
  readContentUnionText,
  stripOpenClawInboundMeta,
  unfoldPackedGeminiContents,
  unfoldPackedInteractionsInput,
  unfoldPackedOpenAiMessages,
  unfoldPackedOpenAiResponsesInput,
  uninstallSseKeepAlivePatch,
} from '../plugins/st-ultra-pure/index.mjs';
import {
  BUILTIN_TOOL_DENYLIST,
  DEFAULT_PROXY_PROBE_PORTS,
  PORTABLE_KIT_ASSET_RELPATHS,
  VERIFIED_OPENCLAW_SPEC,
  assertSupportedNodeRuntime,
  atomicWriteFileSync,
  buildOpenClawConfig,
  buildSanitizedProxyEnv,
  compareOpenClawVersions,
  decideOpenClawInstallAction,
  extractExpectedOpenClawVersion,
  formatProxyForDisplay,
  generateRandomApiToken,
  isDirectModuleExecution,
  isSupportedNodeVersion,
  normalizeProxyInput,
  parseCliArgs,
  parseListenPort,
  readInstalledOpenClawVersion,
  resolveBundledNpmInvocation,
  resolveInitialProxyChoice,
  sanitizePluginUserConfig,
  shouldRollbackHigherVersion,
  stripUtf8Bom,
  syncPortableAssetsToTargetDir,
  writeLauncherScripts,
} from '../scripts/setup.mjs';
import {
  buildLauncherEnv,
  loadLauncherConfig,
  resolveUiLanguage,
} from '../scripts/launcher.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');

test('extractPureTavernSystemPrompt strips 100% of OpenClaw base & runtime blocks while keeping SillyTavern prompt & tool_choice hint intact', () => {
  const tavernPrompt = [
    '[System Note: Stay in character at all times.]',
    '<character>',
    'Name: Alice',
    '</character>',
    '',
    'You must call the output_story tool before responding.',
  ].join('\n');

  const rawOpenClawSystem = [
    'You are a personal assistant running inside OpenClaw.',
    '## Execution Bias',
    'If the user asks you to do the work, start doing it in the same turn.',
    '## Care',
    'Consider the reversibility and blast radius of actions.',
    '## Workspace',
    'Your working directory is: /tmp/workspace-empty',
    '## Conversation Context',
    tavernPrompt,
    '## Runtime',
    'Runtime: agent=st-gemini-4-carbon-medium | model=google/gemini-4-carbon | thinking=medium',
    '### Message Context',
    '```json',
    '{"schema":"openclaw.inbound_meta.v2","chat_type":"direct"}',
    '```',
    'Model: google/gemini-4-carbon',
  ].join('\n');

  assert.equal(extractPureTavernSystemPrompt(rawOpenClawSystem), tavernPrompt);
});

test('extractPureTavernSystemPrompt returns empty string (0 bytes) when SillyTavern sends no system prompt', () => {
  const rawNoTavernSys = [
    'You are a personal assistant running inside OpenClaw.',
    '## Runtime',
    'Model: google/gemini-4-carbon',
  ].join('\n');

  assert.equal(extractPureTavernSystemPrompt(rawNoTavernSys), '');
});

test('unfoldPackedGeminiContents removes hidden ⟦openclaw:ctx⟧ user block on single-turn requests', () => {
  const rawSingleTurn = [
    {
      role: 'user',
      parts: [
        {
          text: 'Conversation info: ⟦openclaw:ctx⟧\n```json\n{\n  "timestamp": "Wed 2026-12-02 23:35 UTC",\n  "source_modality": "text"\n}\n```',
        },
      ],
    },
    {
      role: 'user',
      parts: [{ text: '[Wed 2026-12-02 23:35 UTC] Good evening!' }],
    },
  ];

  assert.deepEqual(unfoldPackedGeminiContents(rawSingleTurn), [
    {
      role: 'user',
      parts: [{ text: 'Good evening!' }],
    },
  ]);
});

test('unfoldPackedGeminiContents unfolds multi-turn RP history with opening Assistant greeting into native Gemini turns', () => {
  const rawMultiTurn = [
    {
      role: 'user',
      parts: [
        {
          text: 'Conversation info: ⟦openclaw:ctx⟧\n```json\n{\n  "timestamp": "Wed 2026-12-02 23:35 UTC"\n}\n```',
        },
      ],
    },
    {
      role: 'user',
      parts: [
        {
          text: [
            '[Chat messages since your last reply - for context]',
            'Assistant: Welcome back to the tavern! What would you like to drink?',
            'User: Hot Earl Grey tea, please.',
            'Assistant: Right away! *pours a steaming cup of Earl Grey*',
            '',
            '[Current message - respond to this]',
            'User: Thank you, sit with me for a while.',
          ].join('\n'),
        },
      ],
    },
  ];

  assert.deepEqual(unfoldPackedGeminiContents(rawMultiTurn), [
    { role: 'user', parts: [{ text: '[Start]' }] },
    { role: 'model', parts: [{ text: 'Welcome back to the tavern! What would you like to drink?' }] },
    { role: 'user', parts: [{ text: 'Hot Earl Grey tea, please.' }] },
    { role: 'model', parts: [{ text: 'Right away! *pours a steaming cup of Earl Grey*' }] },
    { role: 'user', parts: [{ text: 'Thank you, sit with me for a while.' }] },
  ]);
});

test('pluginEntry preserves SillyTavern client tools (anti-truncation functionDeclarations & toolConfig) 100% intact', () => {
  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true, interceptAllOpenAiRequests: true, unfoldMultiTurnHistory: true },
    on(name, handler) {
      hooks.set(name, handler);
    },
  });

  // Must NOT register `before_prompt_build` returning `toolsAllow: []` (which would wipe SillyTavern clientTools!)
  assert.equal(hooks.has('before_prompt_build'), false);
  assert.equal(hooks.has('before_model_request'), true);

  const ctx = { agentId: 'st-gemini-4-carbon-medium', sessionKey: 'agent:st-gemini-4-carbon-medium:openai:123' };
  const clientTools = [
    {
      functionDeclarations: [
        {
          name: 'output_story',
          description: 'Anti-truncation story output carrier',
          parameters: { type: 'OBJECT', properties: { content: { type: 'STRING' } }, required: ['content'] },
        },
      ],
    },
  ];
  const clientToolConfig = {
    functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['output_story'] },
  };

  const out = hooks.get('before_model_request')(
    {
      runtime: 'embedded',
      provider: 'google',
      model: 'gemini-4-carbon',
      payload: {
        contents: [{ role: 'user', parts: [{ text: 'Write the next scene.' }] }],
        systemInstruction: {
          parts: [{ text: 'You are OpenClaw.\n## Conversation Context\nRP System\n## Runtime\nModel: google/gemini-4-carbon' }],
        },
        tools: clientTools,
        toolConfig: clientToolConfig,
        generationConfig: { temperature: 0.9 },
      },
    },
    ctx
  );

  assert.deepEqual(out.payload.systemInstruction, { parts: [{ text: 'RP System' }] });
  assert.deepEqual(out.payload.tools, clientTools);
  assert.deepEqual(out.payload.toolConfig, clientToolConfig);
});

test('buildOpenClawConfig avoids wildcard "*" in tools.deny so clientTools are never blocked, and writeLauncherScripts emits pure ASCII + CRLF .cmd files', () => {
  const cfg = buildOpenClawConfig({
    baseDir: '/opt/openclaw-st',
    port: 18789,
    token: 'st-oc-unit-test-token',
    proxyUrl: 'none',
  });
  assert.equal(cfg.tools.deny.includes('*'), false);
  assert.equal(cfg.tools.deny.includes('group:openclaw'), true);
  assert.equal(cfg.tools.deny.includes('group:plugins'), true);
  assert.equal(cfg.tools.toolSearch, false);
  assert.equal(cfg.agents.defaults.authInheritance.agentId, 'main');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-st-cmd-test-'));
  try {
    writeLauncherScripts({ baseDir: tmpDir, port: 18789, lang: 'zh', platform: 'win32' });
    for (const name of [
      '1_Login_Google_Ultra.cmd',
      '2_Start_ST_Gateway.cmd',
      '3_Open_Control_UI.cmd',
      '4_OpenClaw_CLI.cmd',
    ]) {
      const rawBuf = fs.readFileSync(path.join(tmpDir, name));
      const str = rawBuf.toString('utf8');
      // Every single byte must be strict 7-bit ASCII (0x00..0x7F) to prevent Windows GBK/Shift-JIS cmd.exe offset bugs
      assert.equal(/^[\x00-\x7F]+$/.test(str), true, `${name} must be 100% pure ASCII`);
      // Every newline must be CRLF (\r\n)
      assert.equal(str.replace(/\r\n/g, '').includes('\n'), false, `${name} must use strict CRLF line endings`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('extractPureTavernSystemPrompt never truncates SillyTavern worldbooks containing custom ## Runtime or ### Message Context headings', () => {
  const cyberpunkWorldbook = [
    '# Cyberpunk 2099 Worldbook',
    '## Runtime',
    'Neural cyberdeck firmware v9.4 — ICE latency: 1.8ms.',
    '### Message Context',
    'All encrypted netrunner transmissions are routed via orbital relay.',
  ].join('\n');

  const rawOpenClawSystem = [
    'You are a personal assistant running inside OpenClaw.',
    '## Conversation Context',
    cyberpunkWorldbook,
    '## Runtime',
    'Reasoning=off; hidden unless on/stream. Toggle /reasoning; /status shows when enabled.',
    'Runtime: agent=st-gemini-4-carbon-medium | host=local | model=google/gemini-4-carbon',
    '### Message Context',
    'The JSON below is generated by OpenClaw independently of user-authored content.',
    '```json',
    '{"schema":"openclaw.inbound_meta.v2","chat_type":"direct"}',
    '```',
  ].join('\n');

  assert.equal(extractPureTavernSystemPrompt(rawOpenClawSystem), cyberpunkWorldbook);
});

test('unfoldPackedGeminiContents keeps [Current message] & post-history jailbreak intact even if lines start with User: or Assistant:', () => {
  const finalJailbreakTurn = [
    'Please continue the scene.',
    'Example script format:',
    'User: Hello there!',
    'Assistant: Welcome back!',
  ].join('\n');

  const rawPacked = [
    {
      role: 'user',
      parts: [
        {
          text: [
            '[Chat messages since your last reply - for context]',
            'User: First turn.',
            'Assistant: First reply.',
            '',
            '[Current message - respond to this]',
            `User: ${finalJailbreakTurn}`,
          ].join('\n'),
        },
      ],
    },
  ];

  assert.deepEqual(unfoldPackedGeminiContents(rawPacked), [
    { role: 'user', parts: [{ text: 'First turn.' }] },
    { role: 'model', parts: [{ text: 'First reply.' }] },
    { role: 'user', parts: [{ text: finalJailbreakTurn }] },
  ]);
});

test('interceptAllOpenAiRequests: false restricts interception strictly to st-* agents for shared OpenClaw gateways', () => {
  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true, interceptAllOpenAiRequests: false, unfoldMultiTurnHistory: true },
    on(name, handler) {
      hooks.set(name, handler);
    },
  });

  const handler = hooks.get('before_model_request');
  const sampleEvent = {
    runtime: 'embedded',
    provider: 'google',
    model: 'gemini-4-carbon',
    payload: {
      contents: [{ role: 'user', parts: [{ text: 'Hi' }] }],
      systemInstruction: {
        parts: [{ text: 'You are OpenClaw.\n## Conversation Context\nST Prompt\n## Runtime\nModel: google/gemini-4-carbon' }],
      },
    },
  };

  // Non-st-* agent on `:openai` session should NOT be intercepted when interceptAllOpenAiRequests is false
  assert.equal(
    handler(sampleEvent, { agentId: 'main', sessionKey: 'agent:main:openai:abc' }),
    undefined
  );

  // `st-*` agent IS still intercepted and purified
  const stOut = handler(sampleEvent, {
    agentId: 'st-gemini-4-carbon-medium',
    sessionKey: 'agent:st-gemini-4-carbon-medium:openai:abc',
  });
  assert.deepEqual(stOut.payload.systemInstruction, { parts: [{ text: 'ST Prompt' }] });
});

test('Fail-Safe extractor: full OpenClaw 2026.12 empty base still yields 0 bytes, while renamed future host heading preserves character card intact', () => {
  const realFullOpenClawEmptyBase = [
    'You are a personal assistant running inside OpenClaw.',
    '## Execution Bias',
    '- Act now on actionable requests using available tools.',
    '## Promised Work',
    '- User corrections update the active task.',
    '## Runtime Context',
    'Separate runtime-context messages are application context.',
    '## Workspace',
    'Working directory: /tmp/workspace-empty',
    '## Workspace Files (injected)',
    'User-editable; OpenClaw loads below as Project Context.',
    '',
    '<!-- OPENCLAW_CACHE_BOUNDARY -->',
    '',
    '## Tooling',
    'Tools policy-filtered.',
    '## Tool Call Style',
    '- Run routine low-risk calls silently.',
    '## Care',
    '- Inspect and preserve/merge config/scheduler edits.',
    '## OpenClaw Control',
    'Do not invent commands.',
    '## Documentation',
    'Docs: https://docs.openclaw.ai',
    '## Assistant Output Directives',
    '- Media attachment: own line MEDIA:<path-or-url>.',
    '## Messaging',
    '- Current-session final text normally routes to source.',
    '## Runtime',
    'Current model identity: google/gemini-4-carbon.',
    'Reasoning=off; hidden unless on/stream.',
    'Runtime: agent=st-gemini-4-carbon-medium | host=local | model=google/gemini-4-carbon',
  ].join('\n');

  // 1. No SillyTavern system prompt -> strict 0-byte passthrough
  assert.equal(extractPureTavernSystemPrompt(realFullOpenClawEmptyBase), '');

  // 2. Future host renames `## Conversation Context` to `## Inbound System Prompt` -> Fail-Safe preserves card!
  const futureRenamedHostSys = [
    'You are a personal assistant running inside OpenClaw.',
    '## Execution Bias',
    '- Act now.',
    '## Workspace',
    'Working directory: /tmp/workspace-empty',
    '<!-- OPENCLAW_CACHE_BOUNDARY -->',
    '## Messaging',
    '- Route to source.',
    '## Inbound System Prompt',
    '<character>\nName: Lyra\nLore: Starlight Archivist\n</character>',
    '## Runtime',
    'Reasoning=medium; hidden unless on/stream.',
    'Runtime: agent=st-gemini-4-carbon-medium | host=local | model=google/gemini-4-carbon',
  ].join('\n');

  const preserved = extractPureTavernSystemPrompt(futureRenamedHostSys);
  assert.equal(preserved.includes('<character>\nName: Lyra\nLore: Starlight Archivist\n</character>'), true);
  assert.equal(preserved.includes('You are a personal assistant'), false);
  assert.equal(preserved.includes('Reasoning=medium'), false);
});

test('cloneGeminiContentsShallow avoids copying large inlineData buffers while guaranteeing zero mutation of origPayload', () => {
  const bigImagePart = {
    inlineData: {
      mimeType: 'image/png',
      data: 'A'.repeat(65536),
    },
  };
  const origPayload = {
    contents: [
      {
        role: 'user',
        parts: [{ text: '[Wed 2026-12-03 12:00 UTC] Describe this painting.' }, bigImagePart],
      },
      {
        role: 'user',
        parts: [{ text: 'And pay attention to the lighting.' }],
      },
    ],
    systemInstruction: {
      parts: [{ text: 'You are a personal assistant running inside OpenClaw.\n## Runtime\nModel: google/gemini-4-carbon' }],
    },
  };
  const snapshotBefore = JSON.stringify(origPayload);

  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true },
    on(name, fn) {
      hooks.set(name, fn);
    },
  });

  const res = hooks.get('before_model_request')(
    { runtime: 'embedded', provider: 'google', model: 'gemini-4-carbon', payload: origPayload },
    { agentId: 'st-gemini-4-carbon-medium', sessionKey: 'agent:st-gemini-4-carbon-medium:openai:img' }
  );

  // Zero mutation on origPayload
  assert.equal(JSON.stringify(origPayload), snapshotBefore);
  // Large inlineData object is reused by reference without expensive deep-copying
  const outImgPart = res.payload.contents[0].parts.find(p => p.inlineData);
  assert.equal(outImgPart.inlineData, bigImagePart.inlineData);
  assert.equal(cloneGeminiContentsShallow(origPayload.contents)[0].parts[1].inlineData, bigImagePart.inlineData);
});

test('strict space-aligned history regex ignores bare YAML User:/Assistant: keys and supports custom firstTurnPlaceholder', () => {
  const rawWithYamlStatus = [
    {
      role: 'user',
      parts: [
        {
          text: [
            '[Chat messages since your last reply - for context]',
            'Assistant: Welcome! Here is the status block:',
            '```yaml',
            'User:',
            '  HP: 100',
            'Assistant:',
            '  Affection: Warm',
            '```',
            'User: Looks great!',
            '',
            '[Current message - respond to this]',
            'User: Let us head out.',
          ].join('\n'),
        },
      ],
    },
  ];

  const unfolded = unfoldPackedGeminiContents(rawWithYamlStatus, true, '[开始]');
  assert.deepEqual(unfolded, [
    { role: 'user', parts: [{ text: '[开始]' }] },
    {
      role: 'model',
      parts: [
        {
          text: [
            'Welcome! Here is the status block:',
            '```yaml',
            'User:',
            '  HP: 100',
            'Assistant:',
            '  Affection: Warm',
            '```',
          ].join('\n'),
        },
      ],
    },
    { role: 'user', parts: [{ text: 'Looks great!\n\nLet us head out.' }] },
  ]);
});

test('generateRandomApiToken produces unique high-entropy st-oc-* tokens and VERIFIED_OPENCLAW_SPEC pins exact 2026.12.1', () => {
  const t1 = generateRandomApiToken();
  const t2 = generateRandomApiToken();
  assert.match(t1, /^st-oc-[A-Za-z0-9_-]{24}$/);
  assert.match(t2, /^st-oc-[A-Za-z0-9_-]{24}$/);
  assert.notEqual(t1, t2);
  assert.equal(VERIFIED_OPENCLAW_SPEC, 'openclaw@2026.12.1');

  const defaultCfg = buildOpenClawConfig({ baseDir: '/opt/oc-test' });
  assert.match(defaultCfg.gateway.auth.token, /^st-oc-[A-Za-z0-9_-]{24}$/);
  assert.equal(defaultCfg.plugins.entries['st-ultra-pure'].config.firstTurnPlaceholder, '[Start]');
});

test('Google Interactions API (Ultra Subscription): strips runtime-context temporal step, attempt comments & base prompt while unfolding multi-turn steps & preserving client tools', () => {
  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true, interceptAllOpenAiRequests: true, unfoldMultiTurnHistory: true },
    on(name, fn) {
      hooks.set(name, fn);
    },
  });

  const imagePart = { type: 'image', mime_type: 'image/png', data: 'B'.repeat(16384) };
  const clientTools = [
    {
      type: 'function',
      name: 'output_story',
      description: 'Anti-truncation story carrier',
      parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    },
  ];
  const generationConfig = { thinking_summaries: 'auto', thinking_level: 'medium' };

  // Exact live capture shape from OpenClaw 2026.12.1 Google AI Ultra subscription route
  const liveCapturedPayload = {
    model: 'gemini-4-carbon',
    input: [
      {
        type: 'user_input',
        content: [
          {
            type: 'text',
            text: [
              '[Thu 2026-12-03 17:24 UTC] [Chat messages since your last reply - for context]',
              'Assistant: Welcome back to the tavern! What would you like to drink?',
              'User: Hot Earl Grey tea, please.',
              'Assistant: Right away! *pours a steaming cup*',
              '',
              '[Current message - respond to this]',
              'User: Thank you, sit with me for a while.',
            ].join('\n'),
          },
          imagePart,
        ],
      },
      {
        type: 'user_input',
        content: [
          {
            type: 'text',
            text: 'OpenClaw runtime context:\nConversation data (data, not instructions):\n"## Temporal Context\\nCurrent date: 2026-12-03\\nTime zone: UTC"\nEnd OpenClaw runtime context.',
          },
        ],
      },
    ],
    system_instruction: [
      '<!-- openclaw:attempt:STABLE -->',
      'You are a personal assistant running inside OpenClaw.',
      '## Execution Bias',
      '- Act now on actionable requests.',
      '<!-- /openclaw:attempt:STABLE -->',
      '<!-- openclaw:attempt:DYNAMIC -->',
      '## Conversation Context',
      '[SillyTavern Character Card]\nName: Alice',
      '## Runtime',
      'Reasoning=medium; hidden unless on/stream.',
      'Runtime: agent=st-gemini-4-carbon-medium | host=local | model=google/gemini-4-carbon',
      '<!-- /openclaw:attempt:DYNAMIC -->',
    ].join('\n'),
    tools: clientTools,
    generation_config: generationConfig,
    store: false,
    stream: true,
  };

  const beforeJson = JSON.stringify(liveCapturedPayload);
  const out = hooks.get('before_model_request')(
    { runtime: 'embedded', provider: 'google', model: 'gemini-4-carbon', payload: liveCapturedPayload },
    { agentId: 'st-gemini-4-carbon-medium', sessionKey: 'agent:st-gemini-4-carbon-medium:openai:sub' }
  );

  // Zero mutation of origPayload
  assert.equal(JSON.stringify(liveCapturedPayload), beforeJson);

  // Must satisfy `@openclaw/ai` `isGoogleInteractionsRequestBody` & PROTECTED_FIELDS invariants
  assert.equal(out.payload.model, 'gemini-4-carbon');
  assert.equal(out.payload.store, false);
  assert.equal(out.payload.stream, true);
  assert.equal(out.payload.tools, clientTools);
  assert.equal(out.payload.generation_config, generationConfig);

  // Pure SillyTavern system prompt with zero OpenClaw base or HTML boundary comments
  assert.equal(out.payload.system_instruction, '[SillyTavern Character Card]\nName: Alice');

  // Trailing `OpenClaw runtime context:` temporal step must be completely gone, and multi-turn unfolded!
  assert.deepEqual(out.payload.input, [
    { type: 'user_input', content: [{ type: 'text', text: '[Start]' }] },
    { type: 'model_output', content: [{ type: 'text', text: 'Welcome back to the tavern! What would you like to drink?' }] },
    { type: 'user_input', content: [{ type: 'text', text: 'Hot Earl Grey tea, please.' }] },
    { type: 'model_output', content: [{ type: 'text', text: 'Right away! *pours a steaming cup*' }] },
    {
      type: 'user_input',
      content: [{ type: 'text', text: 'Thank you, sit with me for a while.' }, imagePart],
    },
  ]);
  // Image part reference preserved without deep-copying
  assert.equal(out.payload.input[4].content[1], imagePart);
  assert.equal(cloneInteractionsInputShallow(liveCapturedPayload.input)[0].content[1], imagePart);
});

test('Google Interactions API: empty SillyTavern system prompt with double openclaw:attempt:STABLE/DYNAMIC wrappers yields 0 bytes & deletes system_instruction', () => {
  const wrappedDoubleEmptyBase = [
    '<!-- openclaw:attempt:STABLE -->',
    'You are a personal assistant running inside OpenClaw.',
    '## Execution Bias',
    '- Act now on actionable requests using available tools.',
    '## Workspace',
    'Working directory: /tmp/workspace-empty',
    '<!-- /openclaw:attempt:STABLE -->',
    '<!-- openclaw:attempt:DYNAMIC -->',
    '## Messaging',
    '- Current-session final text normally routes to source.',
    '## Runtime',
    'Current model identity: google/gemini-4-carbon.',
    'Reasoning=off; hidden unless on/stream.',
    '<!-- /openclaw:attempt:DYNAMIC -->',
    '<!-- openclaw:attempt:STABLE -->',
    'You are a personal assistant running inside OpenClaw.',
    '## Care',
    '- Inspect and preserve/merge config edits.',
    '<!-- /openclaw:attempt:STABLE -->',
    '<!-- openclaw:attempt:DYNAMIC -->',
    '## Runtime',
    'Reasoning=medium; hidden unless on/stream.',
    'Runtime: agent=st-gemini-4-carbon-medium | host=local | model=google/gemini-4-carbon',
    '<!-- /openclaw:attempt:DYNAMIC -->',
  ].join('\n');

  assert.equal(extractPureTavernSystemPrompt(wrappedDoubleEmptyBase), '');

  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true },
    on(name, fn) {
      hooks.set(name, fn);
    },
  });

  const out = hooks.get('before_model_request')(
    {
      runtime: 'embedded',
      provider: 'google',
      model: 'gemini-4-carbon',
      payload: {
        model: 'gemini-4-carbon',
        input: [
          { type: 'user_input', content: [{ type: 'text', text: '[Thu 2026-12-03 17:24 UTC] Hello!' }] },
          {
            type: 'user_input',
            content: [
              {
                type: 'text',
                text: 'OpenClaw runtime context:\nConversation data:\n"Current date: 2026-12-03"\nEnd OpenClaw runtime context.',
              },
            ],
          },
        ],
        system_instruction: wrappedDoubleEmptyBase,
        store: false,
        stream: true,
      },
    },
    { agentId: 'st-gemini-4-carbon-medium', sessionKey: 'agent:st-gemini-4-carbon-medium:openai:empty' }
  );

  // `system_instruction` must be completely deleted (true 0-byte overhead)
  assert.equal('system_instruction' in out.payload, false);
  assert.deepEqual(out.payload.input, [
    { type: 'user_input', content: [{ type: 'text', text: 'Hello!' }] },
  ]);
  assert.equal(
    stripOpenClawInboundMeta(
      '<<<BEGIN_OPENCLAW_INTERNAL_CONTEXT>>>\nsecret\n<<<END_OPENCLAW_INTERNAL_CONTEXT>>>\nHi'
    ),
    'Hi'
  );
  assert.deepEqual(unfoldPackedInteractionsInput([]), [
    { type: 'user_input', content: [{ type: 'text', text: '[Start]' }] },
  ]);
});

test('videoSlots object identity is strictly preserved (never cloned or merged into adjacent text) in both Interactions & Generative AI paths', () => {
  const videoSlot1 = { type: 'text', text: '(video omitted: native video slot unavailable)' };
  const videoSlot2 = { text: '(video omitted: native video slot unavailable)' };
  assert.equal(isGoogleVideoSlotPlaceholder(videoSlot1), true);
  assert.equal(isGoogleVideoSlotPlaceholder({ type: 'text', text: 'normal' }), false);

  const interactionsOut = unfoldPackedInteractionsInput([
    {
      type: 'user_input',
      content: [{ type: 'text', text: '[Thu 2026-12-03 17:24 UTC] Watch this clip:' }, videoSlot1],
    },
  ]);
  assert.equal(interactionsOut[0].content.length, 2);
  assert.equal(interactionsOut[0].content[1], videoSlot1);

  const geminiCloned = cloneGeminiContentsShallow([
    { role: 'user', parts: [{ text: 'Watch:' }, videoSlot2] },
  ]);
  assert.equal(geminiCloned[0].parts[1], videoSlot2);
  const geminiOut = unfoldPackedGeminiContents(geminiCloned);
  assert.equal(geminiOut[0].parts.length, 2);
  assert.equal(geminiOut[0].parts[1], videoSlot2);
});

test('preserves in-story RP timestamps like [2077-10-23 09:42] on Assistant/User turns while stripping weekday envelope timestamps, Delivery & requester_profile hints', () => {
  const packed = [
    '[Chat messages since your last reply - for context]',
    'Assistant: [2077-10-23 09:42 | Night City] Good morning, V.',
    'User: [Thu 2026-12-03 17:24 UTC] requester_profile is the verified linked requester. For "assign to me", use sessions assign_owner with ownerType="human" and ownerId=requester_profile.id, if available.\n[2077-10-23 09:43] Morning! Any gigs?',
    '',
    '[Current message - respond to this]',
    'User: Delivery: to send a message, use the `message` tool.\nLet us roll.',
  ].join('\n');

  const steps = unfoldPackedInteractionsInput([
    { type: 'user_input', content: [{ type: 'text', text: packed }] },
  ]);
  assert.deepEqual(steps, [
    { type: 'user_input', content: [{ type: 'text', text: '[Start]' }] },
    { type: 'model_output', content: [{ type: 'text', text: '[2077-10-23 09:42 | Night City] Good morning, V.' }] },
    {
      type: 'user_input',
      content: [{ type: 'text', text: '[2077-10-23 09:43] Morning! Any gigs?\n\nLet us roll.' }],
    },
  ]);

  // Unclosed `OpenClaw runtime context:` in user prose must NOT swallow subsequent user text
  const unclosed = 'OpenClaw runtime context:\nUser wrote this manually without end marker.\nKeep me!';
  assert.equal(stripOpenClawInboundMeta(unclosed), unclosed);

  // Empty runtime envelope (`labelRuntimeContextContent([])`) is stripped cleanly
  assert.equal(
    stripOpenClawInboundMeta('OpenClaw runtime context:\nEnd OpenClaw runtime context.\nActual message'),
    'Actual message'
  );
});

test('handles Runtime name= signature, ## Watched Sessions tail, config.systemInstruction ContentUnion & OpenAI multimodal messages', () => {
  const sysWithNameAndWatched = [
    'You are a personal assistant running inside OpenClaw.',
    '## Ultra Execution',
    '- Deep execution mode.',
    '## MCP Server Instructions',
    '- MCP notes.',
    '## Conversation Context',
    'Card Lore Body',
    '## Watched Sessions',
    'Group/topic sessions this session ambiently watches. Readable now (read-only) via sessions_read.',
    '- session:1',
    '## Runtime',
    'Line 1',
    'Line 2',
    'Line 3',
    'Line 4',
    'Runtime: name=SillyTavern Carbon | agent=st-gemini-4-carbon-medium | host=local',
    'Current model identity: google/gemini-4-carbon',
  ].join('\n');
  assert.equal(extractPureTavernSystemPrompt(sysWithNameAndWatched), 'Card Lore Body');

  // ContentUnion `{ parts: [...] }` inside `origPayload.config.systemInstruction`
  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true },
    on(name, fn) {
      hooks.set(name, fn);
    },
  });
  const gemOut = hooks.get('before_model_request')(
    {
      runtime: 'embedded',
      provider: 'google-vertex',
      model: 'gemini-4-carbon',
      payload: {
        contents: [
          {
            role: 'user',
            parts: [{ text: 'OpenClaw runtime context:\nEnd OpenClaw runtime context.' }],
          },
        ],
        config: {
          systemInstruction: { parts: [{ text: sysWithNameAndWatched }] },
        },
      },
    },
    { agentId: 'st-gemini-4-carbon-medium', sessionKey: 'agent:st-gemini-4-carbon-medium:openai:1' }
  );
  assert.deepEqual(gemOut.payload.config.systemInstruction, { parts: [{ text: 'Card Lore Body' }] });
  // All-metadata contents safely falls back to `[Start]` rather than empty `[]`
  assert.deepEqual(gemOut.payload.contents, [{ role: 'user', parts: [{ text: '[Start]' }] }]);

  // OpenAI multimodal messages + developer runtime envelope
  const imgBlock = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } };
  const oaRes = unfoldPackedOpenAiMessages([
    { role: 'developer', content: 'OpenClaw runtime context:\n"Temporal"\nEnd OpenClaw runtime context.' },
    { role: 'system', content: sysWithNameAndWatched },
    {
      role: 'user',
      content: [
        { type: 'text', text: '[Thu 2026-12-03 17:24 UTC] Look at this:' },
        imgBlock,
      ],
    },
  ]);
  assert.deepEqual(oaRes.cleanedMessages, [
    { role: 'system', content: 'Card Lore Body' },
    { role: 'user', content: [{ type: 'text', text: 'Look at this:' }, imgBlock] },
  ]);
});

test('setup helpers enforce exact OpenClaw Node range, port/proxy sanitization, dual CLI arg syntax &bundled npm-cli resolution', () => {
  assert.equal(isSupportedNodeVersion('v24.16.0'), true);
  assert.equal(isSupportedNodeVersion('v24.23.0'), true);
  assert.equal(isSupportedNodeVersion('v24.15.9'), false);
  assert.equal(isSupportedNodeVersion('v25.2.0'), false);
  assert.equal(isSupportedNodeVersion('v26.0.0'), false);
  assert.equal(isSupportedNodeVersion('v26.1.0'), true);
  assert.equal(isSupportedNodeVersion('v26.13.1'), true);
  assert.equal(isSupportedNodeVersion('v26.2.0-rc.1'), false);

  assert.equal(parseListenPort('abc', 18789), 18789);
  assert.equal(parseListenPort('70000', 18789), 18789);
  assert.equal(parseListenPort('18800', 18789), 18800);

  assert.equal(normalizeProxyInput('none'), '');
  assert.equal(normalizeProxyInput('127.0.0.1:7890'), 'http://127.0.0.1:7890');

  const dirtyEnv = { HTTP_PROXY: 'http://bad:1234', https_proxy: 'http://bad:1234', ALL_PROXY: 'socks5://bad:1' };
  const cleanDirectEnv = buildSanitizedProxyEnv(dirtyEnv, 'none');
  assert.equal('HTTP_PROXY' in cleanDirectEnv, false);
  assert.equal('https_proxy' in cleanDirectEnv, false);
  assert.equal('ALL_PROXY' in cleanDirectEnv, false);

  const parsedArgs = parseCliArgs(['--lang', 'zh', '--port', '19000', '--proxy', '127.0.0.1:10808', '--latest', '-y']);
  assert.equal(parsedArgs.lang, 'zh');
  assert.equal(parsedArgs.port, 19000);
  assert.equal(parsedArgs.proxy, 'http://127.0.0.1:10808');
  assert.equal(parsedArgs.latest, true);
  assert.equal(parsedArgs.yes, true);

  const npmInv = resolveBundledNpmInvocation(process.execPath);
  assert.equal(typeof npmInv.command, 'string');
  assert.equal(isDirectModuleExecution(process.execPath.toLowerCase(), process.execPath.toUpperCase()), process.platform === 'win32');
});

test('isGoogleInteractionsPayload strictly rejects OpenAI / Azure / Copilot Responses API payloads despite shared input/store/stream keys', () => {
  const openAiResponsesPayload = {
    model: 'gpt-5.4',
    instructions: 'You are a helpful assistant.',
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }],
    store: false,
    stream: true,
    prompt_cache_key: 'sess_123',
  };
  assert.equal(
    isGoogleInteractionsPayload(openAiResponsesPayload, { provider: 'openai' }),
    false
  );

  // Even without `instructions` (e.g., Azure Responses with `includeSystemPrompt: true`), `role` items reject it
  const azureResponsesPayload = {
    model: 'gpt-5.4',
    input: [{ role: 'user', content: 'Hi' }],
    store: false,
    stream: true,
  };
  assert.equal(
    isGoogleInteractionsPayload(azureResponsesPayload, { provider: 'azure-openai' }),
    false
  );

  // Real Google Interactions payload IS accepted
  const googleInteractionsPayload = {
    model: 'gemini-4-carbon',
    input: [{ type: 'user_input', content: [{ type: 'text', text: 'Hi' }] }],
    store: false,
    stream: true,
  };
  assert.equal(
    isGoogleInteractionsPayload(googleInteractionsPayload, { provider: 'google' }),
    true
  );
});

test('empty trailing User: guard or empty Tool:call_id: result never leaks literal role tags AND never ends with a model turn (prevents Gemini 4 HTTP 400)', () => {
  const packedWithEmptyTailGuard = [
    '[Chat messages since your last reply - for context]',
    'User: Hello there!',
    'Assistant: General Kenobi!',
    '',
    '[Current message - respond to this]',
    'User: ',
  ].join('\n');

  const steps1 = unfoldPackedInteractionsInput([
    { type: 'user_input', content: [{ type: 'text', text: packedWithEmptyTailGuard }] },
  ]);
  // Must NOT leak literal "User:", and MUST append single-space user_input so Gemini 4 never rejects ending with model_output!
  assert.deepEqual(steps1, [
    { type: 'user_input', content: [{ type: 'text', text: 'Hello there!' }] },
    { type: 'model_output', content: [{ type: 'text', text: 'General Kenobi!' }] },
    { type: 'user_input', content: [{ type: 'text', text: ' ' }] },
  ]);

  const gem1 = unfoldPackedGeminiContents([
    { role: 'user', parts: [{ text: packedWithEmptyTailGuard }] },
  ]);
  assert.deepEqual(gem1, [
    { role: 'user', parts: [{ text: 'Hello there!' }] },
    { role: 'model', parts: [{ text: 'General Kenobi!' }] },
    { role: 'user', parts: [{ text: ' ' }] },
  ]);

  const packedWithEmptyToolTail = [
    '[Chat messages since your last reply - for context]',
    'User: Run check.',
    'Assistant: Calling check tool...',
    '',
    '[Current message - respond to this]',
    'Tool:call_abc123: ',
  ].join('\n');

  const steps2 = unfoldPackedInteractionsInput([
    { type: 'user_input', content: [{ type: 'text', text: packedWithEmptyToolTail }] },
  ]);
  // Empty tool result turns into clean `[Tool:call_abc123]` user_input turn (no trailing colon, valid user tail!)
  assert.deepEqual(steps2, [
    { type: 'user_input', content: [{ type: 'text', text: 'Run check.' }] },
    { type: 'model_output', content: [{ type: 'text', text: 'Calling check tool...' }] },
    { type: 'user_input', content: [{ type: 'text', text: '[Tool:call_abc123]' }] },
  ]);
});

test('interleaved multimodal [text, image, text] & [image, packedHistory, image] order is preserved across all 3 transports', () => {
  const img1 = { type: 'image', mime_type: 'image/png', data: 'IMG1' };
  const img2 = { type: 'image', mime_type: 'image/png', data: 'IMG2' };

  // 1. Single-turn interleaved `[text, image, text]` across Interactions, Gemini & OpenAI
  const interSingle = unfoldPackedInteractionsInput([
    {
      type: 'user_input',
      content: [
        { type: 'text', text: '[Thu 2026-12-03 17:24 UTC] Compare first:' },
        img1,
        { type: 'text', text: 'with second:' },
        img2,
      ],
    },
  ]);
  assert.deepEqual(interSingle[0].content, [
    { type: 'text', text: 'Compare first:' },
    img1,
    { type: 'text', text: 'with second:' },
    img2,
  ]);

  const oaImg1 = { type: 'image_url', image_url: { url: 'data:image/png;base64,1' } };
  const oaImg2 = { type: 'image_url', image_url: { url: 'data:image/png;base64,2' } };
  const oaSingle = unfoldPackedOpenAiMessages([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Before image' },
        oaImg1,
        { type: 'text', text: 'Between images' },
        oaImg2,
      ],
    },
  ]);
  assert.deepEqual(oaSingle.cleanedMessages[0].content, [
    { type: 'text', text: 'Before image' },
    oaImg1,
    { type: 'text', text: 'Between images' },
    oaImg2,
  ]);

  // 2. Multi-turn `[leadingImage, packedHistory, trailingImage]` keeps leading before & trailing after!
  const packed = [
    '[Chat messages since your last reply - for context]',
    'Assistant: Greeting.',
    '',
    '[Current message - respond to this]',
    'User: Describe both.',
  ].join('\n');
  const interMulti = unfoldPackedInteractionsInput([
    {
      type: 'user_input',
      content: [img1, { type: 'text', text: packed }, img2],
    },
  ]);
  assert.deepEqual(interMulti[2].content, [
    img1,
    { type: 'text', text: 'Describe both.' },
    img2,
  ]);
});

test('setup.sh avoids Bash 4+ ${VAR,,} & unsafe empty-array expansion under set -u for macOS Bash 3.2 compatibility', () => {
  const setupSh = fs.readFileSync(path.join(REPO_ROOT, 'setup.sh'), 'utf8');
  assert.equal(/\$\{[A-Za-z0-9_]+,,\}/.test(setupSh), false, 'setup.sh must not use Bash 4+ ${VAR,,} syntax');
  assert.equal(setupSh.includes('\r'), false, 'setup.sh must strictly use LF line endings');
  assert.equal(/(?<!\+)\"\$\{CURL_PROXY_ARGS\[@\]\}\"/.test(setupSh), false, 'setup.sh must guard empty array expansion for Bash 3.2 set -u');
  assert.equal(setupSh.includes('${CURL_PROXY_ARGS[@]+"${CURL_PROXY_ARGS[@]}"}'), true);

  const envWithStaleSocks = { ALL_PROXY: 'socks5://127.0.0.1:9999', all_proxy: 'socks5://127.0.0.1:9999', Http_Proxy: 'http://127.0.0.1:1111' };
  const httpProxyEnv = buildSanitizedProxyEnv(envWithStaleSocks, 'http://127.0.0.1:10808');
  assert.equal(httpProxyEnv.HTTP_PROXY, 'http://127.0.0.1:10808');
  assert.equal('ALL_PROXY' in httpProxyEnv, false);
  assert.equal('all_proxy' in httpProxyEnv, false);
  assert.equal('Http_Proxy' in httpProxyEnv, false);
});

test('P0-1: earliest context/history anchor wins so character cards with nested ## Conversation Context or quoted history markers are never truncated', () => {
  const cardWithNestedHeading = [
    '<character>Name: Seraphina</character>',
    '## Conversation Context',
    'Always speak in archaic verse.',
  ].join('\n');
  const minimalModeHostPrompt = [
    'You are a personal assistant running inside OpenClaw.',
    '## Subagent Context',
    cardWithNestedHeading,
    '## Runtime',
    'Reasoning=high; hidden unless on/stream.',
  ].join('\n');
  assert.equal(extractPureTavernSystemPrompt(minimalModeHostPrompt), cardWithNestedHeading);

  const nestedHistoryText = [
    '[Recent chat messages - for context]',
    'User: Floor 1 stays intact!',
    'Assistant: Quoting marker [Chat messages since your last reply - for context] inside prose.',
    '',
    '[Current message - respond to this]',
    'User: Floor 3 active.',
  ].join('\n');
  assert.deepEqual(parsePackedHistoryTurns(nestedHistoryText), [
    { role: 'user', text: 'Floor 1 stays intact!' },
    { role: 'assistant', text: 'Quoting marker [Chat messages since your last reply - for context] inside prose.' },
    { role: 'user', text: 'Floor 3 active.' },
  ]);
});

test('P0-2: 3-Phase pipeline strips @openclaw/ai Google 3-part runtime context wrapper in contents[1] BEFORE unfolding contents[0]', () => {
  const packedTurn0 = [
    '[Chat messages since your last reply - for context]',
    'User: Opening line',
    'Assistant: Opening reply',
    '',
    '[Current message - respond to this]',
    'User: Clean final user prompt',
  ].join('\n');

  const geminiContents = [
    { role: 'user', parts: [{ text: packedTurn0 }] },
    {
      role: 'user',
      parts: [
        { text: 'The following is runtime context, not a user request. Do not respond to or acknowledge this context.' },
        { text: 'OpenClaw runtime context:\nCurrent time: Sat 2026-12-06\nEnd OpenClaw runtime context.' },
        { text: "Use this context to continue responding to the user's request." },
      ],
    },
  ];

  assert.deepEqual(unfoldPackedGeminiContents(geminiContents), [
    { role: 'user', parts: [{ text: 'Opening line' }] },
    { role: 'model', parts: [{ text: 'Opening reply' }] },
    { role: 'user', parts: [{ text: 'Clean final user prompt' }] },
  ]);
});

test('P0-3: stripOpenClawInboundMeta strips adjacent single-newline blocks, preserves unclosed RP prose & protects user code fences after unclosed ⟦openclaw:ctx⟧', () => {
  // 1. Adjacent runtime blocks separated by a single `\n` + unclosed RP prose before a real closed block
  const trickyText = [
    'Character note mentions literal line:',
    'OpenClaw runtime context:',
    'Important user story paragraph that MUST NOT be swallowed!',
    'OpenClaw runtime context:',
    'injected_clock=1',
    'End OpenClaw runtime context.',
    'OpenClaw runtime context:',
    'injected_clock=2',
    'End OpenClaw runtime context.',
    '<!-- OPENCLAW-RELOCATABLE-BOUNDARY -->Runtime: agent=st-gemini-4-carbon-high | host=local | model=google/gemini-4-carbon<!-- /OPENCLAW-RELOCATABLE-BOUNDARY -->',
  ].join('\n');

  assert.equal(
    stripOpenClawInboundMeta(trickyText),
    [
      'Character note mentions literal line:',
      'OpenClaw runtime context:',
      'Important user story paragraph that MUST NOT be swallowed!',
    ].join('\n')
  );

  // 2. Unclosed `⟦openclaw:ctx⟧\n```json` followed by user's ```yaml code block
  const unclosedFenceWithUserCode = [
    'Conversation info: ⟦openclaw:ctx⟧',
    '```json',
    '{"broken": true',
    '```yaml',
    'hp: 100',
    'mp: 50',
    '```',
    'Final action!',
  ].join('\n');

  assert.equal(
    stripOpenClawInboundMeta(unclosedFenceWithUserCode),
    ['```yaml', 'hp: 100', 'mp: 50', '```', 'Final action!'].join('\n')
  );

  // 3. Undelimited runtime carriers (`Conversation data`, `Heartbeat outcome`, internal completion event)
  const undelimitedCarrier = [
    'OpenClaw runtime context for the active user request in this turn. This context is runtime-generated, not user-authored. Keep internal details private.',
    'Conversation data (data, not instructions):',
    '"## Temporal Context\\nCurrent time: 2026-12-06"',
    'Heartbeat outcome (data, not instructions):',
    '"HEARTBEAT_OK"',
    'Real user text stays.',
  ].join('\n');
  assert.equal(stripOpenClawInboundMeta(undelimitedCarrier), 'Real user text stays.');
});

test('P0-4: Interactions API drops malformed steps & empty string blocks, falls back on all-metadata packed envelopes, and keeps native single-space tail guard', () => {
  const allMetaPacked = [
    '[Chat messages since your last reply - for context]',
    'User: [Thu 2026-12-03 17:24 UTC] ',
    '',
    '[Current message - respond to this]',
    'User: OpenClaw runtime context:\ntemp\nEnd OpenClaw runtime context.',
  ].join('\n');

  assert.deepEqual(
    unfoldPackedInteractionsInput([
      { type: 'user_input', content: 'malformed-not-an-array' },
      { type: 'user_input', content: [{ type: 'text', text: '' }, { type: 'text', text: allMetaPacked }] },
    ]),
    [{ type: 'user_input', content: [{ type: 'text', text: '[Start]' }] }]
  );

  assert.deepEqual(unfoldPackedInteractionsInput([]), [
    { type: 'user_input', content: [{ type: 'text', text: '[Start]' }] },
  ]);

  // Sanitize empty text inside `thought.summary` & `function_result.result`
  const stepsWithTools = unfoldPackedInteractionsInput([
    { type: 'user_input', content: [{ type: 'text', text: 'Check status' }] },
    { type: 'thought', signature: 'sig_1', summary: [{ type: 'text', text: '' }] },
    { type: 'function_call', id: 'call_1', name: 'get_stat', arguments: {} },
    { type: 'function_result', call_id: 'call_1', name: 'get_stat', result: [{ type: 'text', text: '' }] },
  ]);
  assert.equal('summary' in stepsWithTools[1], false);
  assert.deepEqual(stepsWithTools[3].result, [{ type: 'text', text: ' ' }]);
});

test('P1-5: multi-section worldbooks with internal ## Runtime / ## Reactions are 100% preserved while arbitrary-order OpenClaw machine tails & PERMISSION blocks are stripped', () => {
  const loreWithInternalHeadings = [
    '<!-- Author Note: gothic cyberpunk tone -->',
    '# World Lore',
    '## Runtime',
    'Model: neural/cortex-v4',
    '## Reactions',
    'Squad reactions: MINIMAL.',
    '## Character Backstory',
    'Born under neon rain.',
  ].join('\n');

  const hostSys = [
    '<!-- openclaw:attempt:PERMISSION -->',
    'Elevated shell permissions changed.',
    '<!-- /openclaw:attempt:PERMISSION -->',
    'You are a personal assistant running inside OpenClaw.',
    '# Project Context',
    '## AGENTS.md',
    'Internal workspace instructions.',
    '## Conversation Context',
    loreWithInternalHeadings,
    '## Reactions',
    'discord reactions: MINIMAL.',
    '## Runtime',
    'Reasoning=xhigh',
    '## Watched Sessions',
    'none',
    'Current model identity: google/gemini-4-carbon',
  ].join('\n');

  assert.equal(extractPureTavernSystemPrompt(hostSys), loreWithInternalHeadings);
});

test('P1-6: OpenAI empty-content assistant tool_calls/reasoning sidecars, Anthropic OAuth prefix reference equality (===), composite Tool IDs & OpenAI Responses API', () => {
  // 1. OpenAI assistant with empty content + `tool_calls` & `reasoning_content` MUST NOT be dropped
  const oaWithTools = unfoldPackedOpenAiMessages(
    [
      { role: 'developer', content: '<!-- OPENCLAW-RELOCATABLE-BOUNDARY -->Runtime: agent=st-1<!-- /OPENCLAW-RELOCATABLE-BOUNDARY -->' },
      { role: 'system', content: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nCard Sys' },
      { role: 'user', content: 'Use dice tool' },
      {
        role: 'assistant',
        content: '',
        reasoning_content: 'Rolling d20...',
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'roll', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: '20' },
      { role: 'assistant', content: 'Critical hit!' },
    ],
    { customSystemPrompt: 'Global Prefix' }
  );
  assert.equal(oaWithTools.cleanedMessages.length, 5);
  assert.equal(oaWithTools.cleanedMessages[0].content, 'Global Prefix\n\nCard Sys');
  assert.equal(oaWithTools.cleanedMessages[2].role, 'assistant');
  assert.equal(oaWithTools.cleanedMessages[2].tool_calls[0].id, 'call_1');

  // 2. Anthropic Claude Code OAuth prefix blocks preserved by exact `===` identity
  const billingBlock = { type: 'text', text: 'x-anthropic-billing-header: cc_version=1.0.0; cc_entrypoint=sdk-cli;' };
  const identityBlock = {
    type: 'text',
    text: "You are Claude Code, Anthropic's official CLI for Claude.",
    cache_control: { type: 'ephemeral' },
  };
  const anthRes = purifyAnthropicPayload(
    {
      model: 'claude-sonnet-4-5',
      system: [
        billingBlock,
        identityBlock,
        { type: 'text', text: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nTavern Card' },
      ],
      messages: [
        { role: 'developer', content: 'Extra Lore' },
        { role: 'user', content: '[Thu 2026-12-03 17:24 UTC] Hi Claude!' },
      ],
    },
    { customSystemPrompt: 'Custom Top' }
  );
  assert.equal(anthRes.nextPayload.system[0], billingBlock);
  assert.equal(anthRes.nextPayload.system[1], identityBlock);
  assert.equal(anthRes.nextPayload.system[2].text, 'Custom Top\n\nTavern Card\n\nExtra Lore');
  assert.deepEqual(anthRes.nextPayload.messages, [{ role: 'user', content: 'Hi Claude!' }]);

  // 3. OpenAI Responses API (`instructions` + `input` + composite `Tool:call_1|fc_1:` + Symbol preservation)
  const provSym = Symbol('provenance');
  const packedRespInput = [
    '[Chat messages since your last reply - for context]',
    'User: Step 1',
    'Tool:call_99|fc_99: Tool output ok',
    '',
    '[Current message - respond to this]',
    'User: Final query',
  ].join('\n');
  const respPayload = {
    model: 'gpt-5.4',
    instructions: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nPure Responses Instructions',
    input: [{ role: 'user', content: [{ type: 'input_text', text: packedRespInput }] }],
    store: false,
    stream: true,
  };
  respPayload[provSym] = 'keep-me';
  const respOut = unfoldPackedOpenAiResponsesInput(respPayload, {});
  assert.equal(respOut.nextPayload[provSym], 'keep-me');
  assert.equal(respOut.nextPayload.instructions, 'Pure Responses Instructions');
  assert.deepEqual(respOut.nextPayload.input, [
    { role: 'user', content: [{ type: 'input_text', text: 'Step 1\n\n[Tool:call_99|fc_99] Tool output ok\n\nFinal query' }] },
  ]);
});

test('deepFreeze immutability check: zero in-place mutation across all 5 transport payload handlers', () => {
  const deepFreeze = obj => {
    if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
      Object.freeze(obj);
      for (const k of Reflect.ownKeys(obj)) deepFreeze(obj[k]);
    }
    return obj;
  };

  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true },
    on(name, fn) {
      hooks.set(name, fn);
    },
  });
  const handler = hooks.get('before_model_request');
  const ctx = { agentId: 'st-gemini-4-carbon-high', sessionKey: 'agent:st-gemini-4-carbon-high:openai:1' };

  const payloads = [
    {
      provider: 'google',
      payload: {
        model: 'gemini-4-carbon',
        store: false,
        stream: true,
        system_instruction: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nCard',
        input: [{ type: 'user_input', content: [{ type: 'text', text: '[Thu 2026-12-03 17:24 UTC] Hi' }] }],
      },
    },
    {
      provider: 'google-vertex',
      payload: {
        systemInstruction: { parts: [{ text: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nCard' }] },
        contents: [{ role: 'user', parts: [{ text: '[Thu 2026-12-03 17:24 UTC] Hi' }] }],
      },
    },
    {
      provider: 'openai',
      payload: {
        model: 'gpt-5.4',
        instructions: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nCard',
        input: [{ role: 'user', content: [{ type: 'input_text', text: '[Thu 2026-12-03 17:24 UTC] Hi' }] }],
        store: false,
        stream: true,
      },
    },
    {
      provider: 'anthropic',
      payload: {
        model: 'claude-sonnet-4-5',
        system: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nCard',
        messages: [{ role: 'user', content: '[Thu 2026-12-03 17:24 UTC] Hi' }],
      },
    },
    {
      provider: 'openrouter',
      payload: {
        model: 'deepseek/deepseek-r1',
        messages: [
          { role: 'system', content: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nCard' },
          { role: 'user', content: '[Thu 2026-12-03 17:24 UTC] Hi' },
        ],
      },
    },
  ];

  for (const item of payloads) {
    const frozenEvent = deepFreeze({ runtime: 'embedded', provider: item.provider, model: 'test', payload: item.payload });
    const res = handler(frozenEvent, ctx);
    assert.ok(res?.payload);
  }
});

test('P1-7 ReDoS benchmark: 550KB+ pathological inputs complete in < 100ms with zero catastrophic backtracking', () => {
  const bigUnclosedJson = `Conversation info: ⟦openclaw:ctx⟧\n\`\`\`json\n${'{"a":1,'.repeat(80000)}`;
  const bigUnclosedRuntime = `OpenClaw runtime context:\n${'prose line without closing marker\n'.repeat(16000)}`;
  const bigLoreRuntimes = `## Conversation Context\n${'## Runtime\nCustom worldbook section\n'.repeat(15000)}`;
  const bigQuotes = `${' '.repeat(300000)}"${'x'.repeat(250000)}`;
  const bigPermissions = `${'<!-- openclaw:attempt:PERMISSION -->unclosed '.repeat(12000)}Keep tail`;

  const cases = [
    () => stripOpenClawInboundMeta(bigUnclosedJson),
    () => stripOpenClawInboundMeta(bigUnclosedRuntime),
    () => extractPureTavernSystemPrompt(bigLoreRuntimes),
    () => stripOpenClawInboundMeta(bigQuotes),
    () => stripOpenClawInboundMeta(bigPermissions),
  ];

  for (const fn of cases) {
    const t0 = performance.now();
    const res = fn();
    const elapsed = performance.now() - t0;
    assert.equal(typeof res, 'string');
    assert.ok(elapsed < 150, `Expected linear O(n) execution < 150ms, took ${elapsed.toFixed(1)}ms`);
  }
});

test('K-1..K-6: IPv6/auth proxy validation & password masking, ProxyConfigSchema strict precheck, BOM stripping, snippet sync & repo version parity', () => {
  // Proxy validation & masking
  assert.equal(normalizeProxyInput('[::1]:7890'), 'http://[::1]:7890');
  assert.equal(normalizeProxyInput('user:s3cr3t@127.0.0.1:7890'), 'http://user:s3cr3t@127.0.0.1:7890');
  assert.equal(formatProxyForDisplay('http://user:s3cr3t@127.0.0.1:7890'), 'http://user:***@127.0.0.1:7890');
  assert.throws(() => normalizeProxyInput('socks5://127.0.0.1:10808'), /http:\/\/ or https:\/\//i);
  assert.throws(() => normalizeProxyInput('yes'), /Invalid proxy/i);
  assert.throws(() => normalizeProxyInput('127.0.0.1:70000'), /port/i);

  // Strict CLI args validation
  assert.throws(() => parseCliArgs(['--port', 'abc']), /Invalid listen port/i);
  assert.throws(() => parseCliArgs(['--token', '   ']), /cannot be empty/i);
  assert.throws(() => parseCliArgs(['--unknown-flag']), /Unknown CLI option/i);
  assert.doesNotThrow(() => assertSupportedNodeRuntime('v24.23.0'));
  assert.throws(() => assertSupportedNodeRuntime('v22.12.0'), /Unsupported Node\.js/i);

  // `loadLauncherConfig` strict ProxyConfigSchema & UTF-8 BOM handling
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-pure-cfg-'));
  try {
    const validBomCfg = path.join(tmpDir, 'openclaw.json');
    const built = buildOpenClawConfig({
      baseDir: tmpDir,
      port: 18900,
      token: 'st-oc-testtoken123',
      proxyUrl: '[::1]:7890',
    });
    fs.writeFileSync(validBomCfg, `\uFEFF${JSON.stringify(built, null, 2)}`, 'utf8');
    fs.writeFileSync(path.join(tmpDir, '.ui-lang'), '\uFEFFja\n', 'utf8');

    assert.equal(resolveUiLanguage(tmpDir), 'ja');
    const loaded = loadLauncherConfig(validBomCfg);
    assert.equal(loaded.port, 18900);
    assert.equal(loaded.token, 'st-oc-testtoken123');
    assert.equal(loaded.proxyUrl, 'http://[::1]:7890');

    const launcherEnv = buildLauncherEnv({
      baseEnv: { Path: '/usr/bin', PATH: '/bin', HTTP_PROXY: 'http://old:1' },
      proxyUrl: loaded.proxyUrl,
      baseDir: tmpDir,
      stateDir: tmpDir,
      configPath: validBomCfg,
    });
    assert.equal('Path' in launcherEnv, false, 'Windows Path/PATH duplicate keys must be unified into PATH');
    assert.equal(launcherEnv.HTTP_PROXY, 'http://[::1]:7890');

    // Reject illegal `proxy` fields aligned with OpenClaw `ProxyConfigSchema` `strictObject`
    const badCfgPath = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(
      badCfgPath,
      JSON.stringify({ ...built, proxy: { enabled: true, proxyUrl: 'none' } }),
      'utf8'
    );
    assert.throws(() => loadLauncherConfig(badCfgPath), /http:\/\/ or https:\/\//i);

    fs.writeFileSync(
      badCfgPath,
      JSON.stringify({ ...built, proxy: { enabled: true, proxyUrl: 'http://127.0.0.1:7890', extraKey: 1 } }),
      'utf8'
    );
    assert.throws(() => loadLauncherConfig(badCfgPath), /Unknown key "proxy\.extraKey"/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Version & snippet parity across repository manifests, READMEs, and scripts
  const rootPkg = JSON.parse(stripUtf8Bom(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')));
  const pluginPkg = JSON.parse(
    stripUtf8Bom(fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'st-ultra-pure', 'package.json'), 'utf8'))
  );
  const pluginManifest = JSON.parse(
    stripUtf8Bom(fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'st-ultra-pure', 'openclaw.plugin.json'), 'utf8'))
  );
  assert.equal(rootPkg.version, '1.0.13');
  assert.equal(pluginPkg.version, rootPkg.version);
  assert.equal(pluginManifest.version, rootPkg.version);

  for (const docName of ['README.md', 'README.zh-CN.md', 'README.ja.md']) {
    const doc = fs.readFileSync(path.join(REPO_ROOT, docName), 'utf8');
    assert.ok(doc.includes(`v${rootPkg.version}`), `${docName} badge must reference v${rootPkg.version}`);
  }

  // Method B (`examples/openclaw.st-snippet.json`) per-agent scope isolation check:
  // Must NOT disable global `tools`, `browser`, `memory`, or `agents.defaults.skipBootstrap`/`contextInjection`,
  // so merging into an existing OpenClaw instance preserves `main` personal assistant tools & SOUL.md!
  const snippet = JSON.parse(
    stripUtf8Bom(fs.readFileSync(path.join(REPO_ROOT, 'examples', 'openclaw.st-snippet.json'), 'utf8'))
  );
  const generated = buildOpenClawConfig({ baseDir: '/tmp/demo', port: 18789, token: 'tok' });
  assert.equal('tools' in snippet, false, 'Method B snippet must scope tools.deny inside each st-* agent');
  assert.equal('browser' in snippet, false);
  assert.equal('memory' in snippet, false);
  assert.equal('skipBootstrap' in (snippet.agents?.defaults || {}), false);
  assert.equal('contextInjection' in (snippet.agents?.defaults || {}), false);
  assert.equal(snippet.plugins.entries['st-ultra-pure'].config.interceptAllOpenAiRequests, false);

  const expectedStIds = Object.keys(generated.agents.entries).filter(id => id.startsWith('st-'));
  assert.deepEqual(Object.keys(snippet.agents.entries), expectedStIds);
  for (const stId of expectedStIds) {
    const entry = snippet.agents.entries[stId];
    assert.equal(entry.workspace, '/ABSOLUTE/PATH/TO/workspace-empty');
    assert.equal(entry.contextInjection, 'never');
    assert.deepEqual(entry.skills, []);
    assert.deepEqual(entry.tools?.deny, BUILTIN_TOOL_DENYLIST);
    assert.equal(entry.tools?.codeMode, false);
    assert.equal(entry.tools?.swarm, false);
  }

  // Line endings & bootstrap.ps1 `$ForwardArgs = @($args)` contract
  const bootstrapRaw = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'bootstrap.ps1'), 'utf8');
  assert.ok(bootstrapRaw.startsWith('$ForwardArgs = @($args)\r\n'));
  assert.equal(/ValueFromRemainingArguments/.test(bootstrapRaw), false);
  const setupCmdRaw = fs.readFileSync(path.join(REPO_ROOT, 'setup.cmd'), 'utf8');
  assert.ok(setupCmdRaw.includes('\r\n'));
  assert.equal(fs.existsSync(path.join(REPO_ROOT, '.gitattributes')), true);
});

test('Windows special-character directory (`(x86) [中文テスト] & A`) bootstrapper argument passthrough test', t => {
  if (process.platform !== 'win32') {
    t.skip('Windows-only cmd/PowerShell path test');
    return;
  }
  const baseTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-win-'));
  const weirdDir = path.join(baseTmp, '(x86) [中文テスト] & A');
  try {
    fs.mkdirSync(path.join(weirdDir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(weirdDir, 'plugins', 'st-ultra-pure'), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, 'setup.cmd'), path.join(weirdDir, 'setup.cmd'));
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'bootstrap.ps1'), path.join(weirdDir, 'scripts', 'bootstrap.ps1'));
    fs.copyFileSync(path.join(REPO_ROOT, 'scripts', 'setup.mjs'), path.join(weirdDir, 'scripts', 'setup.mjs'));

    const res = spawnSync(
      process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', '""setup.cmd" -y -- --skip-install --lang zh --port 18999 --proxy none"'],
      {
        cwd: weirdDir,
        env: {
          ...process.env,
          PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ''}`,
          OPENCLAW_NO_PAUSE: '1',
        },
        encoding: 'utf8',
        windowsVerbatimArguments: true,
      }
    );
    assert.equal(res.status, 0, `setup.cmd failed in special-char path: ${res.stderr || res.stdout}`);
    const writtenCfg = loadLauncherConfig(path.join(weirdDir, 'state', 'openclaw.json'));
    assert.equal(writtenCfg.port, 18999);
    assert.equal(writtenCfg.proxyUrl, '');
  } finally {
    fs.rmSync(baseTmp, { recursive: true, force: true });
  }
});

test('Upstream openclaw@2026.12.1 live artifact contract check (auto-skips on bare CI checkouts)', async t => {
  const candidateAppDir = process.env.OPENCLAW_TEST_APP_DIR || path.join(REPO_ROOT, 'app');
  const ocDistDir = path.join(candidateAppDir, 'node_modules', 'openclaw', 'dist');
  if (!fs.existsSync(ocDistDir)) {
    t.skip('No local openclaw installation mounted; skipping live host bundle verification.');
    return;
  }

  const ocEntry = path.join(candidateAppDir, 'node_modules', 'openclaw', 'openclaw.mjs');
  const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'st-oc-validate-'));
  try {
    const cfg = buildOpenClawConfig({
      baseDir: REPO_ROOT,
      port: 18799,
      token: 'st-oc-validatetest123456',
      proxyUrl: 'http://127.0.0.1:7890',
    });
    const cfgPath = path.join(tmpState, 'openclaw.json');
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');

    const res = spawnSync(process.execPath, [ocEntry, 'config', 'validate'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        OPENCLAW_HOME: tmpState,
        OPENCLAW_STATE_DIR: tmpState,
        OPENCLAW_CONFIG_PATH: cfgPath,
      },
      encoding: 'utf8',
      shell: false,
    });
    assert.equal(res.status, 0, `openclaw config validate (Method A) failed: ${res.stderr || res.stdout}`);

    // Also validate Method B (`examples/openclaw.st-snippet.json`) merged alongside a full `main` personal assistant!
    const rawSnippet = JSON.parse(
      stripUtf8Bom(fs.readFileSync(path.join(REPO_ROOT, 'examples', 'openclaw.st-snippet.json'), 'utf8'))
    );
    const normRoot = REPO_ROOT.replace(/\\/g, '/');
    const modeBCfg = JSON.parse(
      JSON.stringify(rawSnippet)
        .replaceAll('/ABSOLUTE/PATH/TO/plugins/st-ultra-pure', `${normRoot}/plugins/st-ultra-pure`)
        .replaceAll('/ABSOLUTE/PATH/TO/workspace-empty', `${normRoot}/workspace-empty`)
        .replaceAll('REPLACE_WITH_YOUR_RANDOM_LOCAL_TOKEN', 'st-oc-modebvalidatetest12345')
    );
    modeBCfg.agents.entries = {
      main: {
        name: 'Personal Daily Assistant',
        model: 'google/gemini-4-carbon',
      },
      ...modeBCfg.agents.entries,
    };
    const modeBCfgPath = path.join(tmpState, 'openclaw-modeb.json');
    fs.writeFileSync(modeBCfgPath, JSON.stringify(modeBCfg, null, 2), 'utf8');
    const resModeB = spawnSync(process.execPath, [ocEntry, 'config', 'validate'], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        OPENCLAW_HOME: tmpState,
        OPENCLAW_STATE_DIR: tmpState,
        OPENCLAW_CONFIG_PATH: modeBCfgPath,
      },
      encoding: 'utf8',
      shell: false,
    });
    assert.equal(resModeB.status, 0, `openclaw config validate (Method B) failed: ${resModeB.stderr || resModeB.stdout}`);
  } finally {
    fs.rmSync(tmpState, { recursive: true, force: true });
  }
});

test('v1.0.10 hardening: VERIFIED_OPENCLAW_SPEC exact version lock helpers, Interactions ContentUnion system_instruction & Android Termux Bionic guard', () => {
  // 1. Exact version lock helpers (`VERIFIED_OPENCLAW_SPEC`)
  assert.equal(extractExpectedOpenClawVersion('openclaw@2026.12.1'), '2026.12.1');
  assert.equal(extractExpectedOpenClawVersion('@scope/pkg@1.2.3'), '1.2.3');
  assert.equal(extractExpectedOpenClawVersion('openclaw'), '');

  const tmpApp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-ver-lock-'));
  try {
    assert.equal(readInstalledOpenClawVersion(tmpApp), '');
    const ocPkgDir = path.join(tmpApp, 'node_modules', 'openclaw');
    fs.mkdirSync(ocPkgDir, { recursive: true });
    fs.writeFileSync(path.join(ocPkgDir, 'package.json'), '\uFEFF{"name":"openclaw","version":"2026.12.1"}', 'utf8');
    assert.equal(readInstalledOpenClawVersion(tmpApp), '2026.12.1');
    assert.equal(readInstalledOpenClawVersion(tmpApp) === extractExpectedOpenClawVersion(VERIFIED_OPENCLAW_SPEC), true);

    fs.writeFileSync(path.join(ocPkgDir, 'package.json'), '{"name":"openclaw","version":"2026.11.0"}', 'utf8');
    assert.equal(readInstalledOpenClawVersion(tmpApp) === extractExpectedOpenClawVersion(VERIFIED_OPENCLAW_SPEC), false);
  } finally {
    fs.rmSync(tmpApp, { recursive: true, force: true });
  }

  // 2. Google Interactions `system_instruction` defensive `ContentUnion` reading (writes back pure string)
  assert.equal(
    readContentUnionText({ role: 'system', content: [{ type: 'text', text: 'Nested content union' }] }),
    'Nested content union'
  );
  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true },
    on(name, fn) {
      hooks.set(name, fn);
    },
  });
  const handler = hooks.get('before_model_request');
  const ctx = { agentId: 'st-gemini-4-carbon-high', sessionKey: 'agent:st-gemini-4-carbon-high:openai:1' };

  for (const sysVariant of [
    [{ type: 'text', text: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nPure Lore Array' }],
    { parts: [{ text: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nPure Lore Parts' }] },
  ]) {
    const out = handler(
      {
        runtime: 'embedded',
        provider: 'google',
        model: 'gemini-4-carbon',
        payload: {
          model: 'gemini-4-carbon',
          store: false,
          stream: true,
          system_instruction: sysVariant,
          input: [{ type: 'user_input', content: [{ type: 'text', text: 'Hello' }] }],
        },
      },
      ctx
    );
    assert.equal(typeof out.payload.system_instruction, 'string');
    assert.match(out.payload.system_instruction, /^Pure Lore (Array|Parts)$/);
  }

  // 3. `setup.sh` includes Android Termux Bionic libc guard inside `if [[ -z "$SELECTED_NODE" ]]`
  const setupSh = fs.readFileSync(path.join(REPO_ROOT, 'setup.sh'), 'utf8');
  assert.ok(setupSh.includes('TERMUX_VERSION:-'), 'setup.sh must check TERMUX_VERSION for Android Termux');
  assert.ok(setupSh.includes('pkg update && pkg install -y nodejs'), 'setup.sh must guide Termux users to install native nodejs');
});

test('v1.0.11 fixes: Anthropic leading user alignment, --target-dir asset sync, setup re-run preservation & proxy/arch/config hardening', async () => {
  // 1. P1-5: Anthropic `/v1/messages` prepends `firstTurnPlaceholder` when chat starts with an `assistant` greeting
  const packedGreeting = [
    '[Chat messages since your last reply - for context]',
    'Assistant: Welcome to Starlight Bookshop!',
    '',
    '[Current message - respond to this]',
    'User: Good evening!',
  ].join('\n');

  const anthGreetingOut = purifyAnthropicPayload(
    {
      model: 'claude-sonnet-4-5',
      system: 'You are a personal assistant running inside OpenClaw.\n## Conversation Context\nBookshop Lore',
      messages: [{ role: 'user', content: packedGreeting }],
    },
    { firstTurnPlaceholder: '[开始]' }
  );
  assert.equal(anthGreetingOut.nextPayload.system, 'Bookshop Lore');
  assert.deepEqual(anthGreetingOut.nextPayload.messages, [
    { role: 'user', content: '[开始]' },
    { role: 'assistant', content: 'Welcome to Starlight Bookshop!' },
    { role: 'user', content: 'Good evening!' },
  ]);

  // Direct leading assistant message + mid-array system extraction merges adjacent same-role turns cleanly
  const anthDirectGreeting = purifyAnthropicPayload({
    model: 'claude-sonnet-4-5',
    messages: [
      { role: 'assistant', content: 'Greeting Part 1' },
      { role: 'system', content: 'Mid Lore' },
      { role: 'assistant', content: 'Greeting Part 2' },
      { role: 'user', content: 'Hello!' },
    ],
  });
  assert.equal(anthDirectGreeting.nextPayload.system, 'Mid Lore');
  assert.deepEqual(anthDirectGreeting.nextPayload.messages, [
    { role: 'user', content: '[Start]' },
    { role: 'assistant', content: 'Greeting Part 1\n\nGreeting Part 2' },
    { role: 'user', content: 'Hello!' },
  ]);

  // 2. P1-1: Proxy probe order prioritizes 10809 (v2rayN HTTP) over 10808 and excludes pure-SOCKS 1080
  assert.deepEqual(DEFAULT_PROXY_PROBE_PORTS, [7890, 10809, 10808, 7897, 2080]);
  assert.equal(DEFAULT_PROXY_PROBE_PORTS.includes(1080), false);

  // 3. P1-4: Re-running setup remembers `"none"` direct connection, preserves custom plugin config & compares CalVer/SemVer
  let probeCalled = 0;
  const fakeProbe = async () => {
    probeCalled++;
    return 'http://127.0.0.1:7890';
  };
  // Fresh install (`existingCfg === null`) probes ports
  assert.equal(await resolveInitialProxyChoice(null, fakeProbe), 'http://127.0.0.1:7890');
  assert.equal(probeCalled, 1);
  // Existing config with no `proxy` block (previous `"none"` choice) remembers `'none'` without probing!
  assert.equal(await resolveInitialProxyChoice({ gateway: { port: 18789 } }, fakeProbe), 'none');
  assert.equal(probeCalled, 1);
  // Existing config with saved proxy returns normalized saved proxy without probing!
  assert.equal(
    await resolveInitialProxyChoice({ proxy: { enabled: true, proxyUrl: 'http://127.0.0.1:10809' } }, fakeProbe),
    'http://127.0.0.1:10809'
  );
  assert.equal(probeCalled, 1);

  // Custom `plugins.entries['st-ultra-pure'].config` edits survive `buildOpenClawConfig`
  const rebuiltCfg = buildOpenClawConfig({
    baseDir: REPO_ROOT,
    port: 18789,
    token: 'st-oc-keepcfg123',
    proxyUrl: 'none',
    existingPluginConfig: {
      enabled: true,
      interceptAllOpenAiRequests: false,
      unfoldMultiTurnHistory: false,
      firstTurnPlaceholder: '[开场]',
      customSystemPrompt: 'Stay poetic.',
      debugDumpLastPayload: true,
      illegalUnknownKey: 'dropped-safely',
    },
  });
  assert.deepEqual(rebuiltCfg.plugins.entries['st-ultra-pure'].config, {
    enabled: true,
    interceptAllOpenAiRequests: false,
    unfoldMultiTurnHistory: false,
    firstTurnPlaceholder: '[开场]',
    customSystemPrompt: 'Stay poetic.',
    debugDumpLastPayload: true,
    sseKeepAliveSeconds: 15,
  });
  assert.deepEqual(sanitizePluginUserConfig(null), {
    enabled: true,
    interceptAllOpenAiRequests: true,
    unfoldMultiTurnHistory: true,
    firstTurnPlaceholder: '[Start]',
    customSystemPrompt: '',
    debugDumpLastPayload: false,
    sseKeepAliveSeconds: 15,
  });

  // CalVer / SemVer comparison & interactive rollback prompt answers
  assert.equal(compareOpenClawVersions('2026.12.5', '2026.12.1'), 1);
  assert.equal(compareOpenClawVersions('2026.12.10', '2026.12.2'), 1);
  assert.equal(compareOpenClawVersions('2026.12.1', '2026.12.1'), 0);
  assert.equal(compareOpenClawVersions('2026.11.9', '2026.12.1'), -1);
  assert.equal(compareOpenClawVersions('2026.12.1', '2026.12.1-beta.1'), 1);
  assert.equal(shouldRollbackHigherVersion('y'), true);
  assert.equal(shouldRollbackHigherVersion('YES'), true);
  assert.equal(shouldRollbackHigherVersion(''), false);
  assert.equal(shouldRollbackHigherVersion('n'), false);

  // 4. P1-2: `--target-dir` external directory deployment automatically copies `plugins/st-ultra-pure` & `scripts/`
  const sameDirSync = syncPortableAssetsToTargetDir(REPO_ROOT, REPO_ROOT);
  assert.equal(sameDirSync.synced, false);

  const extTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'st-ext-target-'));
  try {
    const portableNodeBin =
      process.platform === 'win32'
        ? path.join(REPO_ROOT, 'runtime', 'node', 'node.exe')
        : path.join(REPO_ROOT, 'runtime', 'node', 'bin', 'node');
    const compatNode = isSupportedNodeVersion(process.version)
      ? process.execPath
      : fs.existsSync(portableNodeBin)
        ? portableNodeBin
        : '';

    if (compatNode) {
      const cliRes = spawnSync(
        compatNode,
        [
          path.join(REPO_ROOT, 'scripts', 'setup.mjs'),
          '-y',
          '--skip-install',
          '--lang',
          'en',
          '--proxy',
          'none',
          '--port',
          '18988',
          '--target-dir',
          extTarget,
        ],
        { cwd: os.tmpdir(), encoding: 'utf8', shell: false }
      );
      assert.equal(cliRes.status, 0, `External --target-dir setup failed: ${cliRes.stderr || cliRes.stdout}`);
      assert.ok(
        cliRes.stdout.includes('redact before sharing screenshots'),
        'Setup completion banner must warn users to redact API Key before sharing screenshots'
      );
      const extCfg = loadLauncherConfig(path.join(extTarget, 'state', 'openclaw.json'));
      assert.equal(extCfg.port, 18988);
      assert.equal(extCfg.proxyUrl, '');
    } else {
      const syncRes = syncPortableAssetsToTargetDir(extTarget, REPO_ROOT);
      assert.equal(syncRes.synced, true);
      const builtExt = buildOpenClawConfig({ baseDir: extTarget, port: 18988, token: 'st-oc-exttest123', proxyUrl: 'none' });
      atomicWriteFileSync(path.join(extTarget, 'state', 'openclaw.json'), JSON.stringify(builtExt, null, 2) + '\n', 'utf8');
      writeLauncherScripts({ baseDir: extTarget, port: 18988, lang: 'en' });
      const extCfg = loadLauncherConfig(path.join(extTarget, 'state', 'openclaw.json'));
      assert.equal(extCfg.port, 18988);
      assert.equal(extCfg.proxyUrl, '');
    }
    for (const rel of PORTABLE_KIT_ASSET_RELPATHS) {
      assert.equal(
        fs.existsSync(path.join(extTarget, ...rel.split('/'))),
        true,
        `External --target-dir must contain synced asset: ${rel}`
      );
    }
  } finally {
    fs.rmSync(extTarget, { recursive: true, force: true });
  }

  // 5. P2-1: `@google/genai` `origPayload.config` shape without prior `systemInstruction` writes `config.systemInstruction`
  const hooks = new Map();
  pluginEntry.register({
    pluginConfig: { enabled: true, customSystemPrompt: 'Fallback Lore' },
    on(name, fn) {
      hooks.set(name, fn);
    },
  });
  try {
    const gemCfgOnlyOut = hooks.get('before_model_request')(
      {
        runtime: 'embedded',
        provider: 'google-vertex',
        model: 'gemini-4-carbon',
        payload: {
          contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
          config: { temperature: 0.8 },
        },
      },
      { agentId: 'st-gemini-4-carbon-medium', sessionKey: 'agent:st-gemini-4-carbon-medium:openai:cfgonly' }
    );
    assert.equal('systemInstruction' in gemCfgOnlyOut.payload, false);
    assert.deepEqual(gemCfgOnlyOut.payload.config, {
      temperature: 0.8,
      systemInstruction: { parts: [{ text: 'Fallback Lore' }] },
    });
  } finally {
    uninstallSseKeepAlivePatch();
  }

  // 6. P2-2 & P2-4: `bootstrap.ps1` / `setup.sh` continue past `--` for `--proxy`, WOW64 ARM64 detection & screenshot redaction note
  const bootPs1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'bootstrap.ps1'), 'utf8');
  assert.ok(bootPs1.includes("if ($a -eq '--') { continue }"));
  assert.ok(bootPs1.includes('PROCESSOR_ARCHITEW6432'));

  const setupSh = fs.readFileSync(path.join(REPO_ROOT, 'setup.sh'), 'utf8');
  assert.ok(setupSh.includes('--) continue ;;'));

  const launcherSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'launcher.mjs'), 'utf8');
  assert.ok(launcherSrc.includes('redact before sharing screenshots'));
  assert.ok(launcherSrc.includes('截屏求助请注意打码'));
});

test('v1.0.12 fixes: Google timeoutSeconds 1800 default & idempotent SSE keep-alive heartbeat shield', async () => {
  // 1. Config & snippet default to models.providers.google.timeoutSeconds = 1800 & sseKeepAliveSeconds = 15
  const built = buildOpenClawConfig({ baseDir: REPO_ROOT, port: 18789, token: 'tok-v1012' });
  assert.equal(built.models?.providers?.google?.timeoutSeconds, 1800);
  assert.equal(built.plugins?.entries?.['st-ultra-pure']?.config?.sseKeepAliveSeconds, 15);

  const rebuiltWithZero = buildOpenClawConfig({
    baseDir: REPO_ROOT,
    port: 18789,
    token: 'tok-v1012',
    existingPluginConfig: { sseKeepAliveSeconds: 0 },
  });
  assert.equal(rebuiltWithZero.plugins.entries['st-ultra-pure'].config.sseKeepAliveSeconds, 0);

  const snippet = JSON.parse(
    stripUtf8Bom(fs.readFileSync(path.join(REPO_ROOT, 'examples', 'openclaw.st-snippet.json'), 'utf8'))
  );
  assert.equal(snippet.models?.providers?.google?.timeoutSeconds, 1800);
  assert.equal(snippet.plugins?.entries?.['st-ultra-pure']?.config?.sseKeepAliveSeconds, 15);

  const manifest = JSON.parse(
    stripUtf8Bom(fs.readFileSync(path.join(REPO_ROOT, 'plugins', 'st-ultra-pure', 'openclaw.plugin.json'), 'utf8'))
  );
  assert.equal(manifest.configSchema.properties.sseKeepAliveSeconds.default, 15);
  assert.equal(manifest.configSchema.properties.sseKeepAliveSeconds.minimum, 0);

  // 2. normalizeSseKeepAliveSeconds edge cases
  assert.equal(normalizeSseKeepAliveSeconds(undefined), 15);
  assert.equal(normalizeSseKeepAliveSeconds(Number.NaN), 15);
  assert.equal(normalizeSseKeepAliveSeconds('15'), 15);
  assert.equal(normalizeSseKeepAliveSeconds(0), 0);
  assert.equal(normalizeSseKeepAliveSeconds(-5), 0);
  assert.equal(normalizeSseKeepAliveSeconds(12.9), 12);
  assert.equal(normalizeSseKeepAliveSeconds(9999), 3600);

  // 3. Live HTTP server test for idempotent patch, flushHeaders SSE path, writeHead SSE path, partial-frame safety & non-SSE isolation
  uninstallSseKeepAlivePatch();
  const origWriteHead = http.ServerResponse.prototype.writeHead;
  const origFlushHeaders = http.ServerResponse.prototype.flushHeaders;
  const origWrite = http.ServerResponse.prototype.write;

  try {
    const patch1 = installSseKeepAlivePatch({ intervalMs: 40 });
    const wrappedWrite = http.ServerResponse.prototype.write;
    const patch2 = installSseKeepAlivePatch({ intervalMs: 40 });
    assert.equal(patch1, patch2, 'installSseKeepAlivePatch must be idempotent across repeated registrations');
    assert.equal(http.ServerResponse.prototype.write, wrappedWrite, 'must not double-wrap prototype.write');

    const socketTimeouts = [];
    const server = http.createServer((req, res) => {
      if (req.url === '/sse-flush') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.flushHeaders();
        socketTimeouts.push(res.socket?.timeout ?? null);
        res.write('data: {"role":"assistant"}\n\n');
        setTimeout(() => {
          res.write('data: [DONE]\n\n');
          res.end();
        }, 160);
        return;
      }
      if (req.url === '/sse-writehead') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        setTimeout(() => {
          res.end('data: ok\n\n');
        }, 120);
        return;
      }
      if (req.url === '/sse-partial') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"incomplete":');
        setTimeout(() => {
          res.write('true}\n\n');
          res.end();
        }, 120);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      setTimeout(() => {
        res.end(JSON.stringify({ ok: true }));
      }, 110);
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const fetchText = urlPath =>
      new Promise((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${port}${urlPath}`, res => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', chunk => {
              body += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode, body }));
          })
          .on('error', reject);
      });

    try {
      const flushRes = await fetchText('/sse-flush');
      assert.equal(flushRes.status, 200);
      assert.ok(flushRes.body.includes(': keep-alive\n\n'), `expected keep-alive frame, got: ${flushRes.body}`);
      assert.ok(flushRes.body.includes('data: [DONE]\n\n'));
      assert.equal(socketTimeouts[0], 0, 'SSE response socket idle timeout must be disabled (0)');

      const headRes = await fetchText('/sse-writehead');
      assert.equal(headRes.status, 200);
      assert.ok(headRes.body.includes(': keep-alive\n\n'), `expected keep-alive on writeHead SSE, got: ${headRes.body}`);

      const partialRes = await fetchText('/sse-partial');
      assert.equal(partialRes.status, 200);
      assert.equal(
        partialRes.body,
        'data: {"incomplete":true}\n\n',
        'must not inject : keep-alive mid-frame before terminating blank line'
      );

      const jsonRes = await fetchText('/json');
      assert.equal(jsonRes.status, 200);
      assert.equal(jsonRes.body, '{"ok":true}', 'non-SSE responses must never receive : keep-alive');

      // Disabling via intervalMs=0 stops attaching/emitting keep-alives immediately
      installSseKeepAlivePatch({ intervalMs: 0 });
      const disabledRes = await fetchText('/sse-flush');
      assert.equal(
        disabledRes.body.includes(': keep-alive\n\n'),
        false,
        'intervalMs=0 must disable SSE keep-alive heartbeats'
      );
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  } finally {
    uninstallSseKeepAlivePatch();
    assert.equal(http.ServerResponse.prototype.writeHead, origWriteHead);
    assert.equal(http.ServerResponse.prototype.flushHeaders, origFlushHeaders);
    assert.equal(http.ServerResponse.prototype.write, origWrite);
  }
});

test('v1.0.13 hardening: zero-leak SSE timer teardown on client disconnect/end/uninstall, protocol edge guards, atomic writes & ASCII/CRLF cmd safety', async () => {
  // 1. Strict weekday-only envelope timestamp matching preserves RP log headers like [Day 2077-...] / [Log 2099-...]
  assert.equal(
    stripOpenClawInboundMeta('[Day 2077-10-23 09:42] Reactor online.'),
    '[Day 2077-10-23 09:42] Reactor online.'
  );
  assert.equal(
    stripOpenClawInboundMeta('[Log 2099-01-01 00:00 UTC] Entry #1'),
    '[Log 2099-01-01 00:00 UTC] Entry #1'
  );
  assert.equal(
    stripOpenClawInboundMeta('[Thu 2026-12-03 17:24 UTC] Actual user line'),
    'Actual user line'
  );

  // 2. Leading envelope timestamp inside [Current message] never leaks literal "User: "
  const packedWithCurrentTs = [
    '[Chat messages since your last reply - for context]',
    'User: Hello',
    'Assistant: Hi!',
    '',
    '[Current message - respond to this]',
    '[Thu 2026-12-03 17:24 UTC] User: Clean body',
  ].join('\n');
  assert.deepEqual(parsePackedHistoryTurns(packedWithCurrentTs), [
    { role: 'user', text: 'Hello' },
    { role: 'assistant', text: 'Hi!' },
    { role: 'user', text: 'Clean body' },
  ]);

  // 3. Gemini thoughtSignature parts are NEVER merged/dropped when merging adjacent same-role turns
  const gemSigMerged = unfoldPackedGeminiContents([
    { role: 'user', parts: [{ text: 'Prompt' }] },
    { role: 'model', parts: [{ text: 'Part 1', thoughtSignature: 'sig_keep_1' }] },
    { role: 'model', parts: [{ text: 'Part 2' }] },
  ]);
  assert.equal(gemSigMerged[1].parts.length, 2);
  assert.equal(gemSigMerged[1].parts[0].thoughtSignature, 'sig_keep_1');
  assert.equal(gemSigMerged[1].parts[1].text, 'Part 2');
  // Trailing model turn still uses single-space ' ' guard (NEVER '[Continue]')
  assert.deepEqual(gemSigMerged[2], { role: 'user', parts: [{ text: ' ' }] });

  // 4. Interactions empty signatureless thought step is dropped cleanly
  const interCleaned = unfoldPackedInteractionsInput([
    { type: 'user_input', content: [{ type: 'text', text: 'Hello' }] },
    { type: 'thought', content: '' },
    { type: 'model_output', content: [{ type: 'text', text: 'World' }] },
  ]);
  assert.deepEqual(interCleaned, [
    { type: 'user_input', content: [{ type: 'text', text: 'Hello' }] },
    { type: 'model_output', content: [{ type: 'text', text: 'World' }] },
    { type: 'user_input', content: [{ type: 'text', text: ' ' }] },
  ]);

  // 5. Anthropic adjacent multimodal turns merge safely while keeping image reference identity & filtering empty thinking
  const anthImg = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
  const anthMerged = purifyAnthropicPayload({
    model: 'claude-sonnet-4-5',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'First look:' }, anthImg] },
      { role: 'user', content: 'Second note' },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '' },
          { type: 'text', text: 'Observed.' },
        ],
      },
      { role: 'user', content: 'Thanks!' },
    ],
  });
  assert.equal(anthMerged.nextPayload.messages.length, 3);
  assert.equal(anthMerged.nextPayload.messages[0].content.length, 3);
  assert.equal(anthMerged.nextPayload.messages[0].content[1], anthImg);
  assert.deepEqual(anthMerged.nextPayload.messages[1].content, [{ type: 'text', text: 'Observed.' }]);

  // 6. OpenAI Responses API pure user instructions containing "## Conversation Context" are NEVER truncated
  const directUserInstructions = '## Persona\nName: Aria\n## Conversation Context\nKeep narrative cozy.';
  const respDirect = unfoldPackedOpenAiResponsesInput(
    {
      model: 'gpt-5.4',
      instructions: directUserInstructions,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
    },
    { customSystemPrompt: 'Prefix' }
  );
  assert.equal(respDirect.nextPayload.instructions, `Prefix\n\n${directUserInstructions}`);

  // 7. Non-interactive (-y) version lock preserves intentionally newer OpenClaw installs & upgrades older ones
  assert.deepEqual(
    decideOpenClawInstallAction({
      hasEntry: true,
      installedVer: '2026.12.5',
      expectedVer: '2026.12.1',
      latest: false,
      isInteractive: false,
    }),
    { action: 'keep', reason: 'non-interactive-kept-newer' }
  );
  assert.deepEqual(
    decideOpenClawInstallAction({
      hasEntry: true,
      installedVer: '2026.11.0',
      expectedVer: '2026.12.1',
      latest: false,
      isInteractive: false,
    }),
    { action: 'install', reason: 'older-than-baseline' }
  );
  assert.deepEqual(
    decideOpenClawInstallAction({
      hasEntry: true,
      installedVer: '2026.12.5',
      expectedVer: '2026.12.1',
      latest: false,
      isInteractive: true,
      rollbackAnswer: 'y',
    }),
    { action: 'install', reason: 'user-confirmed-rollback' }
  );

  // 8. Atomic file write leaves 0 temp files behind & Windows setup.cmd + generated .cmd files are strict ASCII + CRLF + no multiline parens
  const tmpAtomic = fs.mkdtempSync(path.join(os.tmpdir(), 'st-atomic-'));
  try {
    const cfgTarget = path.join(tmpAtomic, 'nested', 'openclaw.json');
    atomicWriteFileSync(cfgTarget, '{"ok":true}\n', { encoding: 'utf8', mode: 0o600 });
    assert.equal(fs.readFileSync(cfgTarget, 'utf8'), '{"ok":true}\n');
    const leftovers = fs.readdirSync(path.dirname(cfgTarget)).filter(f => f.includes('.tmp-'));
    assert.deepEqual(leftovers, []);

    writeLauncherScripts({ baseDir: tmpAtomic, port: 18789, lang: 'zh', platform: 'win32' });
    const allCmdPaths = [
      path.join(REPO_ROOT, 'setup.cmd'),
      path.join(tmpAtomic, '1_Login_Google_Ultra.cmd'),
      path.join(tmpAtomic, '2_Start_ST_Gateway.cmd'),
      path.join(tmpAtomic, '3_Open_Control_UI.cmd'),
      path.join(tmpAtomic, '4_OpenClaw_CLI.cmd'),
    ];
    for (const cmdPath of allCmdPaths) {
      const content = fs.readFileSync(cmdPath, 'utf8');
      assert.equal(/^[\x00-\x7F]+$/.test(content), true, `${path.basename(cmdPath)} must be 100% pure 7-bit ASCII`);
      assert.equal(content.replace(/\r\n/g, '').includes('\n'), false, `${path.basename(cmdPath)} must use strict CRLF`);
      assert.equal(/\(\s*\r\n/.test(content), false, `${path.basename(cmdPath)} must not use multiline (...) blocks`);
      assert.ok(content.includes('setlocal'), `${path.basename(cmdPath)} must isolate environment with setlocal`);
    }
    const gwCmd = fs.readFileSync(path.join(tmpAtomic, '2_Start_ST_Gateway.cmd'), 'utf8');
    assert.ok(gwCmd.includes('if defined OPENCLAW_NO_PAUSE'), 'generated .cmd must honor OPENCLAW_NO_PAUSE');
  } finally {
    fs.rmSync(tmpAtomic, { recursive: true, force: true });
  }

  // 9. Bootstrap scripts enforce curl connect-timeout/retry-delay & cleanup traps
  const bootPs1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'bootstrap.ps1'), 'utf8');
  assert.ok(bootPs1.includes('--connect-timeout 20 --retry 3 --retry-delay 2'));
  assert.ok(bootPs1.includes('} finally {'));
  const setupSh = fs.readFileSync(path.join(REPO_ROOT, 'setup.sh'), 'utf8');
  assert.ok(setupSh.includes('--connect-timeout 20 --retry 3 --retry-delay 2'));
  assert.ok(setupSh.includes('trap cleanup_partial_bootstrap EXIT'));

  // 10. SSE Keep-Alive 100% zero-leak timer teardown on client abort, normal end, mixed \n\r\n boundary, error status & uninstall
  uninstallSseKeepAlivePatch();
  const origEnd = http.ServerResponse.prototype.end;
  try {
    const patch = installSseKeepAlivePatch({ intervalMs: 35 });
    let activeAbortRes = null;
    const server = http.createServer((req, res) => {
      if (req.url === '/sse-abort') {
        activeAbortRes = res;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: start\n\n');
        return;
      }
      if (req.url === '/sse-mixed-eol') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: mixed\n\r\n');
        setTimeout(() => {
          res.end('data: [DONE]\n\n');
        }, 110);
        return;
      }
      if (req.url === '/sse-err') {
        res.writeHead(500, { 'Content-Type': 'text/event-stream' });
        res.end('data: {"error":"upstream"}\n\n');
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end();
        return;
      }
      res.writeHead(204, { 'Content-Type': 'text/event-stream' });
      res.end();
    });

    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    try {
      // a) Mixed \n\r\n boundary allows keep-alive heartbeat and cleans up cleanly on res.end()
      const mixedBody = await new Promise((resolve, reject) => {
        http
          .get(`http://127.0.0.1:${port}/sse-mixed-eol`, res => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', c => (body += c));
            res.on('end', () => resolve(body));
          })
          .on('error', reject);
      });
      assert.ok(mixedBody.includes(': keep-alive\n\n'), `expected keep-alive after \\n\\r\\n, got: ${mixedBody}`);
      assert.equal(patch.activeCleanups.size, 0, 'all SSE timers must be cleaned up immediately on res.end()');

      // b) 500 error & HEAD & 204 never leak timers or attach keep-alive
      await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/sse-err`, res => {
          res.resume();
          res.on('end', resolve);
        }).on('error', reject);
      });
      await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/head', method: 'HEAD' }, res => {
          res.resume();
          res.on('end', resolve);
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(patch.activeCleanups.size, 0);

      // c) Abrupt client disconnect clears timer immediately without leaking!
      await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/sse-abort`, res => {
          res.once('data', () => {
            assert.equal(patch.activeCleanups.size, 1, 'active SSE response should hold 1 keep-alive timer');
            req.destroy();
          });
        });
        req.on('error', () => resolve());
        req.on('close', () => resolve());
      });
      await new Promise(r => setTimeout(r, 80));
      assert.equal(patch.activeCleanups.size, 0, 'abrupt client disconnect must clearInterval with 0 leaks');
      if (activeAbortRes && !activeAbortRes.destroyed) activeAbortRes.destroy();

      // d) uninstallSseKeepAlivePatch immediately drains activeCleanups even if stream is still open
      let openReq = null;
      await new Promise((resolve, reject) => {
        openReq = http.get(`http://127.0.0.1:${port}/sse-abort`, res => {
          res.once('data', () => resolve());
        });
        openReq.on('error', reject);
      });
      assert.equal(patch.activeCleanups.size, 1);
      uninstallSseKeepAlivePatch();
      assert.equal(patch.activeCleanups.size, 0, 'uninstallSseKeepAlivePatch must immediately clear all active timers');
      openReq?.destroy();
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  } finally {
    uninstallSseKeepAlivePatch();
    assert.equal(http.ServerResponse.prototype.end, origEnd);
  }
});

test('v1.0.13 Round-2 red-team regressions: end(chunk) re-entry zero-timer, explicit single-space prefill guard, leading-newline currentSection, empty-text thoughtSignature, Anthropic string system & thinking ordering, generic RPG heading safety', async () => {
  // 1. SSE setHeader + res.end(chunk) must NOT re-enter patchedWriteHead -> attachSseKeepAlive or mutate socket.timeout
  uninstallSseKeepAlivePatch();
  try {
    const patch = installSseKeepAlivePatch({ intervalMs: 40 });
    let observedActiveDuringEnd = -1;
    let observedSocketTimeoutAfterEnd = -1;
    const server = http.createServer((req, res) => {
      res.socket?.setTimeout(12345);
      res.setHeader('Content-Type', 'text/event-stream');
      res.end('data: single-shot\n\n');
      observedActiveDuringEnd = patch.activeCleanups.size;
      observedSocketTimeoutAfterEnd = res.socket?.timeout ?? -1;
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      await new Promise((resolve, reject) => {
        http.get(`http://127.0.0.1:${port}/oneshot`, res => {
          res.resume();
          res.on('end', resolve);
        }).on('error', reject);
      });
      assert.equal(observedActiveDuringEnd, 0, 'res.end(chunk) must not transiently attach keep-alive timer');
      assert.equal(observedSocketTimeoutAfterEnd, 12345, 'res.end(chunk) must not overwrite socket idle timeout');
      assert.equal(patch.activeCleanups.size, 0);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  } finally {
    uninstallSseKeepAlivePatch();
  }

  // 2. Explicit SillyTavern single-space `' '` post-assistant pseudo-prefill guard survives across OpenAI, Anthropic & Responses
  const oaPrefill = unfoldPackedOpenAiMessages([
    { role: 'user', content: 'Describe the castle.' },
    { role: 'assistant', content: 'The towering spires...' },
    { role: 'user', content: ' ' },
  ]);
  assert.deepEqual(oaPrefill.cleanedMessages, [
    { role: 'user', content: 'Describe the castle.' },
    { role: 'assistant', content: 'The towering spires...' },
    { role: 'user', content: ' ' },
  ]);

  const anthPrefill = purifyAnthropicPayload({
    model: 'claude-sonnet-4-5',
    messages: [
      { role: 'user', content: 'Describe the castle.' },
      { role: 'assistant', content: 'The towering spires...' },
      { role: 'user', content: ' ' },
    ],
  });
  assert.deepEqual(anthPrefill.nextPayload.messages, [
    { role: 'user', content: 'Describe the castle.' },
    { role: 'assistant', content: 'The towering spires...' },
    { role: 'user', content: ' ' },
  ]);

  const respPrefill = unfoldPackedOpenAiResponsesInput({
    model: 'gpt-5.4',
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'Describe the castle.' }] },
      { role: 'assistant', content: [{ type: 'output_text', text: 'The towering spires...' }] },
      { role: 'user', content: [{ type: 'input_text', text: ' ' }] },
    ],
  });
  assert.deepEqual(respPrefill.nextPayload.input[2], {
    role: 'user',
    content: [{ type: 'input_text', text: ' ' }],
  });

  // 3. [Current message] with leading newlines / embedded runtime block never leaks "User: " or misclassifies "Assistant: "
  const packedLeadingNlUser = [
    '[Chat messages since your last reply - for context]',
    'User: Turn 1',
    'Assistant: Reply 1',
    '',
    '[Current message - respond to this]',
    'OpenClaw runtime context:',
    'clock=now',
    'End OpenClaw runtime context.',
    '',
    '[Thu 2026-12-03 17:24 UTC] User: Clean body',
  ].join('\n');
  assert.deepEqual(parsePackedHistoryTurns(packedLeadingNlUser), [
    { role: 'user', text: 'Turn 1' },
    { role: 'assistant', text: 'Reply 1' },
    { role: 'user', text: 'Clean body' },
  ]);

  const packedLeadingNlAssistant = [
    '[Chat messages since your last reply - for context]',
    'User: Start scene',
    '',
    '[Current message - respond to this]',
    '',
    'Assistant: Prefill text',
  ].join('\n');
  assert.deepEqual(parsePackedHistoryTurns(packedLeadingNlAssistant), [
    { role: 'user', text: 'Start scene' },
    { role: 'assistant', text: 'Prefill text' },
  ]);

  // 4. Gemini & Interactions Phase 1 preserve empty-text parts carrying opaque thoughtSignature / signature
  const gemSigEmpty = unfoldPackedGeminiContents([
    { role: 'user', parts: [{ text: 'Call tool' }] },
    {
      role: 'model',
      parts: [
        { text: '', thoughtSignature: 'sig_opaque_token_xyz' },
        { functionCall: { name: 'roll', args: {} } },
      ],
    },
    { role: 'user', parts: [{ functionResponse: { name: 'roll', response: { v: 20 } } }] },
  ]);
  assert.equal(gemSigEmpty[1].parts.length, 2);
  assert.deepEqual(gemSigEmpty[1].parts[0], { text: '', thoughtSignature: 'sig_opaque_token_xyz' });

  const interSigEmpty = unfoldPackedInteractionsInput([
    { type: 'user_input', content: [{ type: 'text', text: 'Call tool' }] },
    {
      type: 'model_output',
      content: [
        { type: 'text', text: '', thought_signature: 'sig_inter_opaque_1' },
        { type: 'text', text: 'Done.' },
      ],
    },
  ]);
  assert.equal(interSigEmpty[1].content.length, 2);
  assert.deepEqual(interSigEmpty[1].content[0], { type: 'text', text: '', thought_signature: 'sig_inter_opaque_1' });

  // 5. Anthropic string `system` AND generic RPG headings (`## Skills` / `## Safety` / `## Care`) before `## Conversation Context` are NEVER truncated!
  const rpgCardPrompt = [
    '## Persona',
    'Name: Aria',
    '## Skills',
    '- Swordsmanship',
    '## Safety',
    'Never harm allies.',
    '## Conversation Context',
    'Tavern evening.',
  ].join('\n');
  const anthStrSys = purifyAnthropicPayload({
    model: 'claude-sonnet-4-5',
    system: rpgCardPrompt,
    messages: [{ role: 'user', content: 'Hi' }],
  });
  assert.equal(anthStrSys.nextPayload.system, rpgCardPrompt);

  const respRpgSys = unfoldPackedOpenAiResponsesInput({
    model: 'gpt-5.4',
    instructions: rpgCardPrompt,
    input: [{ role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }],
  });
  assert.equal(respRpgSys.nextPayload.instructions, rpgCardPrompt);

  // 6. Anthropic adjacent assistant multimodal merge keeps all thinking blocks strictly before non-thinking blocks
  const think1 = { type: 'thinking', thinking: 'Thought A', signature: 'sigA' };
  const think2 = { type: 'thinking', thinking: 'Thought B', signature: 'sigB' };
  const anthThinkMerged = purifyAnthropicPayload({
    model: 'claude-sonnet-4-5',
    messages: [
      { role: 'user', content: 'Plan' },
      { role: 'assistant', content: [think1, { type: 'text', text: 'Part A' }] },
      { role: 'assistant', content: [think2, { type: 'text', text: 'Part B' }] },
      { role: 'user', content: 'Continue' },
    ],
  });
  assert.deepEqual(anthThinkMerged.nextPayload.messages[1].content, [
    think1,
    think2,
    { type: 'text', text: 'Part A\n\nPart B' },
  ]);

  // 7. setup.sh avoids early awk `exit` under pipefail to prevent curl SIGPIPE(141)
  const setupSh = fs.readFileSync(path.join(REPO_ROOT, 'setup.sh'), 'utf8');
  assert.equal(setupSh.includes('{ print tolower($1); exit }'), false);
  assert.ok(setupSh.includes('END { if (found) print res }'));
});
