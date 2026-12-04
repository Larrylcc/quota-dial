const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const { AntigravityError, AntigravityMonitor, antigravityCliEnv, parseAntigravityUsage, readAntigravityQuota } = require('../src/antigravity');
const { AppServer, CodexError } = require('../src/app-server');
const { findCodexExecutable } = require('../src/codex-path');
const {
  QuotaMonitor,
  displayPercentage,
  formatAccessibleQuota,
  formatPlanName,
  formatResetTime,
  formatStatusQuota,
  orderTooltipWindows,
  quotaWindows,
  refreshIntervalMs,
  summarizeStatusWindows,
  windowIcon,
  windowLabel
} = require('../src/quota');
const { QuotaProvider } = require('../src/quota-provider');
const {
  ACTIVE_ICON,
  INACTIVE_ICON,
  MANAGE_PROVIDERS_COMMAND,
  PERCENTAGE_MODE_SETTING,
  PROVIDER_SPECS,
  RESET_TIME_FORMAT_SETTING,
  RESET_TIME_MODE_SETTING,
  buildManageHubItems,
  buildPercentageModeQuickPickItems,
  buildResetTimeQuickPickItems,
  buildTooltipActions,
  diffResetTimeConfig
} = require('../src/provider-controls');

const CHATGPT_ACCOUNT = { account: { type: 'chatgpt', email: 'first@example.test', planType: 'plus' } };
const SHORT_WINDOW = { windowDurationMins: 300, usedPercent: 22, resetsAt: 1795140000 };
const LONG_WINDOW = { windowDurationMins: 10080, usedPercent: 58, resetsAt: 1795744800 };
const SNAPSHOT = { primary: SHORT_WINDOW, secondary: LONG_WINDOW };
const AGY_REPORT = JSON.stringify({
  status: 'SUCCESS',
  num_turns: 0,
  command: {
    name: 'usage',
    data: {
      groups: [
        { name: 'Gemini Models', buckets: [
          { name: 'Weekly Limit', window: 'weekly', remaining_fraction: 0.785, reset_time: '2026-11-23T12:00:00Z' },
          { name: 'Five Hour Limit', window: 'five_hour', remaining_fraction: 0, reset_time: null }
        ] },
        { name: 'Other models', buckets: [
          { name: 'Monthly Limit', window: 'monthly', remaining_fraction: 0.42, reset_time: 'invalid' }
        ] }
      ]
    }
  }
});

test('Antigravity preserves model groups, quota windows, zero and unavailable reset times', () => {
  assert.deepEqual(parseAntigravityUsage(AGY_REPORT), [
    { group: 'Gemini Models', period: 'Weekly Limit', minutes: 10080, remaining: 79, resetAt: Date.parse('2026-11-23T12:00:00Z') },
    { group: 'Gemini Models', period: 'Five Hour Limit', minutes: 300, remaining: 0, resetAt: null },
    { group: 'Other models', period: 'Monthly Limit', minutes: null, remaining: 42, resetAt: null }
  ]);
  assert.throws(() => parseAntigravityUsage('{'), { code: 'connection' });
  assert.throws(() => parseAntigravityUsage(JSON.stringify({ ...JSON.parse(AGY_REPORT), num_turns: 1 })), { code: 'unsupported' });
});

test('Antigravity gates its read-only usage command on the CLI version', async () => {
  for (const installedVersion of ['agy version 1.1.10', 'v1.1.11-preview.1', 'unknown']) {
    const runOld = async (_executable, args) => {
      assert.deepEqual(args, ['--version']);
      return { stdout: installedVersion };
    };
    await assert.rejects(readAntigravityQuota('agy', undefined, runOld), { code: 'unsupported' });
  }

  const calls = [];
  const windows = await readAntigravityQuota('agy', undefined, async (_executable, args) => {
    calls.push(args);
    return { stdout: calls.length === 1 ? 'Antigravity CLI v1.1.11' : AGY_REPORT };
  });
  assert.deepEqual(calls, [['--version'], ['--print', '/usage', '--output-format', 'json']]);
  assert.equal(windows.length, 3);
});

