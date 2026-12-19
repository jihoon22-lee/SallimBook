/** Only opaque request keys live here. No request body, secret, or offline mutation queue. */
export class WriteAttempts {
  private readonly attempts = new Map<string, { key: string; active: boolean }>();
  private readonly listeners = new Set<() => void>();
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  pending = () => [...this.attempts.values()].filter((item) => !item.active).length;
  private notify() {
    this.listeners.forEach((fn) => fn());
  }
  begin(operation: string, candidate: string) {
    const prior = this.attempts.get(operation);
    if (prior?.active) return null;
    const attempt = { key: prior?.key ?? candidate, active: true };
    this.attempts.set(operation, attempt);
    this.notify();
    return {
      key: attempt.key,
      retry: Boolean(prior),
      finish: (outcome: "uncertain" | "settled") => {
        if (this.attempts.get(operation) !== attempt) return;
        if (outcome === "settled") this.attempts.delete(operation);
        else attempt.active = false;
        this.notify();
      },
    };
  }
  acknowledge() {
    for (const [k, v] of this.attempts) if (!v.active) this.attempts.delete(k);
    this.notify();
  }
  clear() {
    this.attempts.clear();
    this.notify();
  }
}

export const writeAttempts = new WriteAttempts();
let cachedSession = false;
export function setCachedSession(value: boolean) {
  cachedSession = value;
}
export function canWrite() {
  return !cachedSession && (typeof navigator === "undefined" || navigator.onLine !== false);
}
