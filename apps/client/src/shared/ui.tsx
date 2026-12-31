import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { ChevronLeft, ChevronRight, Copy, Search } from "lucide-react";
import { canGoBackWithinApp } from "../platform/navigation";
import {
  currentMonthSeoul,
  formatKrwInputDisplay,
  formatKrwPlain,
  formatMonthShortKo,
  sanitizeKrwInput,
} from "./format";
import { useMonth } from "./MonthContext";

/* ------------------------------------------------------------------ 화면 틀 */

export interface Shell {
  openSearch: () => void;
  banner: ReactNode;
}

export const ShellContext = createContext<Shell | null>(null);

/** Page title row. Actions and search sit on the right in 44px targets. */
export function PageHeader({
  title,
  back,
  actions,
}: {
  title: string;
  /** Parent path. Back returns to where the user came from, or here on a fresh link. */
  back?: string;
  actions?: ReactNode;
}) {
  const shell = useContext(ShellContext);
  const navigate = useNavigate();
  return (
    <header className="sticky top-0 z-30 -mx-4 bg-[var(--bg)] pt-safe sm:-mx-6">
      <div className="flex h-14 items-center gap-1 px-4 sm:px-6">
        {back && (
          <button
            type="button"
            aria-label="뒤로"
            className="sb-icon-btn -ml-3"
            onClick={() => {
              if (canGoBackWithinApp(window.history.state)) void navigate(-1);
              else void navigate(back, { replace: true });
            }}
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}
        <h1 className="min-w-0 flex-1 truncate text-xl font-bold text-[var(--text)]">{title}</h1>
        <div className="-mr-2.5 flex shrink-0 items-center">
          {actions}
          {shell && (
            <button
              type="button"
              aria-label="전체 검색 열기"
              onClick={shell.openSearch}
              className="sb-icon-btn"
            >
              <Search className="h-5.5 w-5.5" />
            </button>
          )}
        </div>
      </div>
      {shell?.banner}
    </header>
  );
}

/** Text button for a page or section header, such as "+ 추가". */
export function HeaderAction({
  children,
  onClick,
  label,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="sb-btn-ghost text-[var(--accent-text)]"
    >
      {children}
    </button>
  );
}

export function Tabs<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: Array<{ id: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
  label?: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = items.findIndex((item) => item.id === value);
  useEffect(() => {
    refs.current[activeIndex]?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [activeIndex]);

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const last = items.length - 1;
    const next =
      e.key === "ArrowRight"
        ? idx === last
          ? 0
          : idx + 1
        : e.key === "ArrowLeft"
          ? idx === 0
            ? last
            : idx - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    const target = items[next];
    if (!target || next === idx) return;
    e.preventDefault();
    onChange(target.id);
    refs.current[next]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      className="no-scrollbar -mx-4 flex gap-5 overflow-x-auto px-4 sm:-mx-6 sm:px-6"
    >
      {items.map((item, idx) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              refs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => onKeyDown(e, idx)}
            className={`flex min-h-11 min-w-11 shrink-0 items-center justify-center border-b-2 text-base font-semibold whitespace-nowrap ${
              active
                ? "border-[var(--text)] text-[var(--text)]"
                : "border-transparent text-[var(--text-muted)]"
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

/** The month a card or tab shows. Pages that read the shared month show this control. */
export function MonthStepper() {
  const { month, prevMonth, nextMonth, resetMonth } = useMonth();
  const current = currentMonthSeoul();
  return (
    <div className="-my-2.5 -mr-2.5 flex items-center">
      {month !== current && (
        <button type="button" onClick={resetMonth} className="sb-btn-ghost sb-btn-sm">
          이번 달
        </button>
      )}
      <button type="button" aria-label="이전 달" onClick={prevMonth} className="sb-icon-btn">
        <ChevronLeft className="h-5 w-5" />
      </button>
      <span className="min-w-9 text-center font-semibold text-[var(--text-secondary)] tabular-nums">
        {formatMonthShortKo(month, current)}
      </span>
      <button type="button" aria-label="다음 달" onClick={nextMonth} className="sb-icon-btn">
        <ChevronRight className="h-5 w-5" />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ 구역과 줄 */

export function Section({
  title,
  aside,
  children,
  className = "",
}: {
  title: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={`sb-section ${className}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id={titleId} className="sb-section-title">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Two balanced columns of sections on a wide screen, one column on a phone. */
export function SectionColumns({ children }: { children: ReactNode }) {
  return (
    <div className="space-y-3.5 lg:columns-2 lg:gap-3.5 lg:space-y-0 lg:[&>*]:mb-3.5 lg:[&>*]:break-inside-avoid">
      {children}
    </div>
  );
}

export function Rows({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className="sb-rows" aria-label={label}>
      {children}
    </ul>
  );
}

/**
 * One list row. The title opens the row's detail and covers the whole row; anything
 * interactive placed in `sub` or `end` needs `sb-above` or `sb-inline-btn` to stay tappable.
 * `sub` takes a list of facts, spaced apart, and leaves out the empty ones.
 */
export function Row({
  lead,
  title,
  sub,
  amount,
  amountSub,
  end,
  to,
  onOpen,
  openLabel,
  chevron = false,
  focused = false,
}: {
  lead?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  amount?: ReactNode;
  amountSub?: ReactNode;
  end?: ReactNode;
  to?: string;
  onOpen?: () => void;
  openLabel?: string;
  chevron?: boolean;
  focused?: boolean;
}) {
  const facts = Array.isArray(sub) ? sub.filter(Boolean) : null;
  const ref = useRef<HTMLLIElement | null>(null);
  const [highlight, setHighlight] = useState(false);
  useEffect(() => {
    if (!focused) return;
    setHighlight(true);
    ref.current?.scrollIntoView?.({ block: "center" });
    const timer = window.setTimeout(() => setHighlight(false), 2600);
    return () => window.clearTimeout(timer);
  }, [focused]);

  return (
    <li
      ref={ref}
      aria-current={focused || undefined}
      className={`sb-row ${highlight ? "sb-row-focused" : ""}`}
    >
      {lead}
      <div className="min-w-0 flex-1">
        {to ? (
          <Link to={to} aria-label={openLabel} className="sb-row-title sb-row-open block">
            {title}
          </Link>
        ) : onOpen ? (
          <button
            type="button"
            aria-label={openLabel}
            onClick={onOpen}
            className="sb-row-title sb-row-open block w-full"
          >
            {title}
          </button>
        ) : (
          <p className="sb-row-title">{title}</p>
        )}
        {(facts ? facts.length > 0 : sub) && (
          <div className="sb-row-sub">
            {facts ? facts.map((fact, index) => <span key={index}>{fact}</span>) : sub}
          </div>
        )}
      </div>
      {(amount !== undefined || amountSub) && (
        <div className="shrink-0 text-right">
          {amount}
          {amountSub && (
            <p className="mt-0.5 text-xs text-[var(--text-muted)] tabular-nums">{amountSub}</p>
          )}
        </div>
      )}
      {end}
      {chevron && (
        <ChevronRight aria-hidden className="-mr-1 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
      )}
    </li>
  );
}

/** Day and weekday in front of a dated row. */
export function DayLead({ day, weekday }: { day: number; weekday: string }) {
  return (
    <span className="w-8 shrink-0 text-center leading-tight">
      <strong className="block text-base font-bold text-[var(--text)] tabular-nums">{day}</strong>
      <span className="text-xs text-[var(--text-muted)]">{weekday}</span>
    </span>
  );
}

/** Won amount without the visible unit; screen readers still hear "원". */
export function Amount({
  krw,
  signed = false,
  empty = "미입력",
  className = "",
}: {
  krw: string | null | undefined;
  signed?: boolean;
  empty?: string;
  className?: string;
}) {
  if (krw === null || krw === undefined || krw === "")
    return <span className="text-xs text-[var(--text-muted)]">{empty}</span>;
  return (
    <span className={`sb-amount ${className}`}>
      {formatKrwPlain(krw, signed)}
      <span className="sr-only">원</span>
    </span>
  );
}

export type Tone = "neutral" | "accent" | "positive" | "warning" | "danger";
const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-[var(--text-secondary)]",
  accent: "text-[var(--accent-text)]",
  positive: "text-[var(--positive)]",
  warning: "text-[var(--warning)]",
  danger: "text-[var(--danger)]",
};

export function Status({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`shrink-0 text-xs font-semibold tabular-nums ${TONE_TEXT[tone]}`}>
      {children}
    </span>
  );
}

/** Last digits with a copy control, for account and policy numbers in a list. */
export function CopyTail({
  tail,
  label,
  onCopy,
}: {
  tail: string;
  label: string;
  onCopy: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onCopy}
      className="sb-inline-btn tabular-nums"
    >
      {tail}
      <Copy className="h-3.5 w-3.5" />
    </button>
  );
}

/** Label and value lines of a detail sheet. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="sb-rows">{children}</dl>;
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center justify-between gap-4 py-2.5">
      <dt className="shrink-0 text-[var(--text-muted)]">{label}</dt>
      <dd className="min-w-0 text-right font-medium text-[var(--text)] tabular-nums">{children}</dd>
    </div>
  );
}

/* ------------------------------------------------------------------ 입력 */

export function Field({
  label,
  htmlFor,
  hint,
  optional = false,
  className = "",
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  optional?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      {htmlFor ? (
        <label htmlFor={htmlFor} className="sb-label">
          {label}
          {optional && <span className="font-normal text-[var(--text-muted)]"> (선택)</span>}
        </label>
      ) : (
        <p className="sb-label">
          {label}
          {optional && <span className="font-normal text-[var(--text-muted)]"> (선택)</span>}
        </p>
      )}
      {children}
      {hint && <p className="sb-hint">{hint}</p>}
    </div>
  );
}

/**
 * Integer won input with thousands separators and the unit inside the field. Entering the field
 * selects the amount, so typing replaces it.
 */
export function MoneyInput({
  id,
  value,
  onChange,
  onEnter,
  label,
  placeholder,
  disabled,
  required,
  focusOnMount = false,
  allowNegative = false,
  className = "",
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  /** Enter moves on inside a long list instead of submitting it. */
  onEnter?: (input: HTMLInputElement) => void;
  /** Only when no visible <label> points here. */
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  focusOnMount?: boolean;
  allowNegative?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    if (focusOnMount) ref.current?.focus();
  }, [focusOnMount]);
  return (
    <div className={`relative ${className}`}>
      <input
        ref={ref}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint={onEnter ? "next" : undefined}
        aria-label={label}
        disabled={disabled}
        required={required}
        value={formatKrwInputDisplay(value)}
        onChange={(e) => onChange(sanitizeKrwInput(e.target.value, allowNegative))}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={
          onEnter
            ? (e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                onEnter(e.currentTarget);
              }
            : undefined
        }
        placeholder={placeholder}
        className="sb-input pr-9 text-right font-semibold tabular-nums placeholder:font-normal"
      />
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[var(--text-muted)]"
      >
        원
      </span>
    </div>
  );
}

/** One choice out of a few short options. */
export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  columns,
}: {
  label: string;
  options: Array<{ value: T; label: string }>;
  value: T | null;
  onChange: (next: T) => void;
  disabled?: boolean;
  columns?: number;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="grid gap-2"
      style={{ gridTemplateColumns: `repeat(${columns ?? options.length}, minmax(0, 1fr))` }}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className="sb-choice"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The one main action of a sheet, with optional quiet actions above it. */
export function SheetFooter({
  formId,
  submitLabel,
  pendingLabel = "저장 중...",
  pending = false,
  disabled = false,
  onSubmit,
  children,
}: {
  /** The form this button submits. Without it, pass onSubmit. */
  formId?: string;
  submitLabel: string;
  pendingLabel?: string;
  pending?: boolean;
  disabled?: boolean;
  onSubmit?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-2">
      {children && <div className="flex flex-wrap items-center gap-1">{children}</div>}
      <button
        type={formId ? "submit" : "button"}
        form={formId}
        disabled={disabled}
        onClick={onSubmit}
        className="sb-btn-primary sb-btn-lg w-full"
      >
        {pending ? pendingLabel : submitLabel}
      </button>
    </div>
  );
}

/** Asks once more in place, and forgets the question when left alone. */
export function ConfirmButton({
  label,
  confirmLabel,
  pendingLabel = "처리 중...",
  pending = false,
  disabled = false,
  tone = "danger",
  onConfirm,
}: {
  label: ReactNode;
  confirmLabel: string;
  pendingLabel?: string;
  pending?: boolean;
  disabled?: boolean;
  tone?: "danger" | "neutral";
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking || pending) return;
    const timer = window.setTimeout(() => setAsking(false), 6000);
    return () => window.clearTimeout(timer);
  }, [asking, pending]);
  if (!asking)
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => setAsking(true)}
        className={`sb-btn-ghost ${tone === "danger" ? "text-[var(--danger)]" : ""}`}
      >
        {label}
      </button>
    );
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onConfirm}
      className={tone === "danger" ? "sb-btn-danger" : "sb-btn-secondary"}
    >
      {pending ? pendingLabel : confirmLabel}
    </button>
  );
}
