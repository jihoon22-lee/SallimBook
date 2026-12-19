import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { activeTerms } from "../../shared/household";
import { formatKrw, todaySeoul } from "../../shared/format";
import { invalidateInsurance } from "../../shared/invalidations";
import { allPages } from "../../shared/pages";
import { ErrorBanner } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { useWriteMutation } from "../../shared/useWriteMutation";

type Schema = components["schemas"];

export function PolicyAmounts({ item }: { item: Schema["PolicyMoney"] }) {
  return (
    <details className="text-xs text-[var(--text-secondary)]">
      <summary className="cursor-pointer font-semibold text-[var(--text)]">
        월 보험료 {formatKrw(item.monthly_premium_krw)} · 순수령액 {formatKrw(item.received_krw)}
      </summary>
      <div className="mt-2 space-y-1">
        <p>
          직접 입력한 누적 납입액 {formatKrw(item.paid_before_krw)}{" "}
          {item.paid_through && "(" + item.paid_through + "까지)"}
        </p>
        <p>
          연결된 계획에서 추정한 납입액 {formatKrw(item.paid_estimated_krw)} ·{" "}
          {item.estimated_months}개월
        </p>
        {!!item.unknown_months && <p>금액을 확인하지 못한 {item.unknown_months}개월이 있어요.</p>}
        <p>
          추정 포함 누적 납입액 {formatKrw(item.paid_total_krw)} · 회수율{" "}
          {item.recovery_percent == null ? "산정 불가" : item.recovery_percent + "%"}
        </p>
      </div>
    </details>
  );
}

export function PremiumLinks({ policy }: { policy: Schema["PolicyResponse"] }) {
  const [open, setOpen] = useState(false);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)} className="text-xs">
      <summary className="cursor-pointer font-semibold text-[var(--accent-text)]">
        보험료 지출 계획 연결
      </summary>
      {open && <LinkEditor policy={policy} />}
    </details>
  );
}

function LinkEditor({ policy }: { policy: Schema["PolicyResponse"] }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [rule, setRule] = useState("");
  const today = todaySeoul();
  const path = { policy_id: policy.id };
  const links = useQuery({
    queryKey: ["insurance", "premium-links", policy.id],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/insurance/policies/{policy_id}/premium-links", {
            params: { path, query: { cursor, limit: 100 } },
          }),
        ),
      ),
  });
  const plans = useQuery({
    queryKey: ["expense-plans"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/expense-plans", { params: { query: { cursor, limit: 200 } } }),
        ),
      ),
  });
  const save = useWriteMutation({
    mutationFn: (link: Schema["PremiumLinkResponse"] | null) =>
      link
        ? apiCall(() =>
            apiClient.PATCH("/api/v1/insurance/policies/{policy_id}/premium-links/{link_id}", {
              params: {
                path: { ...path, link_id: link.id },
                header: { "If-Match": `"${link.version}"` },
              },
              body: { active: !link.active },
            }),
          )
        : apiCall(() =>
            apiClient.POST("/api/v1/insurance/policies/{policy_id}/premium-links", {
              params: { path },
              body: { rule_id: rule },
            }),
          ),
    onSuccess: async () => {
      setRule("");
      toast("보험료 계획 연결을 저장했어요.");
      await invalidateInsurance(qc);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  if (links.isError || plans.isError)
    return (
      <ErrorBanner
        message={errorMessageKo(links.error ?? plans.error)}
        onRetry={() => {
          void links.refetch();
          void plans.refetch();
        }}
      />
    );
  if (!links.data || !plans.data) return <p role="status">계획을 불러오고 있어요.</p>;
  const linked = new Set(links.data.items.map((link) => link.rule_id));
  const choices = plans.data.items.flatMap((plan) => {
    if (linked.has(plan.id) || (plan.ended_on && plan.ended_on <= today)) return [];
    const v =
      activeTerms(plan.versions, today) ?? plan.versions.find((row) => row.effective_from > today);
    return v ? [{ id: plan.id, title: v.title, monthly: v.monthly_equivalent_krw }] : [];
  });
  return (
    <div className="mt-2 space-y-2">
      {links.data.items.map((link) => {
        const v = activeTerms(link.rule.versions, today) ?? link.rule.versions.at(-1);
        return (
          <div key={link.id} className="flex items-center justify-between gap-2">
            <Link to={"/living?tab=plans&focus=" + link.rule_id} className="min-w-0 break-all">
              {v?.title ?? "연결 계획"} · {link.active ? "연결됨" : "연결 해제됨"}
            </Link>
            <button
              type="button"
              className="sb-btn-ghost shrink-0 text-xs"
              disabled={save.disabled || (!link.active && policy.status !== "active")}
              onClick={() => save.mutate(link)}
            >
              {link.active ? "연결 해제" : "다시 연결"}
            </button>
          </div>
        );
      })}
      {policy.status === "active" && (
        <div className="flex items-end gap-1">
          <label className="min-w-0 flex-1">
            보험료로 납부하는 계획
            <select
              className="sb-input mt-1"
              value={rule}
              onChange={(e) => setRule(e.target.value)}
            >
              <option value="">계획 선택</option>
              {choices.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title} ·{" "}
                  {item.monthly == null ? "환산액 없음" : "월 " + formatKrw(item.monthly)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="sb-btn-secondary shrink-0"
            disabled={save.disabled || !rule}
            onClick={() => save.mutate(null)}
          >
            연결
          </button>
        </div>
      )}
      <p className="text-[var(--text-muted)]">
        이미 등록한{" "}
        <Link to="/living?tab=plans" className="underline">
          지출 계획
        </Link>
        을 연결해요. 연결을 해제해도 납부 기록은 유지됩니다.
      </p>
    </div>
  );
}
