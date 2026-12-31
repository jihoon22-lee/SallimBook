import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CircleAlert, X } from "lucide-react";

export interface ToastOptions {
  message: string;
  tone?: "success" | "error" | "info";
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
}

interface ToastItem extends ToastOptions {
  id: number;
}

interface ToastContextValue {
  toast: (options: string | ToastOptions) => void;
}

const MAX_SHOWN = 3;

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  /** What is on screen, oldest first, each with the timer that takes it away. */
  const shown = useRef(new Map<number, { timer: number; hasAction: boolean }>());

  const dismiss = useCallback((ids: number[]) => {
    for (const id of ids) {
      window.clearTimeout(shown.current.get(id)?.timer);
      shown.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => !ids.includes(item.id)));
  }, []);

  const toast = useCallback(
    (input: string | ToastOptions) => {
      const options: ToastOptions = typeof input === "string" ? { message: input } : input;
      const id = nextId.current++;
      const hasAction = Boolean(options.onAction);
      // Only the last change can be taken back: an earlier offer holds a version that has passed.
      const outdated = [...shown.current].filter(([, other]) => hasAction && other.hasAction);
      dismiss(outdated.map(([earlier]) => earlier));
      dismiss([...shown.current.keys()].slice(0, -(MAX_SHOWN - 1)));

      setItems((prev) => [...prev, { ...options, id }]);
      const duration = options.durationMs ?? (hasAction ? 5200 : 3200);
      shown.current.set(id, { timer: window.setTimeout(() => dismiss([id]), duration), hasAction });
    },
    [dismiss],
  );

  const value = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-[calc(4.875rem+max(0.5rem,env(safe-area-inset-bottom,var(--safe-area-inset-bottom,0px))))] z-50 flex flex-col items-center gap-2 px-4 lg:bottom-6 lg:items-end lg:px-6"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role="status"
            className="pointer-events-auto flex w-full max-w-md items-center gap-1 rounded-2xl border border-[var(--toast-border)] bg-[var(--toast-bg)] py-1 pr-1 pl-4 text-white shadow-[var(--shadow-sheet)] lg:max-w-sm"
          >
            {item.tone === "error" && (
              <CircleAlert aria-hidden className="mr-1.5 h-5 w-5 shrink-0 text-red-300" />
            )}
            <span className="min-w-0 flex-1 py-2 font-medium break-keep [overflow-wrap:anywhere]">
              {item.message}
            </span>
            {item.actionLabel && item.onAction && (
              <button
                type="button"
                onClick={() => {
                  dismiss([item.id]);
                  void item.onAction?.();
                }}
                className="min-h-11 shrink-0 rounded-xl px-3 font-semibold text-teal-200 hover:bg-white/10"
              >
                {item.actionLabel}
              </button>
            )}
            <button
              type="button"
              aria-label="알림 닫기"
              onClick={() => dismiss([item.id])}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white/70 hover:bg-white/10 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("ToastProvider is missing");
  return ctx;
}