test('both Antigravity commands use the VS Code user proxy and suppress the CLI updater', async () => {
  const hostSetting = process.env.AGY_CLI_DISABLE_AUTO_UPDATE;
  const proxy = 'http://proxy.example.test:3128';
  const http = { inspect: key => key === 'proxy' ? { globalValue: proxy } : undefined };
  const calls = [];
  await readAntigravityQuota('agy', undefined, async (_executable, args, options) => {
    calls.push(options);
    return { stdout: args[0] === '--version' ? '1.1.11' : AGY_REPORT };
  }, http);

  assert.equal(calls.length, 2);
  for (const { env, windowsHide } of calls) {
    assert.equal(windowsHide, true);
    assert.equal(env?.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
    assert.equal(env.HTTP_PROXY, proxy);
    assert.equal(env.HTTPS_PROXY, proxy);
  }
  assert.equal(process.env.AGY_CLI_DISABLE_AUTO_UPDATE, hostSetting);
});

test('a WSL window uses the local proxy and keeps inherited bypasses and case variants consistent', () => {
  const proxy = 'http://local.example.test:3128';
  const remote = 'http://remote.example.test:8080';
  const settings = {
    proxy: { globalLocalValue: proxy, globalRemoteValue: remote, globalValue: remote },
    noProxy: { globalValue: ['.internal.test'] }
  };
  const inherited = Object.freeze({ http_proxy: 'old', Https_Proxy: 'old', no_proxy: 'localhost', PATH: 'cli-bin' });
  const env = antigravityCliEnv({ inspect: key => settings[key] }, inherited);
  assert.equal(env.HTTP_PROXY, proxy);
  assert.equal(env.http_proxy, proxy);
  assert.equal(env.HTTPS_PROXY, proxy);
  assert.equal(env.Https_Proxy, proxy);
  assert.equal(env.NO_PROXY, 'localhost,.internal.test');
  assert.equal(env.no_proxy, env.NO_PROXY);
  assert.equal(env.PATH, 'cli-bin');
});

test('ambient CLI proxy settings survive when the local user proxy is absent or disabled', () => {
  const inherited = { http_proxy: 'http://shell.example.test:3128', NO_PROXY: 'localhost' };
  const otherProxy = 'http://elsewhere.example.test:8080';
  for (const settings of [
    {},
    { proxy: { globalValue: '   ' } },
    { proxy: { workspaceValue: otherProxy } },
    { proxy: { globalRemoteValue: otherProxy, globalValue: otherProxy } },
    { proxy: { globalValue: otherProxy }, proxySupport: { globalValue: 'off' } }
  ]) {
    const env = antigravityCliEnv({ inspect: key => settings[key] }, inherited);
    assert.deepEqual(env, { ...inherited, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
  }
});

test('Antigravity reports a sign-in requirement without exposing command output', async () => {
  const execute = async (_executable, args) => {
    if (args[0] === '--version') return { stdout: 'agy version 1.4.0' };
    throw Object.assign(new Error('CLI error'), { code: 1, stderr: 'Not authenticated' });
  };
  await assert.rejects(readAntigravityQuota('agy', undefined, execute), { code: 'signed-out', message: 'signed-out' });
});

test('changing the Antigravity executable cancels the previous query', async (t) => {
  const statuses = [];
  const windows = parseAntigravityUsage(AGY_REPORT);
  let requests = 0;
  let firstSignal;
  const monitor = new AntigravityMonitor((signal) => {
    if (++requests > 1) return Promise.resolve(windows);
    firstSignal = signal;
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }, (status) => statuses.push(status));
  t.after(() => monitor.dispose());

  void monitor.refresh();
  await monitor.reconnect();
  assert.equal(firstSignal.aborted, true);
  assert.deepEqual(statuses.map((status) => status.state), ['loading', 'ready']);
  assert.deepEqual(statuses[1].reading.windows, windows);
});

test('Antigravity distinguishes unavailable, zero remaining and temporarily stale readings', async (t) => {
  const windows = parseAntigravityUsage(AGY_REPORT);
  let failure = 'not-installed';
  const monitor = new AntigravityMonitor(async () => {
    if (failure) throw new AntigravityError(failure);
    return windows;
  }, () => {});
  t.after(() => monitor.dispose());

  assert.deepEqual(await monitor.refresh(), { state: 'not-installed', reading: undefined });
  failure = undefined;
  const ready = await monitor.refresh();
  assert.equal(ready.state, 'ready');
  assert.ok(ready.reading.windows.some(({ remaining }) => remaining === 0));
  failure = 'connection';
  assert.deepEqual(await monitor.refresh(), { state: 'connection', reading: ready.reading });
  failure = 'signed-out';
  assert.deepEqual(await monitor.refresh(), { state: 'signed-out', reading: undefined });
});

test('the refresh interval setting uses seconds and defaults to one minute', () => {
  const { default: seconds, minimum, maximum } = require('../package.json').contributes.configuration
    .properties['codexQuota.refreshIntervalSeconds'];
  assert.equal(refreshIntervalMs(seconds), 60_000);
  assert.equal(refreshIntervalMs(minimum), 1_000);
  assert.equal(refreshIntervalMs(120), 120_000);
  assert.equal(refreshIntervalMs(maximum), maximum * 1000);
  for (const value of [undefined, '120', 0, -1, 1.5, maximum + 1]) {
    assert.equal(refreshIntervalMs(value), 60_000);
  }
});

test('quota periods are sorted by duration and show remaining percentages', () => {
  assert.deepEqual(quotaWindows({ primary: LONG_WINDOW, secondary: SHORT_WINDOW }), [
    { minutes: 300, remaining: 78, resetAt: 1795140000000 },
    { minutes: 10080, remaining: 42, resetAt: 1795744800000 }
  ]);
  assert.deepEqual([300, 10080, 90, null].map(windowLabel), ['5h', '7d', '90m', null]);
  assert.deepEqual(
    [
      windowIcon(300),
      windowIcon(10080),
      windowIcon(90),
      windowIcon(null, 'Monthly Limit'),
      windowIcon(null, 'Session Limit'),
      windowIcon(null, '')
    ],
    ['clock', 'calendar', 'clock', 'calendar', 'clock', 'dashboard']
  );
  assert.equal(formatPlanName('pro'), 'Pro');
  assert.equal(formatPlanName('chatgpt_plus'), 'Chatgpt Plus');
  assert.equal(formatPlanName(''), '');
});

test('status bar formats periods with digit-free icons and aggregates multi-group periods by minimum', () => {
  const codexBoth = quotaWindows({ primary: LONG_WINDOW, secondary: SHORT_WINDOW });
  assert.equal(formatStatusQuota(codexBoth), '$(clock) 78% · $(calendar) 42%');
  assert.equal(formatAccessibleQuota(codexBoth, 'Quota'), '5h 78%, 7d 42%');

  const codexWeeklyOnly = quotaWindows({ primary: null, secondary: LONG_WINDOW });
  assert.equal(formatStatusQuota(codexWeeklyOnly), '$(calendar) 42%');
  assert.equal(formatAccessibleQuota(codexWeeklyOnly, 'Quota'), '7d 42%');

  const agyMultiGroup = [
    { group: 'Gemini Models', period: 'Weekly Limit', minutes: 10080, remaining: 92, resetAt: 1796313938000 },
    { group: 'Gemini Models', period: 'Five Hour Limit', minutes: 300, remaining: 84, resetAt: 1795888166000 },
    { group: 'Claude and GPT models', period: 'Weekly Limit', minutes: 10080, remaining: 70, resetAt: null },
    { group: 'Claude and GPT models', period: 'Five Hour Limit', minutes: 300, remaining: 100, resetAt: null }
  ];
  assert.deepEqual(summarizeStatusWindows(agyMultiGroup), [
    { minutes: 300, period: 'Five Hour Limit', remaining: 84, resetAt: 1795888166000 },
    { minutes: 10080, period: 'Weekly Limit', remaining: 70, resetAt: null }
  ]);
  assert.equal(formatStatusQuota(agyMultiGroup), '$(clock) 84% · $(calendar) 70%');
  assert.equal(formatAccessibleQuota(agyMultiGroup, 'Quota'), '5h 84%, 7d 70%');
  assert.deepEqual(
    orderTooltipWindows(agyMultiGroup).map(({ group, minutes }) => [group, minutes]),
    [
      ['Gemini Models', 300],
      ['Gemini Models', 10080],
      ['Claude and GPT models', 300],
      ['Claude and GPT models', 10080]
    ]
  );

  const agyWeeklyOnly = agyMultiGroup.filter(({ minutes }) => minutes === 10080);
  assert.equal(formatStatusQuota(agyWeeklyOnly), '$(calendar) 70%');

  const tiedRemaining = [
    { group: 'Claude', period: 'Five Hour Limit', minutes: 300, remaining: 0, resetAt: null },
    { group: 'Gemini', period: 'Five Hour Limit', minutes: 300, remaining: 0, resetAt: 1795888166000 },
    { group: 'Other', period: 'Five Hour Limit', minutes: 300, remaining: 0, resetAt: 1795889999000 }
  ];
  assert.equal(summarizeStatusWindows(tiedRemaining)[0].resetAt, 1795888166000);
});

test('optional status bar reset times support countdown, clock/date, weekday and low-only modes', () => {
  const now = new Date(2026, 10, 29, 2, 0, 0).getTime(); // Nov 29, 2026 02:00 local
  const in30s = now + 30_000;
  const in45m = now + 45 * 60_000;
  const in3h12m = now + (3 * 60 + 12) * 60_000; // 05:12 local
  const in3hExact = now + 3 * 60 * 60_000;
  const in4d5h = now + (4 * 24 + 5) * 60 * 60_000; // Dec 3, 2026 07:00 local (Thu)
  const in10d = now + 10 * 24 * 60 * 60_000; // Dec 9, 2026

  assert.equal(formatResetTime(null, 'countdownCompact', { now }), '');
  assert.equal(formatResetTime(now - 1000, 'countdownCompact', { now }), '0m');
  assert.equal(formatResetTime(in30s, 'countdownCompact', { now }), '<1m');
  assert.equal(formatResetTime(in45m, 'countdownCompact', { now }), '45m');
  assert.equal(formatResetTime(in3h12m, 'countdownCompact', { now }), '3h');
  assert.equal(formatResetTime(in4d5h, 'countdownCompact', { now }), '4d');

  assert.equal(formatResetTime(in45m, 'countdownDetailed', { now }), '45m');
  assert.equal(formatResetTime(in3h12m, 'countdownDetailed', { now }), '3h12m');
  assert.equal(formatResetTime(in3hExact, 'countdownDetailed', { now }), '3h');
  assert.equal(formatResetTime(in4d5h, 'countdownDetailed', { now }), '4d5h');

  assert.equal(formatResetTime(in3h12m, 'timeDate', { now }), '05:12');
  assert.equal(formatResetTime(in4d5h, 'timeDate', { now }), '12/03');

  assert.equal(formatResetTime(in3h12m, 'timeWeekday', { now, locale: 'en' }), '05:12');
  assert.equal(formatResetTime(in4d5h, 'timeWeekday', { now, locale: 'en' }), 'Thu');
  assert.equal(formatResetTime(in10d, 'timeWeekday', { now, locale: 'en' }), '12/09');

  const mixed = [
    { minutes: 300, remaining: 18, resetAt: in3h12m },
    { minutes: 10080, remaining: 75, resetAt: in4d5h }
  ];
  assert.equal(formatStatusQuota(mixed, { resetTimeMode: 'off', now }), '$(clock) 18% · $(calendar) 75%');
  assert.equal(
    formatStatusQuota(mixed, { resetTimeMode: 'whenLow', resetTimeFormat: 'countdownDetailed', now }),
    '$(clock) 18% (3h12m) · $(calendar) 75%'
  );
  assert.equal(
    formatStatusQuota(mixed, { resetTimeMode: 'always', resetTimeFormat: 'countdownCompact', now }),
    '$(clock) 18% (3h) · $(calendar) 75% (4d)'
  );
  assert.equal(
    formatStatusQuota(mixed, { resetTimeMode: 'always', resetTimeFormat: 'timeDate', now }),
    '$(clock) 18% (05:12) · $(calendar) 75% (12/03)'
  );
  assert.equal(
    formatAccessibleQuota(mixed, 'Quota', { resetTimeMode: 'always', resetTimeFormat: 'timeWeekday', now, locale: 'en' }),
    '5h 18% (05:12), 7d 75% (Thu)'
  );

  // Used percentage mode converts remaining -> used while keeping low-quota threshold aligned (>= 80% used).
  assert.equal(displayPercentage(84, 'remaining'), 84);
  assert.equal(displayPercentage(84, 'used'), 16);
  assert.equal(
    formatStatusQuota(mixed, { percentageMode: 'used', resetTimeMode: 'whenLow', resetTimeFormat: 'countdownDetailed', now }),
    '$(clock) 82% (3h12m) · $(calendar) 25%'
  );
  assert.equal(
    formatAccessibleQuota(mixed, 'Quota', { percentageMode: 'used', resetTimeMode: 'always', resetTimeFormat: 'countdownCompact', now }),
    '5h 82% (3h), 7d 25% (4d)'
  );
});

test('Unix epoch zero reset times are treated as unavailable', () => {
  const epochReport = JSON.stringify({
    status: 'SUCCESS',
    num_turns: 0,
    command: {
      name: 'usage',
      data: {
        groups: [{ name: 'Claude and GPT models', buckets: [
          { name: 'Weekly Limit', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }
        ] }]
      }
    }
  });
  assert.deepEqual(parseAntigravityUsage(epochReport), [
    { group: 'Claude and GPT models', period: 'Weekly Limit', minutes: 10080, remaining: 100, resetAt: null }
  ]);
  assert.deepEqual(quotaWindows({ primary: { ...LONG_WINDOW, resetsAt: 0 } }), [
    { minutes: 10080, remaining: 42, resetAt: null }
  ]);
});

test('Chinese translations cover the manifest and runtime messages with matching placeholders', () => {
  const readText = (file) => readFileSync(join(__dirname, '..', file), 'utf8');
  const defaultManifest = JSON.parse(readText('package.nls.json'));
  const manifestKeys = [...readText('package.json').matchAll(/"%([^%"]+)%"/g)].map((match) => match[1]);
  const messages = [...readText('src/extension.js').matchAll(/vscode\.l10n\.t\(\s*'([^']+)'/g)].map((match) => match[1]);
  const placeholders = (text) => (text.match(/\{\d+\}/g) ?? []).sort();

  assert.deepEqual(Object.keys(defaultManifest).sort(), [...new Set(manifestKeys)].sort());
  for (const locale of ['zh-cn', 'zh-tw']) {
    const manifest = JSON.parse(readText(`package.nls.${locale}.json`));
    const runtime = JSON.parse(readText(`l10n/bundle.l10n.${locale}.json`));
    assert.deepEqual(Object.keys(manifest).sort(), Object.keys(defaultManifest).sort(), locale);
    assert.deepEqual(Object.keys(runtime).sort(), [...new Set(messages)].sort(), locale);
    for (const [message, translation] of Object.entries(runtime)) {
      assert.deepEqual(placeholders(translation), placeholders(message), `${locale} ${message}`);
    }
  }
});

test('a weekly-only response retains zero remaining and an unknown reset time', () => {
  assert.deepEqual(quotaWindows({ primary: { ...LONG_WINDOW, usedPercent: 100, resetsAt: null } }), [
    { minutes: 10080, remaining: 0, resetAt: null }
  ]);
  assert.deepEqual(quotaWindows({ primary: null, secondary: { usedPercent: null } }), []);
});

function fakeServer(onNotification, read, readAccount = () => CHATGPT_ACCOUNT) {
  return {
    closed: false,
    async initialize() {},
    async request(method) {
      return method === 'account/read' ? readAccount() : read();
    },
    async close() {
      this.closed = true;
    },
    onNotification
  };
}

function mockRefreshClock(t) {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return (milliseconds) => {
    now += milliseconds;
    t.mock.timers.tick(milliseconds);
  };
}

test('each quota has its own enabled-by-default setting and refresh command', () => {
  const { configuration, commands } = require('../package.json').contributes;
  for (const [provider, command] of [['codex', 'codexQuota.refresh'], ['antigravity', 'codexQuota.refreshAntigravity']]) {
    const key = `codexQuota.${provider}.enabled`;
    const setting = configuration.properties[key];
    assert.equal(setting.type, 'boolean');
    assert.equal(setting.default, true);
    assert.equal(setting.scope, 'application');
    assert.equal(commands.find(entry => entry.command === command).enablement, `config.${key}`);
  }
  const manage = commands.find(entry => entry.command === MANAGE_PROVIDERS_COMMAND);
  assert.ok(manage);
  assert.equal(manage.enablement, undefined);
  assert.equal(configuration.properties[`codexQuota.${PERCENTAGE_MODE_SETTING}`].default, 'remaining');
  assert.deepEqual(configuration.properties[`codexQuota.${PERCENTAGE_MODE_SETTING}`].enum, ['remaining', 'used']);
  assert.equal(configuration.properties[`codexQuota.${RESET_TIME_MODE_SETTING}`].default, 'off');
  assert.deepEqual(configuration.properties[`codexQuota.${RESET_TIME_MODE_SETTING}`].enum, ['off', 'whenLow', 'always']);
  assert.deepEqual(configuration.properties[`codexQuota.${RESET_TIME_FORMAT_SETTING}`].enum, [
    'countdownCompact', 'countdownDetailed', 'timeDate', 'timeWeekday'
  ]);
});

test('unified Manage Services hub and submenus clearly mark active selections without duplication', () => {
  const hubItems = buildManageHubItems(
    {
      enabled: { codex: true, antigravity: false },
      percentageMode: 'used',
      resetTime: { mode: 'whenLow', format: 'timeWeekday' }
    },
    {
      sections: { services: 'Services', display: 'Display' },
      enabled: 'Enabled',
      disabled: 'Disabled',
      percentageMode: 'Percentage Mode',
      percentageModes: { remaining: 'Remaining', used: 'Used' },
      resetTime: 'Reset Time',
      modes: { always: 'Always Show', whenLow: 'Only When High (>= 80%)', off: 'Off' },
      formats: {
        countdownCompact: 'Compact',
        countdownDetailed: 'Detailed',
        timeDate: 'Date',
        timeWeekday: 'Time & Weekday'
      },
      current: 'Current'
    },
    -1
  );
  const selectableHub = hubItems.filter((entry) => entry.kind !== -1);
  assert.deepEqual(
    selectableHub.map((entry) => [entry.action, entry.label, entry.description]),
    [
      ['toggleProvider', `$(${ACTIVE_ICON}) Codex`, 'Enabled'],
      ['toggleProvider', `$(${INACTIVE_ICON}) Antigravity`, 'Disabled'],
      ['openPercentageMode', '$(pie-chart) Percentage Mode', 'Current: Used'],
      ['openResetTime', '$(clock) Reset Time', 'Current: Only When High (>= 80%) · Time & Weekday']
    ]
  );

  const pctItems = buildPercentageModeQuickPickItems('used', {
    modes: { remaining: 'Remaining', used: 'Used' },
    descriptions: { remaining: '84% left', used: '16% used' },
    current: 'Current'
  });
  assert.deepEqual(pctItems.map((entry) => [entry.value, entry.active, entry.label, entry.description]), [
    ['remaining', false, `$(${INACTIVE_ICON}) Remaining`, '84% left'],
    ['used', true, `$(${ACTIVE_ICON}) Used`, '[Current] · 16% used']
  ]);

  const resetItems = buildResetTimeQuickPickItems(
    { mode: 'whenLow', format: 'timeDate' },
    {
      sections: { when: 'When to Show', format: 'Format' },
      modes: { always: 'Always Show', whenLow: 'Only When Low', off: 'Off' },
      modeDescriptions: { always: 'Every window', whenLow: 'Low only', off: 'Percentages only' },
      formats: {
        countdownCompact: 'Compact',
        countdownDetailed: 'Detailed',
        timeDate: 'Date',
        timeWeekday: 'Weekday'
      },
      examples: {
        countdownCompact: '(3h) / (4d)',
        countdownDetailed: '(3h12m) / (4d5h)',
        timeDate: '(05:40) / (12/03)',
        timeWeekday: '(05:40) / (Thu)'
      },
      current: 'Current'
    },
    -1
  );
  const selectable = resetItems.filter((entry) => entry.kind !== -1);
  assert.equal(selectable.length, 7);
  assert.deepEqual(
    selectable.filter((entry) => entry.active).map((entry) => [entry.setting, entry.value, entry.label, entry.description]),
    [
      ['mode', 'whenLow', `$(${ACTIVE_ICON}) Only When Low`, '[Current] · Low only'],
      ['format', 'timeDate', `$(${ACTIVE_ICON}) Date`, '[Current] · (05:40) / (12/03)']
    ]
  );

  assert.deepEqual(diffResetTimeConfig({ mode: 'whenLow', format: 'timeDate' }, undefined), []);
  assert.deepEqual(diffResetTimeConfig({ mode: 'whenLow', format: 'timeDate' }, { setting: 'mode', value: 'whenLow' }), []);
  assert.deepEqual(diffResetTimeConfig({ mode: 'whenLow', format: 'timeDate' }, { setting: 'mode', value: 'off' }), [
    { settingKey: RESET_TIME_MODE_SETTING, value: 'off' }
  ]);
  assert.deepEqual(diffResetTimeConfig({ mode: 'off', format: 'countdownCompact' }, { setting: 'format', value: 'countdownDetailed' }), [
    { settingKey: RESET_TIME_MODE_SETTING, value: 'always' },
    { settingKey: RESET_TIME_FORMAT_SETTING, value: 'countdownDetailed' }
  ]);
  assert.deepEqual(diffResetTimeConfig({ mode: 'always', format: 'timeDate' }, { setting: 'format', value: 'timeWeekday' }), [
    { settingKey: RESET_TIME_FORMAT_SETTING, value: 'timeWeekday' }
  ]);
});

test('tooltip action bar keeps only Pause & Hide and Manage Services', () => {
  const codexActions = buildTooltipActions(PROVIDER_SPECS.codex, {
    pauseAndHide: 'Pause & Hide',
    manage: 'Manage Services'
  });
  assert.equal(
    codexActions.markdown,
    '[Pause & Hide](command:codexQuota.disableCodex) · [Manage Services](command:codexQuota.manageProviders)'
  );
  assert.deepEqual(codexActions.allowedCommands, [
    'codexQuota.disableCodex',
    'codexQuota.manageProviders'
  ]);

  const agyActions = buildTooltipActions(PROVIDER_SPECS.antigravity, {
    pauseAndHide: 'Pause [Hide]',
    manage: 'Manage Services'
  });
  assert.equal(
    agyActions.markdown,
    '[Pause \\[Hide\\]](command:codexQuota.disableAntigravity) · [Manage Services](command:codexQuota.manageProviders)'
  );
  assert.deepEqual(agyActions.allowedCommands, [
    'codexQuota.disableAntigravity',
    'codexQuota.manageProviders'
  ]);
});

test('extension commands update global settings via unified Manage panel, tooltip pause and Undo toast', async (t) => {
  const Module = require('node:module');
  const values = new Map([['codex.enabled', true], ['antigravity.enabled', true]]);
  const updates = [];
  const commands = new Map();
  const statusItems = [];
  const warnings = [];
  const executedCommands = [];
  const quickPicks = [];
  let toastChoice;
  let warningChoice;
  let updateError;
  const configListeners = [];
  const BACK_BUTTON = { iconPath: 'arrow-left' };

  class FakeMarkdownString {
    constructor() { this.value = ''; }
    appendText(text) { this.value += text; return this; }
    appendMarkdown(text) { this.value += text; return this; }
  }

  function createFakeQuickPick() {
    const emitter = new EventEmitter();
    const qp = {
      title: '',
      placeholder: '',
      value: '',
      items: [],
      buttons: [],
      activeItems: [],
      selectedItems: [],
      disposed: false,
      show() { this.shown = true; },
      hide() { emitter.emit('hide'); },
      dispose() { this.disposed = true; },
      onDidAccept: (fn) => { emitter.on('accept', fn); return { dispose() { emitter.off('accept', fn); } }; },
      onDidTriggerButton: (fn) => { emitter.on('button', fn); return { dispose() { emitter.off('button', fn); } }; },
      onDidHide: (fn) => { emitter.on('hide', fn); return { dispose() { emitter.off('hide', fn); } }; },
      acceptItem(predicate) {
        const match = this.items.find(predicate);
        assert.ok(match, 'expected QuickPick item to exist');
        this.selectedItems = [match];
        emitter.emit('accept');
      },
      clickBack() {
        emitter.emit('button', BACK_BUTTON);
      }
    };
    quickPicks.push(qp);
    return qp;
  }

  const fakeVscode = {
    env: { language: 'en' },
    l10n: { t: (msg, ...args) => msg.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)])) },
    MarkdownString: FakeMarkdownString,
    QuickPickItemKind: { Separator: -1 },
    QuickInputButtons: { Back: BACK_BUTTON },
    StatusBarAlignment: { Right: 2 },
    ConfigurationTarget: { Global: 1 },
    extensions: { getExtension: () => undefined },
    workspace: {
      getConfiguration: () => ({
        get: (key, fallback) => (values.has(key) ? values.get(key) : fallback),
        inspect: (key) => (key.endsWith('executablePath') ? { globalValue: 'disabled-in-test' } : {}),
        update: async (key, value, target) => {
          if (updateError) throw updateError;
          updates.push({ key, value, target });
          values.set(key, value);
          const event = { affectsConfiguration: (section) => section === 'codexQuota' || section === `codexQuota.${key}` };
          for (const listener of configListeners) listener(event);
        }
      }),
      onDidChangeConfiguration: (listener) => {
        configListeners.push(listener);
        return { dispose() {} };
      }
    },
    window: {
      createStatusBarItem: (id) => {
        const item = { id, visible: false, show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} };
        statusItems.push(item);
        return item;
      },
      createQuickPick: createFakeQuickPick,
      showInformationMessage: async () => toastChoice,
      showWarningMessage: async (message, ...actions) => {
        warnings.push({ message, actions });
        return warningChoice;
      },
      showErrorMessage: async () => undefined
    },
    commands: {
      registerCommand: (id, handler) => {
        commands.set(id, handler);
        return { dispose() {} };
      },
      executeCommand: (id, ...args) => {
        executedCommands.push(id);
        return commands.get(id)?.(...args);
      }
    }
  };

  const originalLoad = Module._load;
  const extensionPath = require.resolve('../src/extension');
  delete require.cache[extensionPath];
  Module._load = (request, parent, isMain) => (request === 'vscode' ? fakeVscode : originalLoad(request, parent, isMain));
  t.after(async () => {
    Module._load = originalLoad;
    const loaded = require.cache[extensionPath]?.exports;
    if (loaded?.deactivate) await loaded.deactivate();
    delete require.cache[extensionPath];
  });

  const extension = require('../src/extension');
  extension.activate({ subscriptions: [], extension: { packageJSON: { version: '0.3.2' } } });

  const codexItem = statusItems.find((entry) => entry.id === 'codexQuota');
  assert.equal(codexItem.visible, true);
  assert.deepEqual(codexItem.tooltip.isTrusted, {
    enabledCommands: ['codexQuota.disableCodex', 'codexQuota.manageProviders']
  });
  assert.match(codexItem.tooltip.value, /\[Pause & Hide\]\(command:codexQuota\.disableCodex\)/);
  assert.doesNotMatch(codexItem.tooltip.value, /Refresh Now/);
  assert.doesNotMatch(codexItem.tooltip.value, /configureResetTime/);

  // Tooltip pause hides Codex and Undo restores it.
  toastChoice = 'Undo';
  await commands.get('codexQuota.disableCodex')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(updates, [
    { key: 'codex.enabled', value: false, target: 1 },
    { key: 'codex.enabled', value: true, target: 1 }
  ]);
  assert.equal(codexItem.visible, true);

  // Unified Manage Services hub toggles services, switches percentage mode, and configures reset time with active focus.
  updates.length = 0;
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const panelPromise = commands.get(MANAGE_PROVIDERS_COMMAND)();
  const qp = quickPicks.at(-1);
  assert.equal(qp.shown, true);

  qp.acceptItem((entry) => entry.action === 'toggleProvider' && entry.id === 'codex');
  await flush();
  assert.equal(codexItem.visible, false);

  qp.acceptItem((entry) => entry.action === 'toggleProvider' && entry.id === 'codex');
  await flush();
  assert.equal(codexItem.visible, true);

  qp.acceptItem((entry) => entry.action === 'openPercentageMode');
  await flush();
  assert.equal(qp.activeItems[0]?.value, 'remaining');
  qp.acceptItem((entry) => entry.setting === 'percentageMode' && entry.value === 'used');
  await flush();
  assert.equal(qp.activeItems[0]?.value, 'used');

  qp.clickBack();
  qp.acceptItem((entry) => entry.action === 'openResetTime');
  await flush();
  assert.equal(qp.activeItems[0]?.setting, 'mode');
  assert.equal(qp.activeItems[0]?.value, 'off');
  qp.acceptItem((entry) => entry.setting === 'mode' && entry.value === 'whenLow');
  await flush();
  assert.equal(qp.activeItems[0]?.value, 'whenLow');
  assert.match(qp.activeItems[0]?.description, /^\[Current\]/);

  qp.clickBack();
  assert.match(qp.items.find((entry) => entry.action === 'openResetTime').description, /Only When High/);
  qp.hide();
  await panelPromise;
  assert.equal(qp.disposed, true);
  assert.deepEqual(updates, [
    { key: 'codex.enabled', value: false, target: 1 },
    { key: 'codex.enabled', value: true, target: 1 },
    { key: PERCENTAGE_MODE_SETTING, value: 'used', target: 1 },
    { key: RESET_TIME_MODE_SETTING, value: 'whenLow', target: 1 }
  ]);

  // Re-opening Reset Time focuses the active whenLow item directly.
  const reopenPromise = commands.get(MANAGE_PROVIDERS_COMMAND)();
  const qp2 = quickPicks.at(-1);
  qp2.acceptItem((entry) => entry.action === 'openResetTime');
  await flush();
  assert.equal(qp2.activeItems[0]?.setting, 'mode');
  assert.equal(qp2.activeItems[0]?.value, 'whenLow');
  qp2.hide();
  await reopenPromise;

  // If settings are not yet registered after an extension-host-only reload, Pause & Hide still takes effect immediately and offers Reload Window.
  updateError = new Error('Unable to write to User Settings because codexQuota.codex.enabled is not a registered configuration.');
  warningChoice = 'Reload Window';
  await commands.get('codexQuota.disableCodex')();
  await flush();
  assert.equal(codexItem.visible, false);
  assert.equal(warnings.length, 1);
  assert.deepEqual(warnings[0].actions, ['Reload Window']);
  assert.equal(executedCommands.includes('workbench.action.reloadWindow'), true);
});

