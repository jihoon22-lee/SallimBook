import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react";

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

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    (input: string | ToastOptions) => {
      const options: ToastOptions = typeof input === "string" ? { message: input } : input;
      const id = nextId.current++;
      const duration = options.durationMs ?? (options.onAction ? 5200 : 3200);
      setItems((prev) => [...prev.slice(-2), { ...options, id }]);
      const timer = window.setTimeout(() => dismiss(id), duration);
      timers.current.set(id, timer);
    },
    [dismiss],
  );

  const value = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex flex-col items-center gap-2 px-4 sm:bottom-6"
      >
        {items.map((item) => {
          const Icon =
            item.tone === "error" ? AlertCircle : item.tone === "info" ? Info : CheckCircle2;
          const iconColor =
            item.tone === "error"
              ? "text-red-400"
              : item.tone === "info"
                ? "text-sky-300"
                : "text-emerald-400";
          return (
            <div
              key={item.id}
              role="status"
              className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-2xl border border-[var(--toast-border)] bg-[var(--toast-bg)] px-4 py-3 text-sm font-medium text-white shadow-xl"
            >
              <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} />
              <span className="flex-1 leading-snug">{item.message}</span>
              {item.actionLabel && item.onAction && (
                <button
                  type="button"
                  onClick={() => {
                    const action = item.onAction;
                    dismiss(item.id);
                    void action?.();
                  }}
                  className="shrink-0 rounded-lg bg-white/15 px-2.5 py-1 text-xs font-semibold text-white hover:bg-white/25"
                >
                  {item.actionLabel}
                </button>
              )}
              <button
                type="button"
                aria-label="알림 닫기"
                onClick={() => dismiss(item.id)}
                className="shrink-0 rounded-lg p-1 text-white/70 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("ToastProvider is missing");
  return ctx;
}
