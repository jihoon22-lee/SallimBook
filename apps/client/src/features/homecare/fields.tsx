import { Field } from "../../shared/ui";
import type { IntervalUnit } from "./homecare";

/** Whole number, with its unit next to it. Entering the field selects the number to type over. */
export function CountInput({
  id,
  value,
  onChange,
  unit,
  required,
  disabled,
}: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  unit?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  const input = (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={7}
      required={required}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/\D/g, "").replace(/^0+(?=\d)/, ""))}
      onFocus={(e) => e.currentTarget.select()}
      className="sb-input text-right font-semibold tabular-nums"
    />
  );
  if (!unit) return input;
  return (
    <div className="flex items-center gap-2">
      {input}
      <span className="max-w-20 shrink-0 text-[var(--text-secondary)]">{unit}</span>
    </div>
  );
}

const UNITS: Array<{ value: IntervalUnit; label: string }> = [
  { value: "months", label: "개월마다" },
  { value: "days", label: "일마다" },
  { value: "manual", label: "정하지 않음" },
];
/** The longest interval the server takes. */
const MAX_COUNT: Record<IntervalUnit, number> = { months: 120, days: 3650, manual: 0 };

export interface Cadence {
  unit: IntervalUnit;
  count: string;
}

export function cadenceBody({ unit, count }: Cadence) {
  return { interval_unit: unit, interval_count: unit === "manual" ? null : Number(count) };
}

export function validCadence({ unit, count }: Cadence): boolean {
  return unit === "manual" || (Number(count) >= 1 && Number(count) <= MAX_COUNT[unit]);
}

/** How often a consumable is replaced: "6" "개월마다". */
export function CadenceField({
  id,
  value,
  onChange,
}: {
  id: string;
  value: Cadence;
  onChange: (next: Cadence) => void;
}) {
  const manual = value.unit === "manual";
  return (
    <Field label="교체 주기" htmlFor={id}>
      <div className="grid grid-cols-2 gap-3">
        <CountInput
          id={id}
          required={!manual}
          disabled={manual}
          value={manual ? "" : value.count}
          onChange={(count) => onChange({ ...value, count })}
        />
        <select
          id={`${id}-unit`}
          aria-label="교체 주기 단위"
          value={value.unit}
          onChange={(e) => onChange({ ...value, unit: e.target.value as IntervalUnit })}
          className="sb-input"
        >
          {UNITS.map((unit) => (
            <option key={unit.value} value={unit.value}>
              {unit.label}
            </option>
          ))}
        </select>
      </div>
    </Field>
  );
}