test('disabling Codex closes its server and ignores timers, commands and late notifications', async (t) => {
  const advance = mockRefreshClock(t);
  const servers = [];
  const states = [];
  const provider = new QuotaProvider(interval => new QuotaMonitor(notify => {
    const server = fakeServer(notify, () => ({ rateLimits: SNAPSHOT }));
    servers.push(server);
    return server;
  }, status => states.push(status.state), interval), () => states.push('hidden'));
  t.after(() => provider.stop());
  const off = { enabled: false, intervalMs: 1000, executableChanged: true };
  const on = { enabled: true, intervalMs: 1000 };

  await provider.configure(off);
  await provider.refresh();
  assert.equal(servers.length, 0);
  await provider.configure(on);
  await provider.configure(off);
  assert.equal(servers[0].closed, true);
  await servers[0].onNotification('account/rateLimits/updated', { rateLimits: SNAPSHOT });
  await provider.configure(off);
  await provider.refresh();
  advance(5000);
  assert.equal(servers.length, 1);
  assert.deepEqual(states, ['ready', 'hidden']);

  await provider.configure(on);
  assert.equal(servers.length, 2);
  assert.deepEqual(states, ['ready', 'hidden', 'ready']);
});

test('switching Antigravity off and on during a query discards the old result', async (t) => {
  const advance = mockRefreshClock(t);
  const first = Promise.withResolvers();
  const signals = [];
  const states = [];
  const provider = new QuotaProvider(interval => new AntigravityMonitor(signal => {
    signals.push(signal);
    return signals.length === 1 ? first.promise : Promise.resolve(parseAntigravityUsage(AGY_REPORT));
  }, status => states.push(status.state), interval), () => states.push('hidden'));
  t.after(() => {
    first.resolve([]);
    return provider.stop();
  });
  const on = { enabled: true, intervalMs: 1000 };
  const off = { enabled: false, intervalMs: 1000 };

  const pending = provider.configure(on);
  const manual = provider.refresh();
  const stopping = provider.configure(off);
  assert.equal(signals[0].aborted, true);
  await provider.refresh();
  assert.equal(signals.length, 1);
  await provider.configure(on);
  first.resolve([]);
  await Promise.all([pending, stopping]);
  assert.equal(await manual, undefined);
  assert.deepEqual(states, ['hidden', 'ready']);

  advance(1000);
  assert.equal(signals.length, 3);
  await provider.configure(off);
  advance(5000);
  assert.equal(signals.length, 3);
});

