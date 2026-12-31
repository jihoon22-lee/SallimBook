import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessageKo } from "../../platform/api";
import { useToast } from "../../shared/ToastProvider";
import { useAuth } from "./AuthProvider";

/**
 * A stored number shown on request. It lives only in this screen's state and goes away when the
 * screen closes or the app locks. A new `version` of its record hides it as well: the number may
 * be the one that was replaced.
 */
export function useReveal<T>(load: () => Promise<T>, version: number) {
  const { appLock } = useAuth();
  const { toast } = useToast();
  const [value, setValue] = useState<T | null>(null);
  const [pending, setPending] = useState(false);
  const request = useRef(0);
  const locked = appLock?.locked ?? false;

  // Hiding also drops an answer that is still on its way.
  const hide = useCallback(() => {
    request.current += 1;
    setValue(null);
    setPending(false);
  }, []);
  useEffect(hide, [locked, version, hide]);

  const show = async () => {
    const id = ++request.current;
    setPending(true);
    try {
      const next = await load();
      if (id === request.current) setValue(() => next);
    } catch (err) {
      if (id === request.current) toast({ message: errorMessageKo(err), tone: "error" });
    } finally {
      if (id === request.current) setPending(false);
    }
  };

  return { value, pending, hide, show };
}
