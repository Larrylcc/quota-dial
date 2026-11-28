const { isDeepStrictEqual } = require('node:util');
const { QuotaPoller, refreshIntervalMs } = require('./quota-poller');
const MINUTES_PER_DAY = 24 * 60;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = MINUTES_PER_DAY * MS_PER_MINUTE;
const LOW_QUOTA_THRESHOLD = 20;
const PERCENTAGE_MODES = new Set(['remaining', 'used']);
const RESET_TIME_MODES = new Set(['off', 'whenLow', 'always']);
const RESET_TIME_FORMATS = new Set(['countdownCompact', 'countdownDetailed', 'timeDate', 'timeWeekday']);

function selectCodexSnapshot(result) {
  const snapshot = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  if (snapshot && (!snapshot.limitId || snapshot.limitId === 'codex')) return snapshot;
}

function accountKey({ userId, account }) {
  const identity = userId || account.email;
  if (identity) return JSON.stringify([identity, account.workspaceName ?? null, account.planType ?? null]);
}

function quotaWindows(snapshot) {
  const windows = [];
  for (const window of [snapshot?.primary, snapshot?.secondary]) {
    if (!Number.isFinite(window?.usedPercent)) continue;
    const minutes = window.windowDurationMins > 0 && Number.isFinite(window.windowDurationMins)
      ? window.windowDurationMins
      : null;
    const resetAt = Number.isFinite(window.resetsAt) && window.resetsAt > 0 ? window.resetsAt * 1000 : null;
    windows.push({
      minutes,
      remaining: 100 - Math.round(Math.max(0, Math.min(100, window.usedPercent))),
      resetAt: resetAt !== null && Number.isFinite(new Date(resetAt).getTime()) ? resetAt : null
    });
  }
  return windows.sort((left, right) => (left.minutes ?? Infinity) - (right.minutes ?? Infinity));
}