test('changing the interval reschedules from the previous completion on the same connection', async (t) => {
  const advance = mockRefreshClock(t);
  let reads = 0;
  let connections = 0;
  const monitor = new QuotaMonitor((notify) => {
    connections++;
    return fakeServer(notify, () => {
      reads++;
      return { rateLimits: SNAPSHOT };
    });
  }, () => {});
  t.after(() => monitor.dispose());

  await monitor.refresh();
  advance(20_000);
  monitor.setRefreshInterval(30_000);
  advance(9_999);
  await Promise.resolve();
  assert.equal(reads, 1);

  advance(1);
  await Promise.resolve();
  assert.equal(reads, 2);
  assert.equal(connections, 1);
});

test('an interval change during an active query applies after that query finishes', async (t) => {
  const advance = mockRefreshClock(t);
  const firstRead = Promise.withResolvers();
  const started = Promise.withResolvers();
  let reads = 0;
  const monitor = new QuotaMonitor((notify) => fakeServer(notify, () => {
    if (++reads === 1) {
      started.resolve();
      return firstRead.promise;
    }
    return { rateLimits: SNAPSHOT };
  }), () => {});
  t.after(() => monitor.dispose());

  const refresh = monitor.refresh();
  await started.promise;
  monitor.setRefreshInterval(5_000);
  advance(6_000);
  assert.equal(reads, 1);
  firstRead.resolve({ rateLimits: SNAPSHOT });
  await refresh;

  advance(4_999);
  await Promise.resolve();
  assert.equal(reads, 1);
  advance(1);
  await Promise.resolve();
  assert.equal(reads, 2);
});

