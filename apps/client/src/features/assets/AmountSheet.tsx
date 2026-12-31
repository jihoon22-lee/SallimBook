import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  apiCall,
  apiClient,
  errorMessageKo,
  newIdempotencyKey,
  toApiError,
} from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { currentMonthSeoul, formatKrw, formatMonthShortKo } from "../../shared/format";
import { ownedKrw } from "../../shared/household";
import { invalidateFinancial } from "../../shared/invalidations";
import type { Holding } from "../../shared/overviewQuery";
import { assetMonthOptions } from "../../shared/queries";
import { ErrorBanner } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { formatShare } from "./holdings";

type MonthRecord = components["schemas"]["MonthResponse"] | null;

/** What someone entered for this month. An amount only carried over is not an entry yet. */
function enteredAmount(record: MonthRecord | undefined, assetId: string): string | null {
  const row = record?.values.find((value) => value.asset_id === assetId);
  return row?.verification_state === "verified" ? row.input_amount_krw : null;
}

/** Someone wrote to the month after it was loaded, or created it in between. */
function isOutdated(error: unknown): boolean {
  const { status, code } = toApiError(error);
  return status === 409 || code === "VERSION_REQUIRED";
}

/**
 * This month's amount for one item. Mounted per item, so `seen` stays the amount the editor
 * started from and a change by the other person is shown instead of overwritten.
 */
export function AmountSheet({ item, onClose }: { item: Holding; onClose: () => void }) {
  // The month the sheet was opened in, also when it is saved after midnight.
  const [month] = useState(() => currentMonthSeoul());
  const monthName = formatMonthShortKo(month);
  const qc = useQueryClient();
  const { toast } = useToast();
  const record = useQuery(assetMonthOptions(month));
  const [raw, setRaw] = useState(item.input_amount_krw ?? "");
  const [seen, setSeen] = useState(item.basis_month === month ? item.input_amount_krw : null);

  const entered = record.data === undefined ? seen : enteredAmount(record.data, item.asset_id);
  const changedMeanwhile = entered !== seen && entered !== raw;

  const put = (base: MonthRecord) =>
    apiCall(() =>
      apiClient.PUT("/api/v1/asset-months/{month}/batch-values", {
        params: {
          path: { month },
          header: {
            ...(base ? { "If-Match": `"${base.version}"` } : {}),
            "Idempotency-Key": newIdempotencyKey(),
          },
        },
        body: {
          revision_id: base?.revision_id,
          items: [{ asset_id: item.asset_id, input_amount_krw: raw, verify_carried: false }],
          confirm: false,
        },
      }),
    );

  const save = useWriteMutation({
    mutationFn: async () => {
      const base =
        record.data === undefined ? await qc.fetchQuery(assetMonthOptions(month)) : record.data;
      try {
        return await put(base);
      } catch (err) {
        if (!isOutdated(err)) throw err;
        const latest = await qc.fetchQuery({ ...assetMonthOptions(month), staleTime: 0 });
        // Another item of the month changed: this one is still what the editor started from.
        if (enteredAmount(latest, item.asset_id) !== entered) throw err;
        return put(latest);
      }
    },
    onSuccess: () => {
      void invalidateFinancial(qc, [["asset-month"]]);
      toast(`${item.name} ${monthName} 금액을 저장했어요.`);
      onClose();
    },
    onError: (err) => {
      const latest = qc.getQueryData(assetMonthOptions(month).queryKey);
      // The sheet itself says what this item changed to.
      if (isOutdated(err) && enteredAmount(latest, item.asset_id) !== entered) return;
      toast({ message: errorMessageKo(err), tone: "error" });
    },
  });

  const closed = record.data?.state === "confirmed";
  const partial = item.amount_basis === "whole" && item.household_share !== "1";

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={item.name}
      footer={
        <SheetFooter
          formId="amount-form"
          submitLabel={closed ? "마감 열고 저장" : changedMeanwhile ? "내 금액으로 저장" : "저장"}
          pending={save.isPending}
          disabled={save.disabled || raw === "" || record.isPending}
        />
      }
    >
      <form
        id="amount-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (raw === "" || save.disabled) return;
          setSeen(entered);
          save.mutate();
        }}
      >
        <Field
          label={partial ? `${monthName} 전체 평가액` : `${monthName} 금액`}
          htmlFor="amount-krw"
          hint={
            partial && raw
              ? `우리 지분 ${formatShare(item.household_share)}는 ${formatKrw(
                  ownedKrw(raw, item.amount_basis, item.household_share).toString(),
                )}이에요.`
              : item.basis_month && item.basis_month !== month
                ? `${formatMonthShortKo(item.basis_month)}에 적은 금액이에요. 같으면 그대로 저장하세요.`
                : undefined
          }
        >
          <MoneyInput id="amount-krw" value={raw} onChange={setRaw} focusOnMount required />
        </Field>
      </form>
      {closed && (
        <p className="mt-3 text-[var(--text-secondary)]">
          {monthName}은 마감한 달이에요. 저장하면 마감이 열려요.
        </p>
      )}
      {changedMeanwhile && (
        <p className="mt-3 text-[var(--warning)]" role="status">
          그사이 {entered === null ? "금액이 지워졌어요." : `${formatKrw(entered)}으로 바뀌었어요.`}
        </p>
      )}
      {record.isError && (
        <div className="mt-3">
          <ErrorBanner
            message={errorMessageKo(record.error)}
            onRetry={() => void record.refetch()}
          />
        </div>
      )}
    </BottomSheet>
  );
}
