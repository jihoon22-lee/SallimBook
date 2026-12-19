import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";

const modalBackHandlers: Array<() => void> = [];
let bodyScrollLockCount = 0;
let savedBodyOverflow = "";

/** Ref-counted body scroll lock so stacked/out-of-order modals never leave body stuck hidden. */
export function lockBodyScroll(): () => void {
  if (typeof document === "undefined") return () => {};
  if (bodyScrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  bodyScrollLockCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
    if (bodyScrollLockCount === 0) {
      document.body.style.overflow = savedBodyOverflow;
    }
  };
}

/** Register an open modal/sheet so Android hardware Back & Escape close the topmost overlay first. */
export function registerModalBackHandler(close: () => void): () => void {
  modalBackHandlers.push(close);
  return () => {
    const idx = modalBackHandlers.lastIndexOf(close);
    if (idx >= 0) modalBackHandlers.splice(idx, 1);
  };
}

export function isTopModalBackHandler(close: () => void): boolean {
  return modalBackHandlers.length > 0 && modalBackHandlers[modalBackHandlers.length - 1] === close;
}

export function consumeModalBackHandler(): boolean {
  const top = modalBackHandlers[modalBackHandlers.length - 1];
  if (!top) return false;
  top();
  return true;
}

const reminderSubscribers = new Set<() => void>();
export function subscribeReminders(listener: () => void) {
  reminderSubscribers.add(listener);
  return () => {
    reminderSubscribers.delete(listener);
  };
}

const REMINDERS_OPT_IN_KEY = "sallimbook_reminders_enabled";

/** Canonical reminder opt-in reader accepting both legacy "1" and "true". */
export function isRemindersOptedIn(): boolean {
  try {
    const val = window.localStorage.getItem(REMINDERS_OPT_IN_KEY);
    return val === "true" || val === "1";
  } catch {
    return false;
  }
}

export function setRemindersOptedIn(enabled: boolean): void {
  try {
    window.localStorage.setItem(REMINDERS_OPT_IN_KEY, enabled ? "true" : "false");
    reminderSubscribers.forEach((fn) => fn());
  } catch {
    // ignore storage errors
  }
}

/** Only history created by this router is eligible for in-app back navigation. */
export function canGoBackWithinApp(historyState: unknown): boolean {
  return (
    typeof historyState === "object" &&
    historyState !== null &&
    "idx" in historyState &&
    typeof historyState.idx === "number" &&
    Number.isInteger(historyState.idx) &&
    historyState.idx > 0
  );
}

/** Root back minimizes Android; a fresh deep link returns to its safe parent. */
export function registerAndroidBackHandler(onBack: () => boolean): () => void {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return () => {};
  let disposed = false;
  let removeListener: (() => Promise<void>) | undefined;
  const listener = App.addListener("backButton", () => {
    if (disposed) return;
    if (!onBack()) void App.minimizeApp().catch(() => {});
  });
  void listener
    .then((handle) => {
      if (disposed) void handle.remove().catch(() => {});
      else removeListener = () => handle.remove();
    })
    .catch(() => {});
  return () => {
    disposed = true;
    if (removeListener) void removeListener().catch(() => {});
  };
}