test('a newer notification updates immediately and a pending read cannot overwrite it', async (t) => {
  const statuses = [];
  const nextRead = Promise.withResolvers();
  const readStarted = Promise.withResolvers();
  let count = 0;
  let server;
  const monitor = new QuotaMonitor((onNotification) => {
    server = fakeServer(onNotification, () => {
      if (++count === 1) {
        return { rateLimits: { primary: LONG_WINDOW }, rateLimitsByLimitId: { codex: SNAPSHOT } };
      }
      readStarted.resolve();
      return nextRead.promise;
    });
    return server;
  }, (status) => statuses.push(status));
  t.after(() => monitor.dispose());

  await monitor.refresh();
  assert.deepEqual(statuses.at(-1).reading.windows.map((window) => window.remaining), [78, 42]);
  const refresh = monitor.refresh();
  assert.equal(monitor.refresh(), refresh);
  await readStarted.promise;
  server.onNotification('account/rateLimits/updated', {
    rateLimits: { limitId: 'other', primary: { ...SHORT_WINDOW, usedPercent: 99 } }
  });
  assert.equal(statuses.length, 1);
  server.onNotification('account/rateLimits/updated', {
    rateLimits: { limitId: 'codex', primary: { ...SHORT_WINDOW, usedPercent: 30 } }
  });
  assert.deepEqual(statuses.at(-1).reading.windows.map((window) => window.remaining), [70, 42]);
  nextRead.resolve({ rateLimits: SNAPSHOT });
  await refresh;
  assert.equal(statuses.length, 2);
});

