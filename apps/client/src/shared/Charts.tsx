import { useId, useRef, useState } from "react";
import { formatKrw, formatKrwCompact, parseKrwBigInt } from "./format";

export interface TrendPoint {
  label: string;
  valueKrw: string | null;
  secondaryValueKrw?: string;
}

/**
 * Interactive responsive SVG area/line chart with touch tap/drag scrubbing
 * and keyboard Left/Right arrow navigation.
 */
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
  const gradId = useId();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const nums = points.map((p) => (p.valueKrw == null ? null : Number(parseKrwBigInt(p.valueKrw))));
  const measured = nums.filter((n) => n !== null);
  if (measured.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-sm text-[var(--text-muted)]">
        표시할 추이 데이터가 아직 없어요.
      </div>
    );
  }

  const minVal = Math.min(...measured);
  const maxVal = Math.max(...measured);
  const pad =
    maxVal === minVal ? Math.max(Math.abs(maxVal) * 0.1, 1_000_000) : (maxVal - minVal) * 0.14;
  const domainMin = minVal - pad;
  const domainMax = maxVal + pad;
  const range = domainMax - domainMin || 1;

  const width = 560;
  const padL = 54;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xOf = (i: number) =>
    points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
  const yOf = (val: number) => padT + plotH - ((val - domainMin) / range) * plotH;

  const coords = nums.map((v, i) => ({ x: xOf(i), y: v === null ? null : yOf(v) }));
  // Keep calendar spacing. Close each measured run independently so no line or
  // shaded area implies a value across missing months.
  const runs: { x: number; y: number }[][] = [];
  for (const [index, coord] of coords.entries()) {
    if (coord.y === null) continue;
    if (coords[index - 1]?.y == null) runs.push([]);
    runs.at(-1)!.push({ x: coord.x, y: coord.y });
  }
  const paths = runs.map((points) => {
    const line = points
      .map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
      .join(" ");
    const area = `${line} L${points.at(-1)!.x},${padT + plotH} L${points[0]!.x},${padT + plotH} Z`;
    return { line, area };
  });
  const lineD = paths.map((p) => p.line).join(" ");
  const areaD = paths.map((p) => p.area).join(" ");

  const yTicks = [domainMax, (domainMax + domainMin) / 2, domainMin];
  const activeIdx =
    selectedIndex !== null && selectedIndex < points.length ? selectedIndex : points.length - 1;
  const activePoint = points[activeIdx] ?? points[0]!;
  const activeCoord = coords[activeIdx]!;

  const selectFromClientX = (clientX: number) => {
    const el = svgRef.current;
    if (!el || points.length <= 1) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratioX = ((clientX - rect.left) / rect.width) * width;
    const rel = Math.max(0, Math.min(1, (ratioX - padL) / plotW));
    const idx = Math.round(rel * (points.length - 1));
    if (Number.isFinite(idx)) setSelectedIndex(idx);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <span className="text-xs font-medium text-[var(--text-muted)]">
          {activePoint.label} · {primaryLabel}
        </span>
        <span className="text-base font-bold text-[var(--text)] tabular-nums">
          {formatKrw(activePoint.valueKrw)}
        </span>
      </div>
      <div
        role="slider"
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={Math.max(0, points.length - 1)}
        aria-valuenow={activeIdx}
        aria-valuetext={`${activePoint.label} ${primaryLabel} ${formatKrw(activePoint.valueKrw)}`}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") {
            e.preventDefault();
            setSelectedIndex((prev) => Math.max(0, (prev ?? points.length - 1) - 1));
          } else if (e.key === "ArrowRight") {
            e.preventDefault();
            setSelectedIndex((prev) =>
              Math.min(points.length - 1, (prev ?? points.length - 1) + 1),
            );
          }
        }}
        className="w-full touch-pan-y select-none rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      >
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full overflow-visible"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture?.(e.pointerId);
            selectFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (e.buttons > 0 || e.pointerType === "mouse") {
              selectFromClientX(e.clientX);
            }
          }}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.24" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Horizontal grid lines + Y axis labels */}
          {yTicks.map((tick, i) => {
            const y = yOf(tick);
            return (
              <g key={i}>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={y}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray={i === 2 ? undefined : "3 3"}
                  strokeWidth="1"
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="11"
                  fill="var(--text-muted)"
                  className="tabular-nums"
                >
                  {formatKrwCompact(Math.round(tick))}
                </text>
              </g>
            );
          })}

          {/* Area & Line */}
          {points.length > 1 && <path d={areaD} fill={`url(#${gradId})`} />}
          {points.length > 1 && (
            <path
              d={lineD}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Active vertical guide + highlight dot */}
          <line
            x1={activeCoord.x}
            x2={activeCoord.x}
            y1={padT}
            y2={padT + plotH}
            stroke="var(--accent)"
            strokeOpacity="0.35"
            strokeDasharray="3 3"
          />
          {runs.map(
            (run) =>
              run.length === 1 && (
                <circle key={run[0]!.x} cx={run[0]!.x} cy={run[0]!.y} r={3} fill="var(--accent)" />
              ),
          )}
          {activeCoord.y !== null && (
            <circle
              cx={activeCoord.x}
              cy={activeCoord.y}
              r="5.5"
              fill="var(--surface)"
              stroke="var(--accent)"
              strokeWidth="3"
            />
          )}

          {/* X axis labels (first, middle, last) */}
          {points.map((pt, i) => {
            const show =
              points.length <= 6 ||
              i === 0 ||
              i === points.length - 1 ||
              i === Math.floor(points.length / 2);
            if (!show) return null;
            return (
              <text
                key={pt.label}
                x={xOf(i)}
                y={height - 6}
                textAnchor={i === 0 ? "start" : i === points.length - 1 ? "end" : "middle"}
                fontSize="11"
                fill={i === activeIdx ? "var(--text)" : "var(--text-muted)"}
                fontWeight={i === activeIdx ? "600" : "400"}
              >
                {pt.label.slice(2)}
              </text>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

/** Dual bar chart for monthly income vs spending comparison. */
export function DualBarChart({
  items,
  primaryLabel = "수입",
  secondaryLabel = "지출",
  ariaLabel = "월별 비교 차트",
}: {
  items: Array<{ label: string; primaryKrw: string; secondaryKrw: string }>;
  primaryLabel?: string;
  secondaryLabel?: string;
  ariaLabel?: string;
}) {
  const [selected, setSelected] = useState<number | null>(null);

  if (items.length === 0) {
    return (
      <div className="flex h-40 items-center justify-center rounded-2xl bg-[var(--surface-subtle)] text-sm text-[var(--text-muted)]">
        표시할 월별 데이터가 없어요.
      </div>
    );
  }

  const maxVal = Math.max(
    1,
    ...items.flatMap((it) => [
      Math.max(0, Number(parseKrwBigInt(it.primaryKrw))),
      Math.max(0, Number(parseKrwBigInt(it.secondaryKrw))),
    ]),
  );

  const safeIdx =
    selected !== null && selected >= 0 && selected < items.length ? selected : items.length - 1;
  const cur = items[safeIdx] ?? items[0]!;

  return (
    <div className="space-y-3" role="region" aria-label={ariaLabel}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-[var(--text)]">{cur.label}</span>
        <div className="flex items-center gap-3 tabular-nums">
          <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />
            {primaryLabel}{" "}
            <strong className="text-[var(--text)]">{formatKrw(cur.primaryKrw)}</strong>
          </span>
          <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
            <span className="h-2.5 w-2.5 rounded-full bg-amber-500" />
            {secondaryLabel}{" "}
            <strong className="text-[var(--text)]">{formatKrw(cur.secondaryKrw)}</strong>
          </span>
        </div>
      </div>

      <div
        className="grid h-36 items-end gap-1.5 pt-2"
        style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
      >
        {items.map((it, idx) => {
          const pH = Math.max(
            4,
            Math.round((Math.max(0, Number(parseKrwBigInt(it.primaryKrw))) / maxVal) * 100),
          );
          const sH = Math.max(
            4,
            Math.round((Math.max(0, Number(parseKrwBigInt(it.secondaryKrw))) / maxVal) * 100),
          );
          const active = idx === safeIdx;
          return (
            <button
              key={it.label}
              type="button"
              onClick={() => setSelected(idx)}
              className={`group flex h-full flex-col items-center justify-end gap-1 rounded-xl px-0.5 py-1 transition-colors ${
                active ? "bg-[var(--surface-subtle)]" : "hover:bg-[var(--surface-subtle)]/60"
              }`}
              aria-label={`${it.label} ${primaryLabel} ${formatKrw(it.primaryKrw)}, ${secondaryLabel} ${formatKrw(it.secondaryKrw)}`}
            >
              <div className="flex h-full w-full items-end justify-center gap-0.5">
                <div
                  className="w-2.5 rounded-t-md bg-[var(--accent)] transition-all"
                  style={{ height: `${pH}%`, opacity: active ? 1 : 0.72 }}
                />
                <div
                  className="w-2.5 rounded-t-md bg-amber-500 transition-all"
                  style={{ height: `${sH}%`, opacity: active ? 1 : 0.68 }}
                />
              </div>
              <span
                className={`text-[10px] tabular-nums ${
                  active ? "font-bold text-[var(--text)]" : "text-[var(--text-muted)]"
                }`}
              >
                {it.label.slice(-2)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const SEGMENT_COLORS = ["#22675f", "#3b82f6", "#f59e0b", "#8b5cf6", "#ec4899", "#64748b"];

/** Proportional horizontal share bar for asset mix or per-owner breakdown. */
export function ShareBar({ items }: { items: Array<{ label: string; valueKrw: string }> }) {
  const positive = items
    .map((it, idx) => ({
      ...it,
      num: Math.max(0, Number(parseKrwBigInt(it.valueKrw))),
      color: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
    }))
    .filter((it) => it.num > 0);
  const total = positive.reduce((acc, it) => acc + it.num, 0);
  if (total <= 0) return null;

  return (
    <div className="space-y-2.5">
      <div className="flex h-3 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]">
        {positive.map((seg) => (
          <div
            key={seg.label}
            style={{ width: `${(seg.num / total) * 100}%`, backgroundColor: seg.color }}
            title={`${seg.label}: ${formatKrw(seg.valueKrw)}`}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
        {positive.map((seg) => (
          <div key={seg.label} className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: seg.color }} />
            <span className="text-[var(--text-secondary)]">{seg.label}</span>
            <span className="font-semibold text-[var(--text)] tabular-nums">
              {Math.round((seg.num / total) * 100)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