function windowLabel(minutes) {
  if (minutes === null) return null;
  if (minutes % MINUTES_PER_DAY === 0) return `${minutes / MINUTES_PER_DAY}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function windowIcon(minutes, period = '') {
  if (Number.isFinite(minutes) && minutes > 0) {
    return minutes < MINUTES_PER_DAY ? 'clock' : 'calendar';
  }
  if (/(?:hour|min|session)/i.test(period)) return 'clock';
  if (/(?:day|week|month|year)/i.test(period)) return 'calendar';
  return 'dashboard';
}

function normalizePercentageMode(mode) {
  return PERCENTAGE_MODES.has(mode) ? mode : 'remaining';
}

function displayPercentage(remaining, percentageMode = 'remaining') {
  const clamped = Math.max(0, Math.min(100, Math.round(remaining)));
  return normalizePercentageMode(percentageMode) === 'used' ? 100 - clamped : clamped;
}

function normalizeResetTimeMode(mode) {
  return RESET_TIME_MODES.has(mode) ? mode : 'off';
}

function normalizeResetTimeFormat(format) {
  return RESET_TIME_FORMATS.has(format) ? format : 'countdownCompact';
}

function padTwo(value) {
  return String(value).padStart(2, '0');
}

function formatResetTime(resetAt, format, { now = Date.now(), locale = 'en' } = {}) {
  if (!Number.isFinite(resetAt) || resetAt <= 0) return '';
  const style = normalizeResetTimeFormat(format);
  const remainingMs = resetAt - now;

  if (style === 'countdownCompact' || style === 'countdownDetailed') {
    if (remainingMs <= 0) return '0m';
    if (remainingMs < MS_PER_MINUTE) return '<1m';
    const totalMinutes = Math.floor(remainingMs / MS_PER_MINUTE);
    if (totalMinutes < 60) return `${totalMinutes}m`;
    if (totalMinutes < MINUTES_PER_DAY) {
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      return style === 'countdownDetailed' && minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
    }
    const days = Math.floor(totalMinutes / MINUTES_PER_DAY);
    const hours = Math.floor((totalMinutes % MINUTES_PER_DAY) / 60);
    return style === 'countdownDetailed' && hours > 0 ? `${days}d${hours}h` : `${days}d`;
  }

  const date = new Date(resetAt);
  if (!Number.isFinite(date.getTime())) return '';
  if (remainingMs < MS_PER_DAY) {
    return `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}`;
  }
  if (style === 'timeWeekday' && remainingMs < 7 * MS_PER_DAY) {
    try {
      return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(date);
    } catch {
      return new Intl.DateTimeFormat('en', { weekday: 'short' }).format(date);
    }
  }
  return `${padTwo(date.getMonth() + 1)}/${padTwo(date.getDate())}`;
}

function shouldShowResetTime(remaining, mode) {
  const normalized = normalizeResetTimeMode(mode);
  if (normalized === 'always') return true;
  if (normalized === 'whenLow') return remaining <= LOW_QUOTA_THRESHOLD;
  return false;
}

function summarizeStatusWindows(windows) {
  const byPeriod = new Map();
  for (const window of windows) {
    const minutes = Number.isFinite(window.minutes) && window.minutes > 0 ? window.minutes : null;
    const period = typeof window.period === 'string' ? window.period.trim() : '';
    const resetAt = Number.isFinite(window.resetAt) && window.resetAt > 0 ? window.resetAt : null;
    const key = minutes !== null ? `m:${minutes}` : `p:${period.toLowerCase()}`;
    const existing = byPeriod.get(key);
    const shouldReplace = !existing
      || window.remaining < existing.remaining
      || (window.remaining === existing.remaining
        && resetAt !== null
        && (existing.resetAt === null || resetAt < existing.resetAt));
    if (shouldReplace) {
      byPeriod.set(key, { minutes, period, remaining: window.remaining, resetAt });
    }
  }
  return [...byPeriod.values()].sort((left, right) => (left.minutes ?? Infinity) - (right.minutes ?? Infinity));
}

function formatStatusQuota(windows, {
  percentageMode = 'remaining',
  resetTimeMode = 'off',
  resetTimeFormat = 'countdownCompact',
  now = Date.now(),
  locale = 'en'
} = {}) {
  return summarizeStatusWindows(windows)
    .map(({ minutes, period, remaining, resetAt }) => {
      const value = displayPercentage(remaining, percentageMode);
      const base = `$(${windowIcon(minutes, period)}) ${value}%`;
      if (!shouldShowResetTime(remaining, resetTimeMode)) return base;
      const suffix = formatResetTime(resetAt, resetTimeFormat, { now, locale });
      return suffix ? `${base} (${suffix})` : base;
    })
    .join(' · ');
}

function formatAccessibleQuota(windows, fallbackLabel, {
  percentageMode = 'remaining',
  resetTimeMode = 'off',
  resetTimeFormat = 'countdownCompact',
  now = Date.now(),
  locale = 'en'
} = {}) {
  const unit = normalizePercentageMode(percentageMode);
  return summarizeStatusWindows(windows)
    .map(({ minutes, period, remaining, resetAt }) => {
      const value = displayPercentage(remaining, unit);
      const base = `${windowLabel(minutes) ?? (period || fallbackLabel)} ${value}%`;
      if (!shouldShowResetTime(remaining, resetTimeMode)) return base;
      const suffix = formatResetTime(resetAt, resetTimeFormat, { now, locale });
      return suffix ? `${base} (${suffix})` : base;
    })
    .join(', ');
}

function orderTooltipWindows(windows) {
  const groups = new Map();
  for (const window of windows) {
    const key = window.group ?? '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(window);
  }
  const ordered = [];
  for (const entries of groups.values()) {
    ordered.push(...entries.sort((left, right) => (left.minutes ?? Infinity) - (right.minutes ?? Infinity)));
  }
  return ordered;
}

function formatPlanName(planType) {
  if (typeof planType !== 'string') return '';
  const cleaned = planType.trim();
  if (!cleaned) return '';
  return cleaned.replace(/(^|[\s_-]+)([a-z])/gi, (_match, sep, ch) => `${sep ? ' ' : ''}${ch.toUpperCase()}`);
}

class QuotaMonitor extends QuotaPoller {
  constructor(createServer, publish, intervalMs) {
    super(intervalMs);
    this.createServer = createServer;
    this.publish = publish;
  }

  async reconnect() {
    if (this.disposed) return;

    const generation = ++this.generation;
    this.cancelScheduledRefresh();
    this.clearAccount('loading');
    await Promise.all([this.disconnect(), this.refreshing]);
    if (this.isCurrent(generation)) await this.refresh();
  }

  async dispose() {
    super.dispose();
    await this.disconnect();
  }

  disconnect() {
    const server = this.server;
    this.server = undefined;
    return server?.close();
  }

  async read(generation) {
    let server = this.server;
    try {
      if (this.account && !this.account.key) {
        this.clearAccount('loading');
        await this.disconnect();
        server = undefined;
      }
      if (this.account) this.account.server = undefined;
      if (server?.closed) {
        await server.close();
        server = undefined;
      }
      if (!this.isCurrent(generation)) return;

      if (!server) {
        server = this.createServer((method, params) => this.notify(server, method, params));
        this.server = server;
        await server.initialize();
        if (!this.isCurrent(generation)) return;
      }

      const identity = await server.request('account/read', { refreshToken: false });
      if (!this.isCurrent(generation)) return;
      if (identity.account?.type !== 'chatgpt') {
        this.clearAccount(identity.account ? 'chatgpt-required' : 'signed-out');
        await server.close();
        return;
      }

      const key = accountKey(identity);
      if (this.account && key !== this.account.key) {
        // Quota notifications carry no account ID. A new connection fences off the old account's messages.
        this.clearAccount('loading');
        await this.disconnect();
        if (this.isCurrent(generation)) await this.read(generation);
        return;
      }
      const planType = formatPlanName(identity.account?.planType);
      this.account ??= { key, planType };
      this.account.planType = planType;
      this.account.server = server;
      await this.readLimits(server, this.account);
    } catch (error) {
      if (this.isCurrent(generation)) {
        if (error.code === 'signed-out') {
          this.clearAccount(error.code);
        } else {
          const account = this.account;
          const reading = account?.key && account.server === server ? account.reading : undefined;
          this.publish({ state: error.code ?? 'connection', reading });
        }
      }
      await server?.close();
    }
  }

  async readLimits(server, account) {
    const updates = {};
    account.updates = updates;
    try {
      const result = await server.request('account/rateLimits/read');
      if (this.disposed || this.account !== account) return;
      const snapshot = selectCodexSnapshot(result);
      const switched = result?.accountId && account.id && result.accountId !== account.id;
      account.id = result?.accountId ?? account.id;
      const mergeUpdates = !switched && Object.keys(updates).length > 0;
      this.showSnapshot(account, mergeUpdates ? { ...snapshot, ...updates } : snapshot, mergeUpdates);
      if (switched) await this.disconnect();
    } finally {
      account.updates = undefined;
    }
  }

  async notify(server, method, params) {
    if (this.disposed || !server || server !== this.server || server.closed) return;
    if (method === 'account/updated' && Object.hasOwn(params ?? {}, 'authMode')) {
      const generation = ++this.generation;
      const mode = params.authMode;
      const closing = this.account ? this.disconnect() : undefined;
      if (mode === 'chatgpt' || mode === 'chatgptAuthTokens') {
        this.clearAccount('loading');
        await Promise.all([closing, this.refreshing]);
        if (this.isCurrent(generation)) await this.refresh();
      } else {
        this.clearAccount(mode ? 'chatgpt-required' : 'signed-out');
      }
      return;
    }

    const account = this.account;
    if (method !== 'account/rateLimits/updated' || account?.server !== server) return;
    const update = selectCodexSnapshot(params);
    const windows = {};
    for (const period of ['primary', 'secondary']) {
      if (Number.isFinite(update?.[period]?.usedPercent)) windows[period] = update[period];
    }
    if (!Object.keys(windows).length) return;

    if (account.updates) Object.assign(account.updates, windows);
    this.showSnapshot(account, { ...account.snapshot, ...windows });
  }

  clearAccount(state) {
    this.account = undefined;
    this.publish({ state });
  }

  showSnapshot(account, snapshot, skipUnchanged = false) {
    account.snapshot = snapshot;
    const windows = quotaWindows(snapshot);
    if (skipUnchanged && isDeepStrictEqual(windows, account.reading?.windows)) return;
    account.reading = windows.length
      ? { windows, updatedAt: Date.now(), ...(account.planType ? { planType: account.planType } : {}) }
      : undefined;
    this.publish(account.reading ? { state: 'ready', reading: account.reading } : { state: 'empty' });
  }
}

module.exports = {
  LOW_QUOTA_THRESHOLD,
  QuotaMonitor,
  displayPercentage,
  formatAccessibleQuota,
  formatPlanName,
  formatResetTime,
  formatStatusQuota,
  normalizePercentageMode,
  normalizeResetTimeFormat,
  normalizeResetTimeMode,
  orderTooltipWindows,
  quotaWindows,
  refreshIntervalMs,
  shouldShowResetTime,
  summarizeStatusWindows,
  windowIcon,
  windowLabel
};