test('an initial full read fills in windows omitted by rolling updates', async (t) => {
  const started = Promise.withResolvers();
  const full = Promise.withResolvers();
  const statuses = [];
  let server;
  const monitor = new QuotaMonitor((notify) => {
    server = fakeServer(notify, () => {
      started.resolve();
      return full.promise;
    });
    return server;
  }, (status) => statuses.push(status));
  t.after(() => monitor.dispose());

  const refresh = monitor.refresh();
  await started.promise;
  for (const usedPercent of [30, 34]) {
    server.onNotification('account/rateLimits/updated', {
      rateLimits: { primary: { ...SHORT_WINDOW, usedPercent }, secondary: null }
    });
  }
  assert.deepEqual(statuses.at(-1).reading.windows.map(w => w.remaining), [66]);
  full.resolve({ rateLimits: SNAPSHOT });
  await refresh;
  assert.deepEqual(statuses.at(-1).reading.windows.map(w => w.remaining), [66, 42]);
});

test('a different backend account cannot inherit a concurrent quota update', async (t) => {
  const started = Promise.withResolvers();
  const full = Promise.withResolvers();
  const statuses = [];
  let server;
  let reads = 0;
  const monitor = new QuotaMonitor((notify) => {
    server = fakeServer(notify, () => {
      if (++reads === 1) return { accountId: 'workspace-a', rateLimits: SNAPSHOT };
      started.resolve();
      return full.promise;
    });
    return server;
  }, (status) => statuses.push(status));
  t.after(() => monitor.dispose());

  await monitor.refresh();
  const refresh = monitor.refresh();
  await started.promise;
  const previousServer = server;
  server.onNotification('account/rateLimits/updated', { rateLimits: { primary: SHORT_WINDOW } });
  full.resolve({ accountId: 'workspace-b', rateLimits: { primary: null, secondary: LONG_WINDOW } });
  await refresh;
  previousServer.onNotification('account/rateLimits/updated', { rateLimits: SNAPSHOT });
  assert.deepEqual(statuses.at(-1).reading.windows, quotaWindows({ secondary: LONG_WINDOW }));
});

