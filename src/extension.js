const vscode = require('vscode');
const { AppServer, CodexError } = require('./app-server');
const {
  AntigravityError, AntigravityMonitor, MINIMUM_CLI_VERSION, findAntigravityExecutable, readAntigravityQuota
} = require('./antigravity');
const { findCodexExecutable } = require('./codex-path');
const {
  QuotaMonitor,
  displayPercentage,
  formatAccessibleQuota,
  formatStatusQuota,
  normalizePercentageMode,
  normalizeResetTimeFormat,
  normalizeResetTimeMode,
  orderTooltipWindows,
  refreshIntervalMs,
  windowLabel
} = require('./quota');
const { QuotaProvider } = require('./quota-provider');
const {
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
} = require('./provider-controls');

const REFRESH_COMMAND = PROVIDER_SPECS.codex.refreshCommand;
const REFRESH_ANTIGRAVITY_COMMAND = PROVIDER_SPECS.antigravity.refreshCommand;
const ANTIGRAVITY_EXECUTABLE_SETTING = 'antigravity.executablePath';
const timeFormat = new Intl.DateTimeFormat(vscode.env.language, { dateStyle: 'medium', timeStyle: 'medium' });
const unknownDuration = vscode.l10n.t('Quota');
function commonMessages(provider) {
  return {
    loading: [vscode.l10n.t('loading…'), vscode.l10n.t('Reading the remaining {0} quota.', provider)],
    empty: [vscode.l10n.t('no quota data'), vscode.l10n.t('{0} returned no quota periods to display.', provider)],
    startup: [
      vscode.l10n.t('failed to start'),
      vscode.l10n.t('Could not start the local {0} executable. Check the installation path and refresh.', provider)
    ],
    timeout: [
      vscode.l10n.t('request timed out'),
      vscode.l10n.t('The {0} quota request timed out. Retrying automatically.', provider)
    ],
    connection: [
      vscode.l10n.t('quota unavailable'),
      vscode.l10n.t('Could not read the {0} quota. Retrying automatically.', provider)
    ]
  };
}

const codexMessages = {
  ...commonMessages('Codex'),
  'not-installed': [
    vscode.l10n.t('not found'),
    vscode.l10n.t('Install the official Codex extension or Codex CLI, or set codexQuota.executablePath in User settings.')
  ],
  'invalid-path': [
    vscode.l10n.t('invalid path'),
    vscode.l10n.t('Set an absolute Codex executable path in User settings. Use codex.exe on Windows.')
  ],
  'signed-out': [
    vscode.l10n.t('sign-in required'),
    vscode.l10n.t('Sign in with ChatGPT in the official Codex extension or run codex login.')
  ],
  'chatgpt-required': [
    vscode.l10n.t('requires ChatGPT sign-in'),
    vscode.l10n.t('Sign in with ChatGPT in the official Codex extension or CLI to see your subscription quota.')
  ],
  unsupported: [
    vscode.l10n.t('update required'),
    vscode.l10n.t('Update the official Codex extension or CLI, then refresh.')
  ]
};

const antigravityMessages = {
  ...commonMessages('Antigravity'),
  'not-installed': [
    codexMessages['not-installed'][0],
    vscode.l10n.t('Install the Google Antigravity CLI, then run agy to sign in.')
  ],
  'invalid-path': [
    codexMessages['invalid-path'][0],
    vscode.l10n.t('Set an absolute path to the agy executable in User settings. Use agy.exe on Windows.')
  ],
  'signed-out': [
    codexMessages['signed-out'][0],
    vscode.l10n.t('Run agy in a terminal and sign in to Google Antigravity, then refresh.')
  ],
  unsupported: [
    codexMessages.unsupported[0],
    vscode.l10n.t('Use Google Antigravity CLI {0} or later for quota queries.', MINIMUM_CLI_VERSION)
  ]
};

let codex;
let antigravity;
let stopDisplayTimer;

