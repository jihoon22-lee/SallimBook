import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../platform/api";
import { todaySeoul, formatKrw } from "./format";
import { invalidateFinancial } from "./invalidations";
import { allPages } from "./pages";
import { ErrorBanner } from "./Skeleton";
import { useToast } from "./ToastProvider";
import { useWriteMutation } from "./useWriteMutation";

type Input = components["schemas"]["PaymentSwitchInput"];
type Method = Pick<Input, "source_kind" | "source_id">;
type Link = components["schemas"]["PaymentLinksResponse"];
type SwitchRow = components["schemas"]["PlanPaymentSwitchRow"];
type Payment = { account_id?: string | null; card_id?: string | null };

export function paymentSelection(method: Payment) {
  return method.account_id
    ? "account:" + method.account_id
    : method.card_id
      ? "card:" + method.card_id
      : "";
}
export function paymentFields(value: string) {
  return {
    account_id: value.startsWith("account:") ? value.slice(8) : null,
    card_id: value.startsWith("card:") ? value.slice(5) : null,
  };
}

export function PaymentMethodSelect({
  value,
  onChange,
  enabled = true,
  accountOnly = false,
  exclude = "",
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  enabled?: boolean;
  accountOnly?: boolean;
  exclude?: string;
  label?: string;
}) {
  const accounts = useQuery({
    queryKey: ["accounts"],
    enabled,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/accounts", {
            params: { query: { cursor, status: "active", limit: 200 } },
          }),
        ),
      ),
  });
  const cards = useQuery({
    queryKey: ["cards"],
    enabled: enabled && !accountOnly,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/cards", {
            params: { query: { cursor, status: "active", limit: 100 } },
          }),
        ),
      ),
  });
  const options = [
    ...(accounts.data?.items ?? []).map((row) => ({
      value: "account:" + row.id,
      name: "계좌 · " + row.asset.name + " (" + row.institution_name + ")",
    })),
    ...(accountOnly
      ? []
      : (cards.data?.items ?? []).map((row) => ({
          value: "card:" + row.id,
          name: "카드 · " + (row.alias || row.product_name) + " (" + row.issuer_name + ")",
        }))),
  ].filter((item) => item.value !== exclude);
  const error = accounts.error ?? (accountOnly ? null : cards.error);
  return (
    <div className="space-y-1">
      <label className="block text-xs font-semibold text-[var(--text-secondary)]">
        {label ?? (accountOnly ? "결제계좌" : "결제수단")}
        <select
          className="sb-input mt-1"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">선택 안 함</option>
          {value && !options.some((o) => o.value === value) && (
            <option value={value}>기존 결제수단 유지</option>
          )}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <ErrorBanner
          message={errorMessageKo(error)}
          onRetry={() => {
            void accounts.refetch();
            if (!accountOnly) void cards.refetch();
          }}
        />
      )}
    </div>
  );
}

