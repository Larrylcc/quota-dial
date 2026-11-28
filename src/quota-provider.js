class QuotaProvider {
  constructor(createMonitor, hide) {
    this.createMonitor = createMonitor;
    this.hide = hide;
  }

  configure({ enabled, intervalMs, executableChanged }) {
    if (!enabled) return this.stop();

    if (!this.monitor) {
      this.monitor = this.createMonitor(intervalMs);
      return this.monitor.refresh();
    }
    this.monitor.setRefreshInterval(intervalMs);
    if (executableChanged) return this.monitor.reconnect();
  }

  async refresh() {
    const monitor = this.monitor;
    const status = await monitor?.refresh();
    if (monitor === this.monitor) return status;
  }

  stop() {
    if (this.monitor) {
      this.hide();
      const closing = this.monitor.dispose();
      this.monitor = undefined;
      // Deactivation must also wait for monitors stopped by a recent settings change.
      this.closing = Promise.all([this.closing, closing]).then(() => {});
    }
    return this.closing;
  }
}

module.exports = { QuotaProvider };