function configuredExecutablePath(key) {
  const value = vscode.workspace.getConfiguration('codexQuota').inspect(key)?.globalValue;
  return typeof value === 'string' ? value.trim() : '';
}

function updateStatus(item, spec, messages, { state, reading }, displayOptions) {
  let label;
  let accessibleLabel;
  let details;
  const stale = Boolean(reading && state !== 'ready');
  const [summary, description] = messages[state] ?? messages.connection;
  const percentageMode = normalizePercentageMode(displayOptions?.percentageMode);
  const showUsed = percentageMode === 'used';

  if (reading) {
    const orderedWindows = orderTooltipWindows(reading.windows);
    const formatOptions = { ...displayOptions, percentageMode, now: Date.now() };
    label = `${spec.name} ${formatStatusQuota(orderedWindows, formatOptions)}`;
    accessibleLabel = `${spec.name} ${formatAccessibleQuota(orderedWindows, unknownDuration, formatOptions)}`;
    details = orderedWindows.map(({ group, period, minutes, remaining, resetAt }) => {
      const window = windowLabel(minutes) ?? (period || unknownDuration);
      const name = group ? `${group} · ${window}` : window;
      const value = displayPercentage(remaining, percentageMode);
      if (showUsed) {
        return resetAt === null
          ? vscode.l10n.t('{0} has {1}% used. Reset time unavailable.', name, value)
          : vscode.l10n.t('{0} has {1}% used. Resets on {2}.', name, value, timeFormat.format(resetAt));
      }
      return resetAt === null
        ? vscode.l10n.t('{0} has {1}% remaining. Reset time unavailable.', name, value)
        : vscode.l10n.t('{0} has {1}% remaining. Resets on {2}.', name, value, timeFormat.format(resetAt));
    });
    const distinctGroups = new Set(orderedWindows.map(({ group }) => group).filter(Boolean));
    if (distinctGroups.size > 1) {
      details.unshift(showUsed
        ? vscode.l10n.t('Status bar shows the highest used percentage per period across model groups.')
        : vscode.l10n.t('Status bar shows the lowest remaining percentage per period across model groups.'));
    }
    if (reading.planType) {
      details.unshift(vscode.l10n.t('Plan: {0}', reading.planType));
    }
    details.push(vscode.l10n.t('Last updated {0}', timeFormat.format(reading.updatedAt)));
    if (stale) details.unshift(vscode.l10n.t('Showing the last successful reading. {0}', description));
  } else {
    label = `${spec.name} ${summary}`;
    accessibleLabel = label;
    details = [description];
  }

  const actions = buildTooltipActions(spec, {
    pauseAndHide: vscode.l10n.t('Pause & Hide'),
    manage: vscode.l10n.t('Manage Services')
  });
  const tooltip = new vscode.MarkdownString();
  tooltip.isTrusted = { enabledCommands: actions.allowedCommands };
  for (const detail of details) {
    tooltip.appendText(detail).appendMarkdown('\n\n');
  }
  tooltip.appendMarkdown('---\n\n').appendMarkdown(actions.markdown);
  item.text = `$(${spec.icon}) ${label}${stale ? ' $(warning)' : ''}`;
  item.accessibilityInformation = { label: stale ? vscode.l10n.t('{0}, stale data', accessibleLabel) : accessibleLabel };
  item.tooltip = tooltip;
}

async function notifyReloadRequired() {
  try {
    const reload = vscode.l10n.t('Reload Window');
    const choice = await vscode.window.showWarningMessage(
      vscode.l10n.t('Applied for this window, but VS Code needs a window reload before new Quota Dial settings can be saved.'),
      reload
    );
    if (choice === reload) {
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
    }
  } catch {
    // Ignore errors from optional follow-up actions on a dismissed notification.
  }
}