export function PaymentSwitchPanel({
  source,
  disabled,
  onArchive,
}: {
  source: Method;
  disabled: boolean;
  onArchive: (links: Link) => void;
}) {
  const today = todaySeoul();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [target, setTarget] = useState("");
  const [effective, setEffective] = useState(today);
  const id = source.source_id;
  const kind = source.source_kind;
  const links = useQuery({
    queryKey: ["payment-links", kind, id, today],
    staleTime: 0,
    queryFn: () => {
      const params = { path: { resource_id: id }, query: { as_of_date: today, limit: 200 } };
      return apiCall(() =>
        kind === "account"
          ? apiClient.GET("/api/v1/accounts/{resource_id}/payment-links", { params })
          : apiClient.GET("/api/v1/cards/{resource_id}/payment-links", { params }),
      );
    },
  });
  const plans = useQuery({
    queryKey: ["expense-plans", kind, id, today],
    staleTime: 0,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/expense-plans", {
            params: {
              query: {
                cursor,
                limit: 200,
                ...(kind === "card" ? { card_id: id } : { account_id: id }),
              },
            },
          }),
        ),
      ),
  });
  const linked = (plans.data?.items ?? []).flatMap((plan) => {
    const period = plan.versions.find(
      (row) =>
        (!row.effective_until || row.effective_until > today) &&
        (kind === "card" ? row.card_id : row.account_id) === id,
    );
    return period ? [period] : [];
  });
  const selection = paymentFields(target);
  const input: Input = {
    ...source,
    effective_on: effective,
    target_kind: selection.account_id ? "account" : "card",
    target_id: selection.account_id ?? selection.card_id ?? "",
  };
  const preview = useQuery({
    queryKey: ["switch-preview", input],
    enabled: !!target && effective >= today,
    retry: false,
    staleTime: 0,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.POST("/api/v1/expense-plan-payment-switch/preview", {
            params: { query: { cursor, limit: 200 } },
            body: input,
          }),
        ),
      ),
  });
  const apply = useWriteMutation({
    mutationFn: (row: SwitchRow) =>
      apiCall(() =>
        apiClient.POST("/api/v1/expense-plan-payment-switch/{plan_id}", {
          params: {
            path: { plan_id: row.id },
            header: { "If-Match": `"${row.version}"`, "Idempotency-Key": newIdempotencyKey() },
          },
          body: {
            ...input,
            preview_digest: row.preview_digest,
            reason: "사용 종료 전 결제수단 변경",
          },
        }),
      ),
    onSuccess: async () => {
      toast("선택한 계획의 결제수단을 변경했어요.");
      await invalidateFinancial(qc, [
        ["expense-plans"],
        ["expense-calendar"],
        ["payment-links"],
        ["switch-preview"],
        ["insurance", "summary"],
      ]);
    },
    onError: (err) => {
      toast({ message: errorMessageKo(err), tone: "error" });
      void preview.refetch();
      void links.refetch();
    },
  });
  const usage = links.data;
  const error = links.error ?? plans.error;
  if (error)
    return (
      <ErrorBanner
        message={errorMessageKo(error)}
        onRetry={() => {
          void links.refetch();
          void plans.refetch();
        }}
      />
    );
  if (!usage || plans.isPending) return <p role="status">연결된 납부 내역을 확인하고 있어요.</p>;
  const busy = disabled || apply.disabled || links.isFetching || plans.isFetching;
  return (
    <section className="sb-card-subtle space-y-3 p-4 text-sm">
      <h3 className="font-bold">사용 종료 전 확인 · {usage.as_of_date}</h3>
      <p>
        지출 계획 {usage.plan_count}건 · 미납 일정 {usage.obligations.total_count}건 · 연결 카드{" "}
        {usage.active_card_count}장
      </p>
      {linked.length > 0 && (
        <>
          <ul className="max-h-36 overflow-y-auto text-xs">
            {linked.map((period) => (
              <li key={period.id} className="py-1">
                {period.title} · {formatKrw(period.expected_amount_krw)} · {period.effective_from}
                부터
              </li>
            ))}
          </ul>
          <PaymentMethodSelect
            label="변경할 결제수단"
            value={target}
            onChange={setTarget}
            exclude={kind + ":" + id}
          />
          {!!target && (
            <label className="block text-xs">
              변경 적용일
              <input
                className="sb-input mt-1"
                type="date"
                min={today}
                value={effective}
                onChange={(e) => setEffective(e.target.value)}
              />
            </label>
          )}
          {target && effective >= today && (
            <div className="space-y-2">
              <strong>결제수단 변경 미리보기</strong>
              {preview.isError ? (
                <ErrorBanner
                  message={errorMessageKo(preview.error)}
                  onRetry={() => void preview.refetch()}
                />
              ) : preview.isPending ? (
                <p>대상 확인 중…</p>
              ) : !preview.data.items.length ? (
                <p>적용일 이후에 변경할 계획이 없어요.</p>
              ) : (
                preview.data.items.map((row) => (
                  <div key={row.id} className="space-y-1 border-t border-[var(--border)] pt-2">
                    <p className="font-semibold">{row.title}</p>
                    <p className="text-xs">
                      변경 예정 {row.periods.length}개 기간 · 납부 일정{" "}
                      {row.update_occurrence_count}건
                    </p>
                    <p className="text-xs">
                      유지할 일정 · 과거 {row.preserved_past_count}건 · 납부 완료{" "}
                      {row.preserved_paid_count}건 · 직접 수정 {row.preserved_manual_count}건
                    </p>
                    {row.blocked_reason ? (
                      <p className="text-xs">최초 적용일 다음 날부터 변경할 수 있어요.</p>
                    ) : (
                      <button
                        type="button"
                        disabled={busy || preview.isFetching}
                        className="sb-btn-secondary text-xs"
                        onClick={() => apply.mutate(row)}
                      >
                        {row.title} 변경 적용
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </>
      )}
      {usage.active_card_count > 0 && (
        <p className="text-xs">
          연결된 카드는 카드 수정 화면에서 결제계좌를 변경해 주세요. 카드로 납부하는 계획은 해당
          카드에서 관리해요.
        </p>
      )}
      {usage.requires_confirmation && (
        <p className="text-xs text-[var(--text-secondary)]">
          사용을 종료해도 남은 연결은 자동으로 변경되지 않아요.
        </p>
      )}
      <button
        type="button"
        className="sb-btn-danger text-xs"
        disabled={busy}
        onClick={() => onArchive(usage)}
      >
        {usage.requires_confirmation ? "남은 연결 확인 후 사용 종료" : "사용 종료 확인"}
      </button>
    </section>
  );
}
