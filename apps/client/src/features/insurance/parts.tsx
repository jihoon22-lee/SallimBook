import type { ReactNode } from "react";
import { errorMessageKo } from "../../platform/api";
import { ErrorBanner } from "../../shared/Skeleton";
import {
  OwnerFilter,
  useHouseholdPeople,
  type OwnerFilterValue,
} from "../../shared/OwnerFilterBar";

/** Whose insurance a tab shows, with what the list says about itself beside it. */
export function PersonFilter({
  value,
  onChange,
  aside,
}: {
  value: OwnerFilterValue;
  onChange: (next: OwnerFilterValue) => void;
  aside?: ReactNode;
}) {
  const { data: people } = useHouseholdPeople();
  return (
    <OwnerFilter
      people={people}
      value={value}
      onChange={onChange}
      includeJoint={false}
      aside={aside}
    />
  );
}

/** A sheet still waiting for its record, or unable to load it. */
export function SheetLoading({
  query,
}: {
  query: { isError: boolean; error: unknown; refetch: () => unknown };
}) {
  if (query.isError)
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  return (
    <div className="space-y-4 py-1" role="status" aria-label="불러오는 중">
      <div className="sb-skeleton h-12" />
      <div className="sb-skeleton h-12" />
      <div className="sb-skeleton h-12" />
    </div>
  );
}

/** Shown over a form whose record was changed elsewhere, before a second save could undo that. */
export function ChangedNotice({ what }: { what: string }) {
  return (
    <p role="alert" className="rounded-2xl bg-[var(--danger-soft)] px-4 py-3 text-[var(--danger)]">
      그사이 {what} 바뀌었어요. 적은 내용을 확인한 뒤 창을 닫고 다시 열어 주세요.
    </p>
  );
}

/** A calm box inside a sheet: what to know here and what to do next. */
export function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-2xl bg-[var(--surface-subtle)] px-4 py-3">
      <div className="text-[var(--text)]">{children}</div>
      {action && <div className="mt-2.5 flex flex-wrap gap-2">{action}</div>}
    </div>
  );
}

/** A titled list inside a detail sheet. */
export function SheetSection({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mt-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h3 className="font-semibold text-[var(--text)]">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

const PHONE = /(?<![\d-])(0\d{1,2}-\d{3,4}-\d{4}|1[5-9]\d{2}-\d{4})(?![\d-])/g;

/** A memo whose phone numbers can be called, such as an insurer's service number. */
export function Memo({ text }: { text: string }) {
  const parts = text.split(PHONE);
  // Numbers may end up right below each other, so each gets a line high enough to hit.
  const link =
    parts.length > 3
      ? "inline-flex min-h-11 items-center font-medium text-[var(--accent-text)]"
      : "sb-inline-btn";
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <a key={index} href={`tel:${part}`} aria-label={`${part} 전화 걸기`} className={link}>
        {part}
      </a>
    ) : (
      part
    ),
  );
}
