import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  formatKrw,
  formatKrwCompact,
  formatKrwMan,
  formatMonthShortKo,
  parseKrwBigInt,
} from "./format";

export interface TrendPoint {
  /** YYYY-MM */
  label: string;
  valueKrw: string | null;
}

/** Charts draw at the real pixel width, so their text keeps one size on a phone and a PC. */
function useWidth() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** Two to four round amounts that cover the range. */
function axisTicks(min: number, max: number): number[] {
  const span = max - min || Math.max(Math.abs(max) * 0.2, 1_000_000);
  const rough = span / 3;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = magnitude * ([1, 2, 2.5, 5, 10].find((n) => n * magnitude >= rough) ?? 10);
  const first = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let tick = first; tick < max + step; tick += step) ticks.push(tick);
  return ticks;
}

/** Splits a series at missing months, so no line is drawn across a gap. */
function measuredRuns(points: Array<{ x: number; y: number | null }>) {
  const runs: Array<Array<{ x: number; y: number }>> = [];
  points.forEach((point, index) => {
    if (point.y === null) return;
    if (points[index - 1]?.y == null) runs.push([]);
    runs.at(-1)!.push({ x: point.x, y: point.y });
  });
  return runs;
}

const linePath = (run: Array<{ x: number; y: number }>) =>
  run.map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

const Empty = ({ children }: { children: ReactNode }) => (
  <p className="py-10 text-center text-[var(--text-muted)]">{children}</p>
);