test('a failed refresh retains the last successful reading and the timer reconnects', async (t) => {
  const statuses = [];
  const recovered = Promise.withResolvers();
  const servers = [];
  let polls = 0;
  const monitor = new QuotaMonitor((onNotification) => {
    const server = fakeServer(onNotification, () => {
      if (++polls === 2) throw new CodexError('timeout');
      return { rateLimits: SNAPSHOT };
    });
    servers.push(server);
    return server;
  }, (status) => {
    statuses.push(status);
    if (statuses.length === 3) recovered.resolve();
  }, 10);
  t.after(() => monitor.dispose());

  await monitor.refresh();
  await monitor.refresh();
  assert.equal(statuses.at(-1).state, 'timeout');
  assert.equal(statuses.at(-1).reading, statuses[0].reading);
  assert.equal(servers[0].closed, true);

  await recovered.promise;
  assert.equal(statuses.at(-1).state, 'ready');
  assert.equal(servers.length, 2);
});

test('a signed-out account is detected before requesting quota', async (t) => {
  const statuses = [];
  const server = fakeServer(undefined, () => assert.fail('Quota requires sign-in'), () => ({ account: null }));
  const monitor = new QuotaMonitor(() => server, (status) => statuses.push(status));
  t.after(() => monitor.dispose());

  await monitor.refresh();
  assert.deepEqual(statuses, [{ state: 'signed-out' }]);
  assert.equal(server.closed, true);
});

test('failed reads cannot show a previous account or workspace quota', async (t) => {
  const secondEmail = { ...CHATGPT_ACCOUNT.account, email: 'second@example.test' };
  const cases = [
    ['legacy email', CHATGPT_ACCOUNT, { account: secondEmail }],
    ['user ID', { ...CHATGPT_ACCOUNT, userId: 'a' }, { ...CHATGPT_ACCOUNT, userId: 'b' }],
    ['workspace', CHATGPT_ACCOUNT, { account: { ...CHATGPT_ACCOUNT.account, workspaceName: 'Other' } }],
    ['unavailable identity', CHATGPT_ACCOUNT, { account: { type: 'chatgpt', email: null } }]
  ];
  for (const [name, previous, next] of cases) {
    await t.test(name, async (t) => {
      const statuses = [];
      let identity = previous;
      const monitor = new QuotaMonitor(notify => fakeServer(notify, () => {
        if (identity === next) throw new CodexError('timeout');
        return { rateLimits: SNAPSHOT };
      }, () => identity), status => statuses.push(status));
      t.after(() => monitor.dispose());
      await monitor.refresh();
      identity = next;
      await monitor.refresh();
      assert.deepEqual(statuses.map(s => s.state), ['ready', 'loading', 'timeout']);
      assert.ok(statuses.slice(1).every(s => !s.reading));
    });
  }
});

test('sign-out discards an outstanding quota response and late notifications from its connection', async (t) => {
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const statuses = [];
  let server;
  let reads = 0;
  const monitor = new QuotaMonitor((notify) => {
    server = fakeServer(notify, () => {
      if (++reads === 1) return { rateLimits: SNAPSHOT };
      started.resolve();
      return delayed.promise;
    });
    return server;
  }, status => statuses.push(status));
  t.after(() => monitor.dispose());
  await monitor.refresh();
  const refresh = monitor.refresh();
  await started.promise;
  server.onNotification('account/updated', { authMode: null });
  assert.deepEqual(statuses.at(-1), { state: 'signed-out' });
  server.onNotification('account/rateLimits/updated', { rateLimits: SNAPSHOT });
  delayed.resolve({ rateLimits: SNAPSHOT });
  await refresh;
  assert.deepEqual(statuses.map(s => s.state), ['ready', 'signed-out']);
  const old = server;
  await monitor.refresh();
  assert.notEqual(server, old);
  old.onNotification('account/rateLimits/updated', { rateLimits: { primary: SHORT_WINDOW } });
  assert.deepEqual(statuses.at(-1).reading.windows, quotaWindows(SNAPSHOT));
  server.onNotification('account/updated', { authMode: 'apikey' });
  assert.deepEqual(statuses.at(-1), { state: 'chatgpt-required' });
});