function activate(context) {
  const item = vscode.window.createStatusBarItem('codexQuota', vscode.StatusBarAlignment.Right, 0);
  item.name = vscode.l10n.t('Quota Dial');
  item.command = REFRESH_COMMAND;
  const agyItem = vscode.window.createStatusBarItem('antigravityQuota', vscode.StatusBarAlignment.Right, -1);
  agyItem.name = vscode.l10n.t('Antigravity Quota');
  agyItem.command = REFRESH_ANTIGRAVITY_COMMAND;
  const sessionOverrides = {};
  let lastCodexStatus;
  let lastAntigravityStatus;
  let displayTimer;

  stopDisplayTimer = () => {
    clearInterval(displayTimer);
    displayTimer = undefined;
  };

  const readEnabled = (settings, id) => (
    sessionOverrides[id] ?? settings.get(PROVIDER_SPECS[id].settingKey, true)
  );

  const readPercentageMode = (settings) => (
    normalizePercentageMode(sessionOverrides.percentageMode ?? settings.get(PERCENTAGE_MODE_SETTING, 'remaining'))
  );

  const readResetTimeConfig = (settings) => ({
    mode: normalizeResetTimeMode(sessionOverrides.resetTimeMode ?? settings.get(RESET_TIME_MODE_SETTING, 'off')),
    format: normalizeResetTimeFormat(sessionOverrides.resetTimeFormat ?? settings.get(RESET_TIME_FORMAT_SETTING, 'countdownCompact'))
  });

  const currentDisplayOptions = () => {
    const settings = vscode.workspace.getConfiguration('codexQuota');
    const { mode, format } = readResetTimeConfig(settings);
    return {
      percentageMode: readPercentageMode(settings),
      resetTimeMode: mode,
      resetTimeFormat: format,
      locale: vscode.env.language
    };
  };

  const rerenderVisible = () => {
    const settings = vscode.workspace.getConfiguration('codexQuota');
    const options = currentDisplayOptions();
    if (lastCodexStatus && readEnabled(settings, 'codex')) {
      updateStatus(item, PROVIDER_SPECS.codex, codexMessages, lastCodexStatus, options);
    }
    if (lastAntigravityStatus?.reading && readEnabled(settings, 'antigravity')) {
      updateStatus(agyItem, PROVIDER_SPECS.antigravity, antigravityMessages, lastAntigravityStatus, options);
    }
  };

  const syncDisplayTimer = (mode) => {
    stopDisplayTimer();
    if (mode !== 'off') {
      displayTimer = setInterval(rerenderVisible, 30_000);
      displayTimer.unref?.();
    }
  };

  const publish = (status) => {
    lastCodexStatus = status;
    updateStatus(item, PROVIDER_SPECS.codex, codexMessages, status, currentDisplayOptions());
  };
  const createServer = (onNotification) => {
    const configuredPath = configuredExecutablePath('executablePath');
    const extensionPath = vscode.extensions.getExtension('openai.chatgpt')?.extensionPath;
    const executable = findCodexExecutable({ configuredPath, extensionPath });
    if (!executable) throw new CodexError(configuredPath ? 'invalid-path' : 'not-installed');
    return new AppServer(executable, context.extension.packageJSON.version, onNotification);
  };
  codex = new QuotaProvider((interval) => {
    publish({ state: 'loading' });
    item.show();
    return new QuotaMonitor(createServer, publish, interval);
  }, () => {
    lastCodexStatus = undefined;
    item.hide();
  });

  const publishAntigravity = (status) => {
    lastAntigravityStatus = status;
    if (!status.reading) {
      agyItem.hide();
      return;
    }
    updateStatus(agyItem, PROVIDER_SPECS.antigravity, antigravityMessages, status, currentDisplayOptions());
    agyItem.show();
  };
  const queryAntigravity = (signal) => {
    const configuredPath = configuredExecutablePath(ANTIGRAVITY_EXECUTABLE_SETTING);
    const executable = findAntigravityExecutable({ configuredPath });
    if (!executable) throw new AntigravityError(configuredPath ? 'invalid-path' : 'not-installed');
    return readAntigravityQuota(executable, signal, undefined, vscode.workspace.getConfiguration('http'));
  };
  antigravity = new QuotaProvider(
    (interval) => new AntigravityMonitor(queryAntigravity, publishAntigravity, interval),
    () => {
      lastAntigravityStatus = undefined;
      agyItem.hide();
    }
  );

  function applySettings(event) {
    if (event && !event.affectsConfiguration('codexQuota')) return;
    if (event?.affectsConfiguration('codexQuota.codex.enabled')) sessionOverrides.codex = undefined;
    if (event?.affectsConfiguration('codexQuota.antigravity.enabled')) sessionOverrides.antigravity = undefined;
    if (event?.affectsConfiguration(`codexQuota.${PERCENTAGE_MODE_SETTING}`)) sessionOverrides.percentageMode = undefined;
    if (event?.affectsConfiguration(`codexQuota.${RESET_TIME_MODE_SETTING}`)) sessionOverrides.resetTimeMode = undefined;
    if (event?.affectsConfiguration(`codexQuota.${RESET_TIME_FORMAT_SETTING}`)) sessionOverrides.resetTimeFormat = undefined;
    const settings = vscode.workspace.getConfiguration('codexQuota');
    const intervalMs = refreshIntervalMs(settings.get('refreshIntervalSeconds'));
    const resetTime = readResetTimeConfig(settings);
    syncDisplayTimer(resetTime.mode);
    void codex.configure({
      enabled: readEnabled(settings, 'codex'),
      intervalMs,
      executableChanged: event?.affectsConfiguration('codexQuota.executablePath')
    });
    void antigravity.configure({
      enabled: readEnabled(settings, 'antigravity'),
      intervalMs,
      executableChanged: event?.affectsConfiguration(`codexQuota.${ANTIGRAVITY_EXECUTABLE_SETTING}`)
    });
    rerenderVisible();
  }

  async function writeSetting(settings, settingKey, overrideKey, value) {
    try {
      await settings.update(settingKey, value, vscode.ConfigurationTarget.Global);
      sessionOverrides[overrideKey] = undefined;
      return { persisted: true };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (/not a registered configuration/i.test(detail)) {
        sessionOverrides[overrideKey] = value;
        applySettings();
        return { persisted: false, needsReload: true };
      }
      return { persisted: false, error: detail };
    }
  }

  async function notifyProviderPaused(spec) {
    try {
      const undo = vscode.l10n.t('Undo');
      const manage = vscode.l10n.t('Manage Services');
      const choice = await vscode.window.showInformationMessage(
        vscode.l10n.t('{0} quota monitoring paused. Re-enable it anytime from Quota Dial: Manage Quota Services.', spec.name),
        undo,
        manage
      );
      if (choice === undo) {
        const result = await writeSetting(vscode.workspace.getConfiguration('codexQuota'), spec.settingKey, spec.id, true);
        if (result.needsReload) void notifyReloadRequired();
        else if (result.error) void vscode.window.showErrorMessage(vscode.l10n.t('Could not update Quota Dial settings: {0}', result.error));
      } else if (choice === manage) {
        await vscode.commands.executeCommand(MANAGE_PROVIDERS_COMMAND);
      }
    } catch {
      // Ignore errors from optional follow-up actions on a dismissed notification.
    }
  }

  function buildResetTimeLabels(percentageMode) {
    const showUsed = percentageMode === 'used';
    return {
      sections: {
        when: vscode.l10n.t('When to Show'),
        format: vscode.l10n.t('Format')
      },
      modes: {
        always: vscode.l10n.t('Always Show'),
        whenLow: showUsed ? vscode.l10n.t('Only When High (>= 80%)') : vscode.l10n.t('Only When Low (<= 20%)'),
        off: vscode.l10n.t('Off')
      },
      modeDescriptions: {
        always: vscode.l10n.t('Show beside every quota window'),
        whenLow: showUsed
          ? vscode.l10n.t('Show only when used quota >= 80%')
          : vscode.l10n.t('Show only when remaining quota <= 20%'),
        off: vscode.l10n.t('Show percentages only in the status bar')
      },
      formats: {
        countdownCompact: vscode.l10n.t('Countdown — Compact'),
        countdownDetailed: vscode.l10n.t('Countdown — Detailed'),
        timeDate: vscode.l10n.t('Time & Date'),
        timeWeekday: vscode.l10n.t('Time & Weekday')
      },
      examples: {
        countdownCompact: '(3h) / (4d)',
        countdownDetailed: '(3h12m) / (4d5h)',
        timeDate: '(05:40) / (12/03)',
        timeWeekday: vscode.l10n.t('(05:40) / (Thu)')
      },
      current: vscode.l10n.t('Current')
    };
  }

  function manageProviders() {
    const qp = vscode.window.createQuickPick();
    const separatorKind = vscode.QuickPickItemKind?.Separator ?? -1;
    const backButton = vscode.QuickInputButtons?.Back;
    let view = 'hub';
    let disposed = false;
    let queue = Promise.resolve();

    const renderView = (focusMatch) => {
      if (disposed) return;
      const settings = vscode.workspace.getConfiguration('codexQuota');
      const percentageMode = readPercentageMode(settings);
      const resetTime = readResetTimeConfig(settings);
      const resetLabels = buildResetTimeLabels(percentageMode);
      const percentageModes = {
        remaining: vscode.l10n.t('Remaining'),
        used: vscode.l10n.t('Used')
      };

      let items;
      if (view === 'percentage') {
        qp.title = vscode.l10n.t('Percentage Mode');
        qp.placeholder = vscode.l10n.t('Choose whether to show remaining or used quota percentage');
        qp.buttons = backButton ? [backButton] : [];
        items = buildPercentageModeQuickPickItems(percentageMode, {
          modes: percentageModes,
          descriptions: {
            remaining: vscode.l10n.t('Show remaining quota (e.g. 84% left)'),
            used: vscode.l10n.t('Show used quota (e.g. 16% used)')
          },
          current: vscode.l10n.t('Current')
        });
      } else if (view === 'resetTime') {
        qp.title = vscode.l10n.t('Status Bar Reset Time');
        qp.placeholder = vscode.l10n.t('Choose whether and how to show next reset time in the status bar');
        qp.buttons = backButton ? [backButton] : [];
        items = buildResetTimeQuickPickItems(resetTime, resetLabels, separatorKind);
      } else {
        qp.title = vscode.l10n.t('Manage Quota Services');
        qp.placeholder = vscode.l10n.t('Toggle services or customize status bar display');
        qp.buttons = [];
        items = buildManageHubItems({
          enabled: {
            codex: readEnabled(settings, 'codex'),
            antigravity: readEnabled(settings, 'antigravity')
          },
          percentageMode,
          resetTime
        }, {
          sections: {
            services: vscode.l10n.t('Services'),
            display: vscode.l10n.t('Display')
          },
          enabled: vscode.l10n.t('Enabled'),
          disabled: vscode.l10n.t('Disabled'),
          percentageMode: vscode.l10n.t('Percentage Mode'),
          percentageModes,
          resetTime: vscode.l10n.t('Reset Time'),
          modes: resetLabels.modes,
          formats: resetLabels.formats,
          current: vscode.l10n.t('Current')
        }, separatorKind);
      }

      qp.items = items;
      const focusItem = focusMatch
        ? items.find(focusMatch)
        : (view === 'resetTime'
          ? items.find((entry) => entry.setting === 'mode' && entry.active)
          : items.find((entry) => entry.active));
      if (focusItem) qp.activeItems = [focusItem];
    };

    const reportWriteResults = (results) => {
      if (results.some((r) => r.needsReload)) {
        void notifyReloadRequired();
      } else {
        const error = results.find((r) => r.error)?.error;
        if (error) void vscode.window.showErrorMessage(vscode.l10n.t('Could not update Quota Dial settings: {0}', error));
      }
    };

    return new Promise((resolve) => {
      const disposables = [
        qp.onDidTriggerButton((button) => {
          if (backButton && button === backButton && view !== 'hub') {
            const previous = view;
            view = 'hub';
            qp.value = '';
            renderView((entry) => (
              previous === 'percentage' ? entry.action === 'openPercentageMode' : entry.action === 'openResetTime'
            ));
          }
        }),
        qp.onDidAccept(() => {
          const selected = qp.selectedItems[0];
          if (!selected) return;
          queue = queue.then(async () => {
            if (disposed) return;
            const settings = vscode.workspace.getConfiguration('codexQuota');
            if (view === 'hub') {
              if (selected.action === 'toggleProvider') {
                const next = !readEnabled(settings, selected.id);
                const result = await writeSetting(settings, selected.settingKey, selected.id, next);
                reportWriteResults([result]);
                renderView((entry) => entry.action === 'toggleProvider' && entry.id === selected.id);
              } else if (selected.action === 'openPercentageMode') {
                view = 'percentage';
                qp.value = '';
                renderView();
              } else if (selected.action === 'openResetTime') {
                view = 'resetTime';
                qp.value = '';
                renderView();
              }
            } else if (view === 'percentage') {
              if (selected.setting === 'percentageMode' && selected.value !== readPercentageMode(settings)) {
                const result = await writeSetting(settings, PERCENTAGE_MODE_SETTING, 'percentageMode', selected.value);
                reportWriteResults([result]);
              }
              renderView((entry) => entry.setting === 'percentageMode' && entry.value === selected.value);
            } else if (view === 'resetTime') {
              const current = readResetTimeConfig(settings);
              const changes = diffResetTimeConfig(current, selected);
              const results = [];
              for (const change of changes) {
                const overrideKey = change.settingKey === RESET_TIME_MODE_SETTING ? 'resetTimeMode' : 'resetTimeFormat';
                results.push(await writeSetting(settings, change.settingKey, overrideKey, change.value));
              }
              reportWriteResults(results);
              renderView((entry) => entry.setting === selected.setting && entry.value === selected.value);
            }
          });
        }),
        qp.onDidHide(() => {
          disposed = true;
          for (const disposable of disposables) disposable.dispose();
          qp.dispose();
          void queue.finally(resolve);
        })
      ];
      renderView();
      qp.show();
    });
  }

  async function disableProvider(spec) {
    const settings = vscode.workspace.getConfiguration('codexQuota');
    if (!readEnabled(settings, spec.id)) return;
    const result = await writeSetting(settings, spec.settingKey, spec.id, false);
    if (result.persisted) void notifyProviderPaused(spec);
    else if (result.needsReload) void notifyReloadRequired();
    else if (result.error) void vscode.window.showErrorMessage(vscode.l10n.t('Could not update Quota Dial settings: {0}', result.error));
  }

  context.subscriptions.push(
    item,
    agyItem,
    { dispose: stopDisplayTimer },
    vscode.commands.registerCommand(MANAGE_PROVIDERS_COMMAND, manageProviders),
    vscode.commands.registerCommand(PROVIDER_SPECS.codex.disableCommand, () => disableProvider(PROVIDER_SPECS.codex)),
    vscode.commands.registerCommand(PROVIDER_SPECS.antigravity.disableCommand, () => disableProvider(PROVIDER_SPECS.antigravity)),
    vscode.commands.registerCommand(REFRESH_COMMAND, () => codex.refresh()),
    vscode.commands.registerCommand(REFRESH_ANTIGRAVITY_COMMAND, async () => {
      const status = await antigravity.refresh();
      if (status && !status.reading) {
        const [, description] = antigravityMessages[status.state] ?? antigravityMessages.connection;
        void vscode.window.showInformationMessage(description);
      }
    }),
    vscode.workspace.onDidChangeConfiguration(applySettings)
  );
  applySettings();
}

function deactivate() {
  stopDisplayTimer?.();
  return Promise.all([codex?.stop(), antigravity?.stop()]);
}

module.exports = { activate, deactivate };
