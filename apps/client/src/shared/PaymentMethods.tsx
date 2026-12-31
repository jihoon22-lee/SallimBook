import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../platform/api";
import { todaySeoul } from "./format";
import { invalidateFinancial } from "./invalidations";
import { allPages } from "./pages";
import { accountsOptions, cardsOptions } from "./queries";
import { ErrorBanner } from "./Skeleton";
import { useToast } from "./ToastProvider";
import { Amount, Field, Row, Rows } from "./ui";
import { useWriteMutation } from "./useWriteMutation";

type Input = components["schemas"]["PaymentSwitchInput"];
type Method = Pick<Input, "source_kind" | "source_id">;
type Links = components["schemas"]["PaymentLinksResponse"];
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

/** Name and address of the account or card something is paid with. */
export function usePaidWith() {
  const accounts = useQuery(accountsOptions).data?.items;
  const cards = useQuery(cardsOptions).data?.items;
  return ({ account_id, card_id }: Payment): { name: string; to: string } | null => {
    if (account_id && accounts) {
      const account = accounts.find((item) => item.id === account_id);
      return {
        name: account?.asset.name ?? "종료한 계좌",
        to: `/assets?focus=${account_id}`,
      };
    }
    if (card_id && cards) {
      const card = cards.find((item) => item.id === card_id);
      return {
        name: card ? card.alias || card.product_name : "종료한 카드",
        to: `/living?tab=cards&focus=${card_id}`,
      };
    }
    return null;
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
  const id = useId();
  const accounts = useQuery({ ...accountsOptions, enabled });
  const cards = useQuery({ ...cardsOptions, enabled: enabled && !accountOnly });
  const groups = [
    {
      label: "계좌",
      options: (accounts.data?.items ?? []).map((row) => ({
        value: "account:" + row.id,
        name: `${row.asset.name} (${row.institution_name})`,
      })),
    },
    {
      label: "카드",
      options: accountOnly
        ? []
        : (cards.data?.items ?? []).map((row) => ({
            value: "card:" + row.id,
            name: `${row.alias || row.product_name} (${row.issuer_name})`,
          })),
    },
  ]
    .map((group) => ({ ...group, options: group.options.filter((o) => o.value !== exclude) }))
    .filter((group) => group.options.length > 0);
  const known = groups.some((group) => group.options.some((o) => o.value === value));
  const error = accounts.error ?? (accountOnly ? null : cards.error);
  return (
    <Field label={label ?? (accountOnly ? "결제계좌" : "결제수단")} htmlFor={id}>
      <select
        id={id}
        className="sb-input"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">정하지 않음</option>
        {value && !known && <option value={value}>지금 결제수단 그대로</option>}
        {groups.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.name}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {error && (
        <ErrorBanner
          message={errorMessageKo(error)}
          onRetry={() => {
            void accounts.refetch();
            if (!accountOnly) void cards.refetch();
          }}
        />
      )}
    </Field>
  );
}

/** Before an account or card is closed: what is still paid with it, and moving that elsewhere. */
export function PaymentSwitchPanel({
  source,
  disabled,
  onArchive,
}: {
  source: Method;
  disabled: boolean;
  onArchive: (links: Links) => void;
}) {
  const today = todaySeoul();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [target, setTarget] = useState("");
  const [effective, setEffective] = useState(today);
  const dateId = useId();
  const id = source.source_id;
  const kind = source.source_kind;
  const noun = kind === "card" ? "카드" : "계좌";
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
    onSuccess: async (_res, row) => {
      toast(`${row.title}의 결제수단을 바꿨어요.`);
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
  if (!usage || plans.isPending)
    return (
      <p role="status" className="py-3 text-[var(--text-muted)]">
        이 {noun}를 쓰는 지출을 찾고 있어요.
      </p>
    );
  const busy = disabled || apply.disabled || links.isFetching || plans.isFetching;
  return (
    <section className="space-y-3 pt-2">
      <h3 className="font-semibold text-[var(--text)]">
        {linked.length > 0
          ? `이 ${noun}로 내는 지출이 ${linked.length}건 있어요`
          : `이 ${noun}로 내는 지출은 없어요`}
      </h3>
      {linked.length > 0 && (
        <>
          <Rows label={`이 ${noun}로 내는 지출`}>
            {linked.map((period) => (
              <Row
                key={period.id}
                title={period.title}
                amount={<Amount krw={period.expected_amount_krw} empty="금액 미정" />}
              />
            ))}
          </Rows>
          <PaymentMethodSelect
            label="변경할 결제수단"
            value={target}
            onChange={setTarget}
            exclude={kind + ":" + id}
          />
          {!!target && (
            <Field label="언제부터 바꿀까요?" htmlFor={dateId}>
              <input
                id={dateId}
                className="sb-input"
                type="date"
                min={today}
                value={effective}
                onChange={(e) => setEffective(e.target.value)}
              />
            </Field>
          )}
          {!!target &&
            effective >= today &&
            (preview.isError ? (
              <ErrorBanner
                message={errorMessageKo(preview.error)}
                onRetry={() => void preview.refetch()}
              />
            ) : preview.isPending ? (
              <p role="status" className="text-[var(--text-muted)]">
                바꿀 지출을 찾고 있어요.
              </p>
            ) : preview.data.items.length === 0 ? (
              <p className="text-[var(--text-secondary)]">그날 이후에 바꿀 지출이 없어요.</p>
            ) : (
              <Rows label="결제수단을 바꿀 지출">
                {preview.data.items.map((row) => (
                  <Row
                    key={row.id}
                    title={row.title}
                    sub={switchNote(row)}
                    end={
                      !row.blocked_reason && (
                        <button
                          type="button"
                          aria-label={`${row.title} 변경 적용`}
                          disabled={busy || preview.isFetching}
                          className="sb-btn-secondary"
                          onClick={() => apply.mutate(row)}
                        >
                          변경 적용
                        </button>
                      )
                    }
                  />
                ))}
              </Rows>
            ))}
        </>
      )}
      {usage.active_card_count > 0 && (
        <p className="text-[var(--text-secondary)]">
          이 계좌에서 결제되는 카드가 {usage.active_card_count}장 있어요. 결제계좌는 카드 수정에서
          바꿀 수 있어요.
        </p>
      )}
      <p className="text-xs text-[var(--text-muted)]">
        {usage.requires_confirmation
          ? "바꾸지 않은 연결은 그대로 남아요. 지난 기록도 지워지지 않아요."
          : "지난 기록은 지워지지 않아요."}
      </p>
      <button
        type="button"
        className="sb-btn-danger w-full"
        disabled={busy}
        onClick={() => onArchive(usage)}
      >
        {usage.requires_confirmation ? "그대로 두고 사용 종료" : "사용 종료"}
      </button>
    </section>
  );
}

function switchNote(row: SwitchRow): string | undefined {
  if (row.blocked_reason) return "시작한 다음 날부터 바꿀 수 있어요.";
  const kept = row.preserved_past_count + row.preserved_paid_count + row.preserved_manual_count;
  return (
    [
      row.update_occurrence_count > 0 && `남은 납부 ${row.update_occurrence_count}건이 바뀌어요.`,
      kept > 0 && `지난 납부와 직접 고친 ${kept}건은 그대로예요.`,
    ]
      .filter(Boolean)
      .join(" ") || undefined
  );
}
