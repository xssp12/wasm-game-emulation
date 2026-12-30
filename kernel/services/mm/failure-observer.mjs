// the ORIGINAL OBSERVER of the failure events of a chain-mode kernel. It is the object behind the kernel's `events.emit` and `lifecycle.failure`
// ports (chain-assembly.mjs builds the ports from it), so it is installed before the kernel's first event and sees every one. The result document needs (153): the `failureEvents` ARRAY (also when empty), proof that the observer
// was installed and CLOSED, no lost event and no parse error. `close()` ends the run's observation (after the drain, the final acknowledgement and the owned-service cleanup); an event that arrives after it is LOST: kept in
// `lostEvents` and counted, never dropped silently. An event that is not a plain record with a string `type` that survives a JSON round trip is a parse error: kept (as text) and counted. A failure event is one with type 'failure'.
export class FailureObserver {
  events = [];
  failureReports = [];
  lostEvents = [];
  unparsed = [];
  #state = 'new';
  #installedAt = null;
  install() {
    if (this.#state !== 'new') throw new TypeError('the failure observer is installed once');
    this.#state = 'installed';
    this.#installedAt = this.events.length;
  }
  get state() {return this.#state;}
  // A record parses when it is a plain object with a string `type` that survives a JSON round trip (the result document carries it).
  #parses(event) {
    try {
      if (!event || typeof event !== 'object' || Array.isArray(event) || typeof event.type !== 'string' || event.type === '') return false;
      JSON.stringify(event);
      return true;
    } catch (error) {return false;}
  }
  // the kernel's `events.emit` port. An object is always KEPT in `events` (a failure event is never dropped because it does not serialise); a record that does not parse is also counted and described in `unparsed`.
  emit = event => {
    if (!this.#parses(event)) this.unparsed.push(String(event?.type ?? typeof event));
    if (this.#state === 'closed') {this.lostEvents.push(event); return;}
    if (event && typeof event === 'object') this.events.push(event);
  };
  // the kernel's `lifecycle.failure` port
  failure = event => {
    if (this.#state === 'closed') {this.lostEvents.push(event); return;}
    this.failureReports.push(event);
  };
  close() {
    if (this.#state !== 'installed') throw new TypeError('the failure observer closes once, after install');
    this.#state = 'closed';
  }
  // JSON-safe record for the result document (153 failureEvents / failureEventRecord)
  report() {
    const safe = event => {try {return JSON.parse(JSON.stringify(event));} catch (error) {return {type: 'failure', unserialisable: true, code: event?.code ?? null, failureCode: event?.failureCode ?? null};}};
    return {failureEvents: this.events.filter(event => event.type === 'failure').map(safe),
      observer: {installed: this.#state !== 'new', closed: this.#state === 'closed', installedBeforeFirstEvent: this.#installedAt === 0, events: this.events.length, lifecycleFailures: this.failureReports.length,
        lostEvents: this.lostEvents.length, parseErrors: this.unparsed.length, lifecycleFailureCodes: this.failureReports.map(event => event?.failureCode ?? event?.code ?? null)}};
  }
}
