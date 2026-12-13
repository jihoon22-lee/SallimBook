import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";

const observers = new Set<() => void>();
const RESUME_COOLDOWN_MS = 400;
let stop: (() => void) | undefined;
let lastNotifiedAt = 0;

/** One platform listener serves all mounted readers, including Android activity resumes. */
export function observeAppResume(observer: () => void): () => void {
  observers.add(observer);
  if (!stop) {
    const notify = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastNotifiedAt < RESUME_COOLDOWN_MS) return;
      lastNotifiedAt = now;
      for (const callback of observers) callback();
    };
    window.addEventListener("focus", notify);
    document.addEventListener("visibilitychange", notify);
    const native = Capacitor.isNativePlatform()
      ? App.addListener("appStateChange", ({ isActive }) => {
          if (isActive) notify();
        }).catch(() => null)
      : null;
    stop = () => {
      window.removeEventListener("focus", notify);
      document.removeEventListener("visibilitychange", notify);
      if (native) void native.then((handle) => handle?.remove()).catch(() => {});
    };
  }
  return () => {
    observers.delete(observer);
    if (!observers.size) {
      stop?.();
      stop = undefined;
    }
  };
}
