import { useState } from "react";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { currentMonthSeoul, sanitizeKrwInput } from "../../shared/format";
import { useToast } from "../../shared/ToastProvider";
import { ConfirmButton, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { MemberSelect, useEarners } from "./MemberSelect";
import { AWARD_KO } from "./moneyLabels";

export type Bonus = components["schemas"]["BonusResponse"];
type AwardKind = Bonus["award_kind"];

/** Adds an award, or edits one. An open edit keeps its version, so a later change ends in a 409. */
export function BonusSheet({
  bonus: opened,
  defaultMemberId,
  onClose,
  onSaved,
}: {
  bonus?: Bonus;
  defaultMemberId: string;
  onClose: () => void;
  onSaved: (recordId: string) => void;
}) {
  const { toast } = useToast();
  const { resolve } = useEarners(defaultMemberId);
  const [bonus] = useState(opened);
  const [memberId, setMemberId] = useState(bonus?.member_id ?? "");
  const [year, setYear] = useState(() =>
    String(bonus?.performance_year ?? currentMonthSeoul().slice(0, 4)),
  );
  const [awardKind, setAwardKind] = useState<AwardKind>(bonus?.award_kind ?? "opi");
  const [paymentMonth, setPaymentMonth] = useState(bonus?.payment_month ?? "");
  const [netCash, setNetCash] = useState(bonus?.net_cash_krw ?? "");
  const [gross, setGross] = useState(bonus?.gross_krw ?? "");
  const [grant, setGrant] = useState(bonus?.stock_grant_value_krw ?? "");
  const [rate, setRate] = useState(bonus?.payout_rate_percent ?? "");
  const [received, setReceived] = useState(bonus?.received ?? false);
  const [note, setNote] = useState(bonus?.note ?? "");

  const mutation = useWriteMutation({
    mutationFn: (active: boolean) => {
      const terms = {
        member_id: resolve(memberId),
        performance_year: Number(year),
        award_kind: awardKind,
        payment_month: paymentMonth || null,
        net_cash_krw: sanitizeKrwInput(netCash) || null,
        gross_krw: sanitizeKrwInput(gross) || null,
        stock_grant_value_krw: sanitizeKrwInput(grant) || null,
        payout_rate_percent: rate.trim() || null,
        received,
        active,
        note: note.trim() || null,
      };
      if (!bonus)
        return apiCall(() =>
          apiClient.POST("/api/v1/income-planning/bonuses", {
            params: { header: { "Idempotency-Key": newIdempotencyKey() } },
            body: terms,
          }),
        );
      return apiCall(() =>
        apiClient.PUT("/api/v1/income-planning/bonuses/{record_id}", {
          params: {
            path: { record_id: bonus.id },
            header: { "If-Match": `"${bonus.version}"`, "Idempotency-Key": newIdempotencyKey() },
          },
          body: { ...terms, reason: active ? "상여 정보 수정" : "상여 기록 삭제" },
        }),
      );
    },
    onSuccess: ({ id }, active) => {
      toast(
        !active ? "상여를 지웠어요." : bonus ? "상여를 고쳤어요." : "상여·성과급을 추가했어요.",
      );
      onSaved(id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={bonus ? "상여·성과급 수정" : "상여·성과급 추가"}
      footer={
        <SheetFooter
          formId="bonus"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="bonus"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(true);
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="성과 연도" htmlFor="bn-year">
            <input
              id="bn-year"
              type="number"
              inputMode="numeric"
              required
              min={2000}
              max={2099}
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="sb-input tabular-nums"
            />
          </Field>
          <Field label="구분" htmlFor="bn-kind">
            <select
              id="bn-kind"
              value={awardKind}
              onChange={(e) => setAwardKind(e.target.value as AwardKind)}
              className="sb-input"
            >
              {Object.entries(AWARD_KO).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="통장에 들어온 금액" htmlFor="bn-net" optional={!received}>
          <MoneyInput id="bn-net" required={received} value={netCash} onChange={setNetCash} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="받는 달" htmlFor="bn-pm" optional={!received}>
            <input
              id="bn-pm"
              type="month"
              required={received}
              value={paymentMonth}
              onChange={(e) => setPaymentMonth(e.target.value)}
              className="sb-input"
            />
          </Field>
          <MemberSelect id="bn-who" value={resolve(memberId)} onChange={setMemberId} />
        </div>
        <div>
          <label className="sb-check">
            <input
              type="checkbox"
              checked={received}
              onChange={(e) => setReceived(e.target.checked)}
            />
            받았어요
          </label>
          <p className="sb-hint !mt-0">
            받았다고 적으면 통장에 들어온 금액만 그달 수입에 더해요. 주식은 더하지 않아요.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="세전 금액" htmlFor="bn-gross" optional>
            <MoneyInput id="bn-gross" value={gross} onChange={setGross} />
          </Field>
          <Field label="지급률" htmlFor="bn-rate" optional>
            <div className="relative">
              <input
                id="bn-rate"
                inputMode="decimal"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                placeholder="37.5"
                className="sb-input pr-9 text-right tabular-nums"
              />
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[var(--text-muted)]"
              >
                %
              </span>
            </div>
          </Field>
        </div>
        <Field label="주식으로 받은 금액" htmlFor="bn-grant" optional>
          <MoneyInput id="bn-grant" value={grant} onChange={setGrant} />
        </Field>
        <Field label="메모" htmlFor="bn-note" optional>
          <input
            id="bn-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </Field>
      </form>
      {bonus && (
        <div className="mt-3 border-t border-[var(--border)] pt-2">
          <ConfirmButton
            label="삭제"
            confirmLabel="정말 삭제"
            pendingLabel="삭제 중..."
            pending={mutation.isPending}
            disabled={mutation.disabled}
            onConfirm={() => mutation.mutate(false)}
          />
        </div>
      )}
    </BottomSheet>
  );
}
