import type { ReactNode } from "react";
import { useOnlineStatus } from "../platform/offlineCache";

export function CardSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="sb-section" aria-hidden="true">
      <div className="sb-skeleton h-5 w-28" />
      <div className="mt-3 space-y-3 pb-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="sb-skeleton h-9 w-full" />
        ))}
      </div>
    </div>
  );
}

/** Lists still loading under a page header. Without a connection nothing more will arrive. */
export function ListSkeleton() {
  const online = useOnlineStatus();
  if (!online)
    return (
      <EmptyState
        title="연결하면 볼 수 있어요"
        description="이 화면은 아직 기기에 저장된 내용이 없어요."
      />
    );
  return (
    <div className="space-y-3.5" role="status" aria-label="불러오는 중">
      <CardSkeleton rows={4} />
      <CardSkeleton rows={3} />
    </div>
  );
}

/** A whole page still loading, with room for its header so nothing jumps. */
export function PageSkeleton() {
  return (
    <div>
      <div className="pt-safe">
        <div className="h-14" />
      </div>
      <ListSkeleton />
    </div>
  );
}

/** Says what belongs here and offers the way to add it. */
export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="sb-card px-6 py-10 text-center">
      <p className="text-base font-semibold text-[var(--text)]">{title}</p>
      {description && (
        <p className="mx-auto mt-1 max-w-sm text-[var(--text-muted)]">{description}</p>
      )}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

export function ErrorBanner({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--danger-soft)] py-2 pr-2 pl-4 text-[var(--danger)]"
    >
      <span className="min-w-0 py-1.5 font-medium">{message}</span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="sb-btn-ghost shrink-0 text-[var(--text)]"
        >
          다시 시도
        </button>
      )}
    </div>
  );
}

export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "positive" | "danger" | "warning";
}) {
  const styles: Record<string, string> = {
    neutral: "bg-[var(--surface-subtle)] text-[var(--text-secondary)]",
    accent: "bg-[var(--accent-soft)] text-[var(--accent-text)]",
    positive: "bg-[var(--positive-soft)] text-[var(--positive)]",
    danger: "bg-[var(--danger-soft)] text-[var(--danger)]",
    warning: "bg-[var(--warning-soft)] text-[var(--warning)]",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ${styles[tone]}`}
    >
      {children}
    </span>
  );
}