test('an unidentified account can read quota without reusing it after account verification fails', async (t) => {
  const statuses = [];
  let accounts = 0;
  let server;
  const monitor = new QuotaMonitor(notify => {
    server = fakeServer(notify, () => ({ rateLimits: SNAPSHOT }), () => {
      if (++accounts === 1) return { account: { type: 'chatgpt', email: null } };
      throw new CodexError('timeout');
    });
    return server;
  }, status => statuses.push(status));
  t.after(() => monitor.dispose());
  await monitor.refresh();
  assert.deepEqual(statuses.at(-1).reading.windows, quotaWindows(SNAPSHOT));
  server.onNotification('account/rateLimits/updated', { rateLimits: { primary: { ...SHORT_WINDOW, usedPercent: 100 } } });
  assert.equal(statuses.at(-1).reading.windows[0].remaining, 0);
  await monitor.refresh();
  assert.deepEqual(statuses.at(-1), { state: 'timeout', reading: undefined });
});

test('a ChatGPT sign-in during account/read verifies the new account before showing quota', async (t) => {
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const statuses = [];
  let server;
  let accounts = 0;
  let reads = 0;
  const monitor = new QuotaMonitor((notify) => {
    server = fakeServer(notify, () => {
      reads++;
      return { rateLimits: SNAPSHOT };
    }, () => {
      if (++accounts > 1) return CHATGPT_ACCOUNT;
      started.resolve();
      return delayed.promise;
    });
    return server;
  }, status => statuses.push(status));
  t.after(() => monitor.dispose());

  const refresh = monitor.refresh();
  await started.promise;
  const recheck = server.onNotification('account/updated', { authMode: 'chatgptAuthTokens' });
  server.onNotification('account/rateLimits/updated', { rateLimits: SNAPSHOT });
  delayed.resolve({ account: null });
  await Promise.all([refresh, recheck]);
  assert.deepEqual(statuses.map(s => s.state), ['loading', 'ready']);
  assert.equal(accounts, 2);
  assert.equal(reads, 1);
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => {
    child.signalCode = 'SIGTERM';
    child.stdout.end();
    child.stderr.end();
    queueMicrotask(() => child.emit('close', null, child.signalCode));
  };
  return child;
}

test('stdio handshake, fragmented replies and unsolicited quota notifications', async (t) => {
  const child = fakeChild();
  const messages = [];
  child.stdin.on('data', (chunk) => {
    const message = JSON.parse(chunk.toString());
    messages.push(message.method);
    if (message.method === 'initialize') {
      child.stdout.write(`{"id":${message.id},`);
      child.stdout.write('"result":{}}\r\n');
    } else if (message.method === 'account/rateLimits/read') {
      child.stdout.write(`${JSON.stringify({ method: 'account/rateLimits/updated', params: { rateLimits: SNAPSHOT } })}\n`);
      child.stdout.write(`${JSON.stringify({ id: message.id, result: { rateLimits: SNAPSHOT } })}\n`);
    }
  });

  const notices = [];
  let spawnArgs;
  const server = new AppServer('codex', '0.1.0', (...args) => notices.push(args), {
    spawnProcess: (_executable, args) => {
      spawnArgs = args;
      return child;
    }
  });
  t.after(() => server.close());
  assert.deepEqual(spawnArgs, ['app-server']);
  await server.initialize();
  assert.deepEqual(await server.request('account/rateLimits/read'), { rateLimits: SNAPSHOT });
  assert.deepEqual(messages, ['initialize', 'initialized', 'account/rateLimits/read']);
  assert.deepEqual(notices, [['account/rateLimits/updated', { rateLimits: SNAPSHOT }]]);
});

test('a timed-out protocol request stops its child process', async (t) => {
  const child = fakeChild();
  const server = new AppServer('codex', '0.1.0', () => {}, { spawnProcess: () => child, timeoutMs: 5 });
  t.after(() => server.close());
  await assert.rejects(server.initialize(), { code: 'timeout' });
  await server.close();
  assert.equal(child.signalCode, 'SIGTERM');
});

test('a child that never closes cannot block the next automatic refresh', async (t) => {
  const advance = mockRefreshClock(t);
  const child = fakeChild();
  const signals = [];
  let unreferenced = false;
  child.kill = (signal = 'SIGTERM') => {
    signals.push(signal);
    return true;
  };
  child.unref = () => { unreferenced = true; };
  const timedOut = Promise.withResolvers();
  const recovered = Promise.withResolvers();
  let launches = 0;
  const monitor = new QuotaMonitor((notify) => {
    if (++launches > 1) return fakeServer(notify, () => ({ rateLimits: SNAPSHOT }));
    return new AppServer('codex', '0.2.3', notify, {
      spawnProcess: () => child, timeoutMs: 5, shutdownTimeoutMs: 10
    });
  }, ({ state }) => {
    if (state === 'timeout') timedOut.resolve();
    if (state === 'ready') recovered.resolve();
  }, 100);
  t.after(() => monitor.dispose());

  const first = monitor.refresh();
  advance(5);
  await timedOut.promise;
  assert.deepEqual(signals, ['SIGTERM']);
  advance(10);
  await first;
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.ok(unreferenced && child.stdout.destroyed && child.stderr.destroyed);
  advance(100);
  await recovered.promise;
  await monitor.refresh();
  assert.equal(launches, 2);
});

test('Windows npm discovery supports both native package layouts in priority order', {
  skip: process.platform !== 'win32' || !['x64', 'arm64'].includes(process.arch)
}, (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'quota-dial-npm-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'codex.cmd'), '');
  const triple = process.arch === 'x64' ? 'x86_64-pc-windows-msvc' : 'aarch64-pc-windows-msvc';
  const main = join(directory, 'node_modules', '@openai', 'codex');
  const native = join(main, 'node_modules', '@openai', `codex-win32-${process.arch}`);
  for (const root of [main, native]) {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'package.json'), '{}');
    for (const subdirectory of ['codex', 'bin']) {
      const executable = join(root, 'vendor', triple, subdirectory, 'codex.exe');
      mkdirSync(dirname(executable), { recursive: true });
      writeFileSync(executable, '');
      assert.equal(findCodexExecutable({ searchPath: directory }), executable);
    }
  }
});
