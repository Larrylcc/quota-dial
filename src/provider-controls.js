const MANAGE_PROVIDERS_COMMAND = 'codexQuota.manageProviders';
const PERCENTAGE_MODE_SETTING = 'percentageMode';
const RESET_TIME_MODE_SETTING = 'statusBarResetTime';
const RESET_TIME_FORMAT_SETTING = 'statusBarResetTimeFormat';

const ACTIVE_ICON = 'pass-filled';
const INACTIVE_ICON = 'circle-large-outline';

const PROVIDER_SPECS = Object.freeze({
  codex: Object.freeze({
    id: 'codex',
    name: 'Codex',
    icon: 'terminal',
    settingKey: 'codex.enabled',
    refreshCommand: 'codexQuota.refresh',
    disableCommand: 'codexQuota.disableCodex'
  }),
  antigravity: Object.freeze({
    id: 'antigravity',
    name: 'Antigravity',
    icon: 'rocket',
    settingKey: 'antigravity.enabled',
    refreshCommand: 'codexQuota.refreshAntigravity',
    disableCommand: 'codexQuota.disableAntigravity'
  })
});

const ORDERED_PROVIDERS = Object.freeze([PROVIDER_SPECS.codex, PROVIDER_SPECS.antigravity]);

const PERCENTAGE_MODE_ORDER = Object.freeze(['remaining', 'used']);

const RESET_TIME_MODE_ORDER = Object.freeze(['always', 'whenLow', 'off']);

const RESET_TIME_FORMAT_ORDER = Object.freeze([
  'countdownCompact',
  'countdownDetailed',
  'timeDate',
  'timeWeekday'
]);

function withCurrentTag(active, currentTag, text) {
  if (!active) return text;
  return text ? `[${currentTag}] · ${text}` : `[${currentTag}]`;
}

function summarizeResetTime(config, labels) {
  if (config.mode === 'off') return labels.modes.off;
  return `${labels.modes[config.mode]} · ${labels.formats[config.format]}`;
}

function buildManageHubItems(state, labels, separatorKind) {
  const serviceItems = ORDERED_PROVIDERS.map((spec) => {
    const enabled = Boolean(state.enabled[spec.id]);
    return {
      action: 'toggleProvider',
      id: spec.id,
      settingKey: spec.settingKey,
      enabled,
      label: `$(${enabled ? ACTIVE_ICON : INACTIVE_ICON}) ${spec.name}`,
      description: enabled ? labels.enabled : labels.disabled
    };
  });
  return [
    { kind: separatorKind, label: labels.sections.services },
    ...serviceItems,
    { kind: separatorKind, label: labels.sections.display },
    {
      action: 'openPercentageMode',
      label: `$(pie-chart) ${labels.percentageMode}`,
      description: `${labels.current}: ${labels.percentageModes[state.percentageMode]}`
    },
    {
      action: 'openResetTime',
      label: `$(clock) ${labels.resetTime}`,
      description: `${labels.current}: ${summarizeResetTime(state.resetTime, labels)}`
    }
  ];
}

function buildPercentageModeQuickPickItems(currentMode, labels) {
  return PERCENTAGE_MODE_ORDER.map((value) => {
    const active = currentMode === value;
    return {
      setting: 'percentageMode',
      value,
      active,
      label: `$(${active ? ACTIVE_ICON : INACTIVE_ICON}) ${labels.modes[value]}`,
      description: withCurrentTag(active, labels.current, labels.descriptions[value])
    };
  });
}

function buildResetTimeQuickPickItems(current, labels, separatorKind) {
  const modeItems = RESET_TIME_MODE_ORDER.map((value) => {
    const active = current.mode === value;
    return {
      setting: 'mode',
      value,
      active,
      label: `$(${active ? ACTIVE_ICON : INACTIVE_ICON}) ${labels.modes[value]}`,
      description: withCurrentTag(active, labels.current, labels.modeDescriptions[value])
    };
  });
  const formatItems = RESET_TIME_FORMAT_ORDER.map((value) => {
    const active = current.format === value;
    return {
      setting: 'format',
      value,
      active,
      label: `$(${active ? ACTIVE_ICON : INACTIVE_ICON}) ${labels.formats[value]}`,
      description: withCurrentTag(active, labels.current, labels.examples[value])
    };
  });
  return [
    { kind: separatorKind, label: labels.sections.when },
    ...modeItems,
    { kind: separatorKind, label: labels.sections.format },
    ...formatItems
  ];
}

function diffResetTimeConfig(current, selected) {
  if (!selected || !selected.setting) return [];
  const changes = [];
  if (selected.setting === 'mode') {
    if (selected.value !== current.mode) {
      changes.push({ settingKey: RESET_TIME_MODE_SETTING, value: selected.value });
    }
    return changes;
  }
  if (selected.setting === 'format') {
    if (current.mode === 'off') {
      changes.push({ settingKey: RESET_TIME_MODE_SETTING, value: 'always' });
    }
    if (selected.value !== current.format) {
      changes.push({ settingKey: RESET_TIME_FORMAT_SETTING, value: selected.value });
    }
  }
  return changes;
}

function escapeMarkdownLinkLabel(text) {
  return String(text).replace(/[\\[\]]/g, '\\$&');
}

function buildTooltipActions(spec, labels) {
  const actions = [
    [labels.pauseAndHide, spec.disableCommand],
    [labels.manage, MANAGE_PROVIDERS_COMMAND]
  ];
  const markdown = actions
    .map(([label, command]) => `[${escapeMarkdownLinkLabel(label)}](command:${command})`)
    .join(' · ');
  return {
    markdown,
    allowedCommands: actions.map(([, command]) => command)
  };
}

module.exports = {
  ACTIVE_ICON,
  INACTIVE_ICON,
  MANAGE_PROVIDERS_COMMAND,
  ORDERED_PROVIDERS,
  PERCENTAGE_MODE_ORDER,
  PERCENTAGE_MODE_SETTING,
  PROVIDER_SPECS,
  RESET_TIME_FORMAT_ORDER,
  RESET_TIME_FORMAT_SETTING,
  RESET_TIME_MODE_ORDER,
  RESET_TIME_MODE_SETTING,
  buildManageHubItems,
  buildPercentageModeQuickPickItems,
  buildResetTimeQuickPickItems,
  buildTooltipActions,
  diffResetTimeConfig,
  summarizeResetTime
};
