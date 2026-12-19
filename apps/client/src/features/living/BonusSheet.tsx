import { type components } from "@sallimbook/api-client";
import { useToast } from "../../shared/ToastProvider";
import { useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { useMemo, useState, useEffect } from "react";
import { currentMonthSeoul, sanitizeKrwInput, formatKrwInputDisplay } from "../../shared/format";
import { useWriteMutation } from "../../shared/useWriteMutation";
import {
  ApiError,
  apiCall,
  apiClient,
  newIdempotencyKey,
  errorMessageKo,
} from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { Trash2 } from "lucide-react";

export function BonusSheet({
  target,
  defaultMemberId,
  onClose,
  onSaved,
}: {
  target: {
    mode: "create" | "edit";
    bonus?: components["schemas"]["BonusResponse"];
  } | null;
  defaultMemberId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const bonus = target?.bonus ?? null;

  const memberPeople = useMemo(
    () => (people ?? []).filter((p) => p.active && p.member_id),
    [people],
  );

  const seoulYear = Number(currentMonthSeoul().slice(0, 4)) || 2026;
  const [memberId, setMemberId] = useState(defaultMemberId);
  const [year, setYear] = useState(String(seoulYear));
  const [awardKind, setAwardKind] =
    useState<components["schemas"]["BonusInput"]["award_kind"]>("opi");
  const [paymentMonth, setPaymentMonth] = useState("");
  const [netCash, setNetCash] = useState("");
  const [gross, setGross] = useState("");
  const [grant, setGrant] = useState("");
  const [rate, setRate] = useState("");
  const [received, setReceived] = useState(false);
  const [note, setNote] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    if (!target) return;
    if (bonus) {
      setMemberId(bonus.member_id);
      setYear(String(bonus.performance_year));
      setAwardKind(bonus.award_kind);
      setPaymentMonth(bonus.payment_month ?? "");
      setNetCash(bonus.net_cash_krw ?? "");
      setGross(bonus.gross_krw ?? "");
      setGrant(bonus.stock_grant_value_krw ?? "");
      setRate(bonus.payout_rate_percent ?? "");
      setReceived(bonus.received);
      setNote(bonus.note ?? "");
    } else {
      setMemberId(defaultMemberId || "");
      setYear(String(seoulYear));
      setAwardKind("opi");
      setPaymentMonth("");
      setNetCash("");
      setGross("");
      setGrant("");
      setRate("");
      setReceived(false);
      setNote("");
    }
    setConfirmRemove(false);
  }, [target, bonus, defaultMemberId, seoulYear]);

  const resolvedMemberId = memberId || memberPeople[0]?.member_id || defaultMemberId;

  const mutation = useWriteMutation<unknown, unknown, boolean>({
    mutationFn: (active: boolean) => {
      const cleanNet = sanitizeKrwInput(netCash);
      const cleanGross = sanitizeKrwInput(gross);
      if (active && received && (!paymentMonth.trim() || !cleanNet)) {
        throw new ApiError(
          422,
          "VALIDATION_ERROR",
          "수령 완료로 기록할 때는 지급월과 실수령액을 모두 입력해 주세요.",
        );
      }
      const terms = {
        member_id: resolvedMemberId,
        performance_year: Number(year) || bonus?.performance_year || seoulYear,
        award_kind: awardKind,
        payment_month: paymentMonth.trim() || null,
        net_cash_krw: cleanNet || null,
        gross_krw: cleanGross || null,
        stock_grant_value_krw: sanitizeKrwInput(grant) || null,
        payout_rate_percent: rate.trim() || null,
        received,
        active,
        note: note.trim() || null,
      };
      if (bonus) {
        return apiCall(() =>
          apiClient.PUT("/api/v1/income-planning/bonuses/{record_id}", {
            params: {
              path: { record_id: bonus.id },
              header: {
                "If-Match": `"${bonus.version}"`,
                "Idempotency-Key": newIdempotencyKey(),
              },
            },
            body: {
              ...terms,
              reason: active ? "상여 정보 수정" : "상여 기록 삭제",
            },
          }),
        );
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/income-planning/bonuses", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: terms,
        }),
      );
    },
    onSuccess: (_res, active) => {
      toast(
        !active
          ? "상여 기록을 삭제했어요."
          : bonus
            ? "상여 정보를 수정했어요."
            : "상여·성과급을 등록했어요.",
      );
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={Boolean(target)}
      onClose={onClose}
      title={bonus ? "상여·성과급 수정" : "상여·성과급 추가"}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate(true);
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="bn-who" className="text-xs font-semibold text-[var(--text-secondary)]">
              구성원
            </label>
            <select
              id="bn-who"
              value={resolvedMemberId}
              onChange={(e) => setMemberId(e.target.value)}
              className="sb-input"
            >
              {memberPeople.map((p) => (
                <option key={p.id} value={p.member_id ?? p.id}>
                  {p.display_name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="bn-kind" className="text-xs font-semibold text-[var(--text-secondary)]">
              구분
            </label>
            <select
              id="bn-kind"
              value={awardKind}
              onChange={(e) =>
                setAwardKind(e.target.value as components["schemas"]["BonusInput"]["award_kind"])
              }
              className="sb-input"
            >
              <option value="opi">OPI (성과급)</option>
              <option value="tai_h1">TAI 상반기</option>
              <option value="tai_h2">TAI 하반기</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="bn-year" className="text-xs font-semibold text-[var(--text-secondary)]">
              성과 연도 *
            </label>
            <input
              id="bn-year"
              type="number"
              required
              min={2020}
              max={2099}
              value={year}
              onChange={(e) => setYear(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="bn-pm" className="text-xs font-semibold text-[var(--text-secondary)]">
              지급월 {received ? "*" : "(선택)"}
            </label>
            <input
              id="bn-pm"
              type="month"
              required={received}
              value={paymentMonth}
              onChange={(e) => setPaymentMonth(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="bn-net" className="text-xs font-semibold text-[var(--text-secondary)]">
              실수령액 (원) {received ? "*" : ""}
            </label>
            <input
              id="bn-net"
              inputMode="numeric"
              required={received}
              value={formatKrwInputDisplay(netCash)}
              onChange={(e) => setNetCash(sanitizeKrwInput(e.target.value))}
              placeholder="3,000,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="bn-gross"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              세전 금액 (선택)
            </label>
            <input
              id="bn-gross"
              inputMode="numeric"
              value={formatKrwInputDisplay(gross)}
              onChange={(e) => setGross(sanitizeKrwInput(e.target.value))}
              placeholder="4,000,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="bn-grant"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              주식 지급액 (원 · 선택)
            </label>
            <input
              id="bn-grant"
              inputMode="numeric"
              value={formatKrwInputDisplay(grant)}
              onChange={(event) => setGrant(sanitizeKrwInput(event.target.value))}
              className="sb-input text-right tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="bn-rate" className="text-xs font-semibold text-[var(--text-secondary)]">
              지급률 (% · 선택)
            </label>
            <input
              id="bn-rate"
              inputMode="decimal"
              value={rate}
              placeholder="37.5"
              onChange={(event) => setRate(event.target.value)}
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>
        <p className="text-xs text-[var(--text-muted)]">
          지급률은 소수 둘째 자리까지 입력할 수 있어요. 수령 완료 시 현금 실수령액만 실제 수입에
          반영해요.
        </p>

        <div className="space-y-1">
          <label htmlFor="bn-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="bn-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </div>

        <label className="flex items-center gap-2.5 rounded-xl bg-[var(--surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={received}
            onChange={(e) => setReceived(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]"
          />
          <span>수령 완료</span>
        </label>

        <div className="flex items-center justify-between gap-2 pt-2">
          {bonus ? (
            confirmRemove ? (
              <button
                type="button"
                disabled={mutation.disabled}
                onClick={() => mutation.mutate(false)}
                className="sb-btn-danger !min-h-9 !px-3 text-xs"
              >
                정말 삭제
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmRemove(true)}
                className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
              >
                <Trash2 className="h-3.5 w-3.5" /> 삭제
              </button>
            )
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
              {mutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
