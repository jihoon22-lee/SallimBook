import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessageKo } from "../../platform/api";
import { useToast } from "../../shared/ToastProvider";
import { useAuth } from "./AuthProvider";

export interface Revealed<T> {
  value: T;
  /** How long the server allows the value on screen. */
  seconds: number;
}

/**
 * A stored number shown on request. It lives only in this screen's state and goes away after the
 * allowed time, when the app leaves the foreground, when the app locks and when the screen closes.
 */
export function useReveal<T>(load: () => Promise<Revealed<T>>) {
  const { appLock } = useAuth();
  const { toast } = useToast();
  const [shown, setShown] = useState<Revealed<T> | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef(0);
  const locked = appLock?.locked ?? false;

  // Hiding also drops an answer that is still on its way.
  const hide = useCallback(() => {
    request.current += 1;
    setShown(null);
    setPending(false);
  }, []);

  useEffect(() => {
    if (locked) hide();
  }, [locked, hide]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hide();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [hide]);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(hide, shown.seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [shown, hide]);

  const show = async () => {
    const id = ++request.current;
    setPending(true);
    try {
      const next = await load();
      if (id === request.current) setShown(next);
    } catch (err) {
      if (id === request.current) toast({ message: errorMessageKo(err), tone: "error" });
    } finally {
      if (id === request.current) setPending(false);
    }
  };

  return { value: shown?.value ?? null, pending, hide, show };
}
