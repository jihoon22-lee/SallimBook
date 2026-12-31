import { useQuery } from "@tanstack/react-query";
import { apiCall, apiClient } from "../../platform/api";
import { Field } from "../../shared/ui";
import { byName } from "./homecare";
import { consumablesOptions } from "./queries";

/** Option for something that is not on the list yet. */
const NEW = "new";

/** A consumable on the list, or the name of a new one. */
export interface PickedConsumable {
  id: string;
  newName: string;
}

/** The id of the picked consumable. A new one is written down first. */
export async function consumableIdOf(
  { id, newName }: PickedConsumable,
  requestKey: { of(input: unknown): string },
): Promise<string> {
  if (id !== NEW) return id;
  const body = { name: newName.trim(), unit: "개", low_stock_threshold: 1 };
  const created = await apiCall(() =>
    apiClient.POST("/api/v1/consumables", {
      params: { header: { "Idempotency-Key": requestKey.of(body) } },
      body,
    }),
  );
  return created.id;
}

export function ConsumableField({
  prefix,
  value,
  onChange,
}: {
  prefix: "lk" | "ord";
  value: PickedConsumable;
  onChange: (next: PickedConsumable) => void;
}) {
  const { data } = useQuery(consumablesOptions);
  const inUse = byName((data?.items ?? []).filter((item) => item.status === "active"));
  return (
    <>
      <Field label="소모품" htmlFor={`${prefix}-con`}>
        <select
          id={`${prefix}-con`}
          required
          value={value.id}
          onChange={(e) => onChange({ ...value, id: e.target.value })}
          className="sb-input"
        >
          <option value="">골라 주세요</option>
          {inUse.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
          <option value={NEW}>목록에 없어요, 새로 적기</option>
        </select>
      </Field>
      {value.id === NEW && (
        <Field label="새 소모품 이름" htmlFor={`${prefix}-new`}>
          <input
            id={`${prefix}-new`}
            required
            maxLength={120}
            value={value.newName}
            onChange={(e) => onChange({ ...value, newName: e.target.value })}
            placeholder="정수기 필터"
            className="sb-input"
          />
        </Field>
      )}
    </>
  );
}
