import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";
import {
  isTopModalBackHandler,
  lockBodyScroll,
  registerModalBackHandler,
} from "../platform/navigation";
import { useKeepMonth } from "./MonthContext";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  size?: "md" | "lg";
  /** Stays visible under the scrolling body. Its submit button names the form by id. */
  footer?: ReactNode;
  /** Extra control beside the close button, such as "수정". */
  action?: ReactNode;
  children: ReactNode;
}

export function BottomSheet({
  open,
  onClose,
  title,
  subtitle,
  size = "md",
  footer,
  action,
  children,
}: BottomSheetProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  useKeepMonth(open);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const prevActive = document.activeElement as HTMLElement | null;
    const closeTop = () => onCloseRef.current();
    const unregisterBack = registerModalBackHandler(closeTop);
    const unlockScroll = lockBodyScroll();
    const onKeyDown = (e: KeyboardEvent) => {
      // Sheets can stack: only the one on top answers the keyboard.
      if (!isTopModalBackHandler(closeTop)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        closeTop();
        return;
      }
      if (e.key === "Tab" && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) return;
        const inside = panelRef.current.contains(document.activeElement);
        if (!inside) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unregisterBack();
      unlockScroll();
      window.removeEventListener("keydown", onKeyDown);
      prevActive?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center pt-safe sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
    >
      <button
        type="button"
        aria-label="닫기"
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0 bg-black/45"
      />
      <div
        ref={panelRef}
        className={`relative z-10 flex max-h-[calc(100dvh-env(safe-area-inset-top,0px)-1rem)] w-full flex-col rounded-t-3xl bg-[var(--surface)] shadow-[var(--shadow-sheet)] sm:max-h-[90dvh] sm:rounded-3xl ${
          size === "lg" ? "sm:max-w-2xl" : "sm:max-w-lg"
        }`}
      >
        <div className="flex justify-center pt-2.5 sm:hidden">
          <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
        </div>
        <div className="flex items-start justify-between gap-2 pt-2 pr-2.5 pl-5 sm:pt-3">
          <div className="min-w-0 py-2">
            <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">
              {title}
            </h2>
            {subtitle && <p className="mt-0.5 text-xs text-[var(--text-muted)]">{subtitle}</p>}
          </div>
          <div className="flex shrink-0 items-center">
            {action}
            <button type="button" onClick={onClose} aria-label="창 닫기" className="sb-icon-btn">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        <div className={`overflow-y-auto overscroll-contain px-5 pt-2 ${footer ? "pb-4" : ""}`}>
          {children}
          {!footer && <div className="mt-3 pb-safe" />}
        </div>
        {footer && (
          <div className="border-t border-[var(--border)] px-5 pt-3">
            {footer}
            <div className="mt-1 pb-safe" />
          </div>
        )}
      </div>
    </div>
  );
}