/** Net worth over months. Drag, hover or arrow keys pick the month shown above the line. */
export function TrendLineChart({
  points,
  ariaLabel,
  primaryLabel = "순자산",
  height = 190,
}: {
  points: TrendPoint[];
  ariaLabel: string;
  primaryLabel?: string;
  height?: number;
}) {
  const [ref, width] = useWidth();
  const [selected, setSelected] = useState<number | null>(null);
  const values = points.map((p) =>
    p.valueKrw == null ? null : Number(parseKrwBigInt(p.valueKrw)),
  );
  const measured = values.filter((n) => n !== null);
  if (measured.length === 0) return <Empty>표시할 추이가 아직 없어요.</Empty>;

  const ticks = axisTicks(Math.min(...measured), Math.max(...measured));
  const low = ticks[0]!;
  const range = ticks.at(-1)! - low || 1;
  const left = 50;
  const right = 10;
  const top = 10;
  const bottom = 24;
  const plotWidth = Math.max(0, width - left - right);
  const plotHeight = height - top - bottom;
  const last = points.length - 1;
  const xOf = (i: number) => left + (last === 0 ? plotWidth / 2 : (i / last) * plotWidth);
  const yOf = (value: number) => top + plotHeight - ((value - low) / range) * plotHeight;
  const coords = values.map((value, i) => ({ x: xOf(i), y: value === null ? null : yOf(value) }));
  const runs = measuredRuns(coords);

  let newest = last;
  while (newest > 0 && values[newest] === null) newest -= 1;
  const active = selected !== null && selected <= last ? selected : newest;
  const point = points[active]!;
  const coord = coords[active]!;
  const year = points[last]!.label;
  const select = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || plotWidth <= 0) return;
    const ratio = (clientX - box.left - left) / plotWidth;
    setSelected(Math.round(Math.max(0, Math.min(1, ratio)) * last));
  };

  return (
    <div>
      <p className="flex items-baseline justify-between gap-2">
        <span className="text-xs text-[var(--text-muted)]">
          {formatMonthShortKo(point.label, year)} {primaryLabel}
        </span>
        <strong className="text-base font-bold tabular-nums">{formatKrw(point.valueKrw)}</strong>
      </p>
      <div
        ref={ref}
        role="slider"
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={active}
        aria-valuetext={`${formatMonthShortKo(point.label, year)} ${primaryLabel} ${formatKrw(point.valueKrw)}`}
        tabIndex={0}
        onKeyDown={(e) => {
          const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
          if (!step) return;
          e.preventDefault();
          setSelected(Math.max(0, Math.min(last, active + step)));
        }}
        onPointerDown={(e) => select(e.clientX)}
        onPointerMove={(e) => {
          if (e.buttons > 0 || e.pointerType === "mouse") select(e.clientX);
        }}
        className="mt-1 w-full touch-pan-y rounded-xl select-none"
        style={{ height }}
      >
        {width > 0 && (
          <svg width={width} height={height} aria-hidden className="block text-xs">
            {ticks.map((tick) => (
              <g key={tick}>
                <line
                  x1={left}
                  x2={width - right}
                  y1={yOf(tick)}
                  y2={yOf(tick)}
                  stroke="var(--border)"
                />
                <text
                  x={left - 8}
                  y={yOf(tick) + 4}
                  textAnchor="end"
                  fill="var(--text-muted)"
                  fontSize="12"
                  className="tabular-nums"
                >
                  {formatKrwCompact(Math.round(tick))}
                </text>
              </g>
            ))}
            {runs.map((run) => (
              <g key={run[0]!.x}>
                {run.length > 1 && (
                  <path
                    d={`${linePath(run)} L${run.at(-1)!.x},${top + plotHeight} L${run[0]!.x},${top + plotHeight} Z`}
                    fill="var(--accent)"
                    fillOpacity="0.1"
                  />
                )}
                {run.length > 1 ? (
                  <path
                    d={linePath(run)}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : (
                  <circle cx={run[0]!.x} cy={run[0]!.y} r="3" fill="var(--accent)" />
                )}
              </g>
            ))}
            <line
              x1={coord.x}
              x2={coord.x}
              y1={top}
              y2={top + plotHeight}
              stroke="var(--border-strong)"
            />
            {coord.y !== null && (
              <circle
                cx={coord.x}
                cy={coord.y}
                r="5"
                fill="var(--accent)"
                stroke="var(--surface)"
                strokeWidth="2"
              />
            )}
            {points.map((p, i) => {
              const edge = i === 0 || i === last;
              if (!edge && (points.length < 5 || i !== Math.round(last / 2))) return null;
              return (
                <text
                  key={p.label}
                  x={xOf(i)}
                  y={height - 6}
                  textAnchor={
                    i === 0 && last > 0 ? "start" : i === last && last > 0 ? "end" : "middle"
                  }
                  fill="var(--text-muted)"
                  fontSize="12"
                >
                  {formatMonthShortKo(p.label, year)}
                </text>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
}

/** Direction of a series beside its number. The number and its change are written out nearby. */
export function Sparkline({
  values,
  width = 104,
  height = 40,
  className = "",
}: {
  values: Array<string | null>;
  width?: number;
  height?: number;
  className?: string;
}) {
  const numbers = values.map((v) => (v == null ? null : Number(parseKrwBigInt(v))));
  const measured = numbers.filter((n) => n !== null);
  if (measured.length < 2) return null;
  const min = Math.min(...measured);
  const range = Math.max(...measured) - min;
  const inset = 5;
  const points = numbers.map((n, i) => ({
    x: inset + (i / (numbers.length - 1)) * (width - inset * 2),
    y:
      n === null
        ? null
        : range === 0
          ? height / 2
          : height - inset - ((n - min) / range) * (height - inset * 2),
  }));
  const runs = measuredRuns(points);
  const end = runs.at(-1)!.at(-1)!;
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMaxYMax meet"
      aria-hidden
      className={`min-w-0 ${className}`}
    >
      {runs.map((run) => (
        <path
          key={run[0]!.x}
          d={linePath(run)}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.7"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
      <circle cx={end.x} cy={end.y} r="4" fill="currentColor" />
    </svg>
  );
}

export interface DualBarItem {
  /** YYYY-MM */
  label: string;
  primaryKrw: string;
  secondaryKrw: string;
  /** Names an amount that is only expected. Its bar is drawn lighter. */
  expectedLabel?: string;
  /** A line about the chosen month, under its two amounts. */
  detail?: ReactNode;
}

/** Two amounts side by side for each month; the chosen month is written out above. */
export function DualBarChart({
  items,
  primaryLabel,
  secondaryLabel,
  ariaLabel,
}: {
  items: DualBarItem[];
  primaryLabel: string;
  secondaryLabel: string;
  ariaLabel: string;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  if (items.length === 0) return <Empty>표시할 월별 기록이 아직 없어요.</Empty>;

  const amount = (krw: string) => Math.max(0, Number(parseKrwBigInt(krw)));
  const max = Math.max(
    1,
    ...items.flatMap((it) => [amount(it.primaryKrw), amount(it.secondaryKrw)]),
  );
  const barHeight = (krw: string) =>
    amount(krw) === 0 ? 0 : `max(2px, ${(amount(krw) / max) * 100}%)`;
  const active = selected !== null && selected < items.length ? selected : items.length - 1;
  const current = items[active]!;
  const nameOf = (item: DualBarItem) => item.expectedLabel ?? primaryLabel;
  const series = [
    { label: nameOf(current), color: "var(--flow-in)", krw: current.primaryKrw },
    { label: secondaryLabel, color: "var(--flow-out)", krw: current.secondaryKrw },
  ];

  return (
    <div role="group" aria-label={ariaLabel}>
      <p className="text-xs text-[var(--text-muted)]">
        {formatMonthShortKo(current.label, items.at(-1)!.label)}
      </p>
      <dl className="mt-1 space-y-0.5">
        {series.map((entry) => (
          <div key={entry.label} className="flex items-center gap-2">
            <span
              aria-hidden
              className="h-2.5 w-2.5 rounded-[3px]"
              style={{ backgroundColor: entry.color }}
            />
            <dt className="flex-1 text-[var(--text-secondary)]">{entry.label}</dt>
            <dd className="font-semibold tabular-nums">{formatKrw(entry.krw)}</dd>
          </div>
        ))}
      </dl>
      {current.detail}
      <div
        className="mt-3 grid h-40"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((item, index) => (
          <button
            key={item.label}
            type="button"
            aria-pressed={index === active}
            onClick={() => setSelected(index)}
            onPointerEnter={(e) => e.pointerType === "mouse" && setSelected(index)}
            aria-label={`${formatMonthShortKo(item.label, items.at(-1)!.label)} ${nameOf(item)} ${formatKrw(item.primaryKrw)}, ${secondaryLabel} ${formatKrw(item.secondaryKrw)}`}
            className={`flex h-full min-w-0 flex-col justify-end rounded-lg pt-1 ${
              index === active ? "bg-[var(--surface-subtle)]" : ""
            }`}
          >
            <span className="flex min-h-0 flex-1 items-end justify-center gap-0.5 border-b border-[var(--border)]">
              <span
                className={`w-[34%] max-w-5 rounded-t bg-[var(--flow-in)] ${item.expectedLabel ? "opacity-40" : ""}`}
                style={{ height: barHeight(item.primaryKrw) }}
              />
              <span
                className="w-[34%] max-w-5 rounded-t bg-[var(--flow-out)]"
                style={{ height: barHeight(item.secondaryKrw) }}
              />
            </span>
            <span
              className={`py-1 text-xs tabular-nums ${
                index === active ? "font-semibold text-[var(--text)]" : "text-[var(--text-muted)]"
              }`}
            >
              {Number(item.label.slice(5, 7))}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export interface FlowPart {
  label: string;
  krw: string;
  color: string;
}

/** Shares of one whole. `total` is the length of the bar; what the parts leave is the rest. */
export function FlowBar({ parts, totalKrw }: { parts: FlowPart[]; totalKrw: string }) {
  const amounts = parts.map((part) => {
    const krw = parseKrwBigInt(part.krw);
    return krw > 0n ? krw : 0n;
  });
  const used = amounts.reduce((sum, krw) => sum + krw, 0n);
  const total = parseKrwBigInt(totalKrw) > used ? parseKrwBigInt(totalKrw) : used;
  if (total === 0n) return null;
  return (
    <div aria-hidden className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
      {parts.map((part, i) =>
        amounts[i]! > 0n ? (
          <span
            key={part.label}
            style={{
              width: `${Number((amounts[i]! * 10_000n) / total) / 100}%`,
              backgroundColor: part.color,
            }}
          />
        ) : null,
      )}
      {total > used && <span className="flex-1 bg-[var(--flow-rest)]" />}
    </div>
  );
}

/** Colour key for a FlowBar with each amount written out. */
export function FlowLegend({ parts, children }: { parts: FlowPart[]; children?: ReactNode }) {
  return (
    <dl className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)]">
      {parts.map((part) => (
        <div key={part.label} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="h-2 w-2 rounded-[2.5px]"
            style={{ backgroundColor: part.color }}
          />
          <dt>{part.label}</dt>
          <dd
            aria-label={formatKrw(part.krw)}
            className="font-semibold text-[var(--text)] tabular-nums"
          >
            {formatKrwMan(part.krw)}
          </dd>
        </div>
      ))}
      {children}
    </dl>
  );
}
