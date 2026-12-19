import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import { useState, type FormEvent, useEffect } from "react";
import { type components } from "@sallimbook/api-client";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { todaySeoul, formatDateKo } from "../../shared/format";
import { invalidateHomecare } from "../../shared/invalidations";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { Plus, Wrench, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { BottomSheet } from "../../shared/BottomSheet";

export function DueReplacementsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [linkOpen, setLinkOpen] = useState(false);
  const [editingLink, setEditingLink] = useState<
    components["schemas"]["HomecareStatusItem"] | null
  >(null);

  const statusQuery = useQuery({
    queryKey: ["homecare", "status"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/homecare/status", {
            params: { query: { cursor, limit: 100 } },
          }),
        ),
      ),
  });

  const replaceMutation = useWriteMutation({
    mutationFn: async (item: components["schemas"]["HomecareStatusItem"]) =>
      apiCall(() =>
        apiClient.POST("/api/v1/appliance-consumables/{link_id}/replacements", {
          params: {
            path: { link_id: item.id },
            header: {
              "If-Match": `"${item.stock_version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            replaced_on: todaySeoul(),
            quantity: item.quantity_per_replacement ?? 1,
            link_version: item.version,
            clear_next_check_override: true,
          },
        }),
      ),
    onSuccess: (created, item) => {
      void invalidateHomecare(qc);
      const replacementId = created.replacement_id;
      if (!replacementId) {
        toast({ message: "교체는 저장됐지만 되돌리기 정보를 확인할 수 없어요.", tone: "error" });
        return;
      }
      toast({
        message: `${item.appliance_name} · ${item.consumable_name} 교체 완료!`,
        durationMs: 5500,
        actionLabel: "되돌리기",
        onAction: async () => {
          try {
            await apiCall(() =>
              apiClient.POST(
                "/api/v1/appliance-consumables/{link_id}/replacements/{replacement_id}/cancel",
                {
                  params: {
                    path: { link_id: item.id, replacement_id: replacementId },
                    header: {
                      "If-Match": `"${created.stock_version}"`,
                      "Idempotency-Key": newIdempotencyKey(),
                    },
                  },
                  body: {
                    occurred_on: todaySeoul(),
                    reason: "방금 기록한 교체 되돌리기",
                  },
                },
              ),
            );
            void invalidateHomecare(qc);
            toast("교체 기록을 되돌렸어요.");
          } catch (err) {
            toast({ message: errorMessageKo(err), tone: "error" });
          }
        },
      });
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (statusQuery.isLoading) return <PageSkeleton />;
  if (statusQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(statusQuery.error)}
        onRetry={() => void statusQuery.refetch()}
      />
    );
  }

  const items = statusQuery.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setLinkOpen(true)}
          className="sb-btn-primary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />
          교체 주기 연결
        </button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Wrench className="h-6 w-6" />}
          title="연결된 가전 교체 주기가 없어요"
          description="가전과 소모품을 연결해 두면 교체 시기에 맞춰 원탭으로 관리할 수 있어요."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {items.map((item) => (
            <article key={item.id} className="sb-card p-4 flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.replacement_due && <Badge tone="danger">교체 필요</Badge>}
                    {item.low_stock && <Badge tone="warning">재고 부족</Badge>}
                    {!item.replacement_due && !item.low_stock && (
                      <Badge tone="positive">여유</Badge>
                    )}
                    {item.appliance_location && (
                      <Badge tone="neutral">{item.appliance_location}</Badge>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingLink(item)}
                    aria-label={`${item.appliance_name} 교체 주기 수정`}
                    className="shrink-0 rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </div>
                <h3 className="mt-2 text-base font-bold text-[var(--text)]">
                  {item.appliance_name} · {item.consumable_name}
                </h3>
                <p className="mt-1 text-xs text-[var(--text-muted)] tabular-nums">
                  다음 교체 {item.next_check_on ? formatDateKo(item.next_check_on) : "미지정"} ·
                  남은 재고 {item.stock_quantity}
                  {item.unit}
                </p>
              </div>

              <button
                type="button"
                disabled={
                  replaceMutation.disabled ||
                  item.stock_quantity < (item.quantity_per_replacement ?? 1)
                }
                onClick={() => replaceMutation.mutate(item)}
                className="sb-btn-primary !min-h-10 w-full text-xs"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {item.stock_quantity < (item.quantity_per_replacement ?? 1)
                  ? "재고 입고 후 교체 가능"
                  : "지금 교체 완료"}
              </button>
            </article>
          ))}
        </div>
      )}

      <LinkApplianceConsumableSheet
        open={linkOpen}
        onClose={() => setLinkOpen(false)}
        onCreated={() => {
          setLinkOpen(false);
          void invalidateHomecare(qc);
        }}
      />

      <EditLinkSheet
        item={editingLink}
        onClose={() => setEditingLink(null)}
        onSaved={() => {
          setEditingLink(null);
          void invalidateHomecare(qc);
        }}
      />
    </div>
  );
}

function LinkApplianceConsumableSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [applianceId, setApplianceId] = useState("");
  const [consumableId, setConsumableId] = useState("");
  const [intervalCount, setIntervalCount] = useState("6");
  const [intervalUnit, setIntervalUnit] = useState<"months" | "days" | "manual">("months");

  const appsQuery = useQuery({
    queryKey: ["homecare", "appliances"],
    enabled: open,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/appliances", {
            params: { query: { cursor, status: "active", limit: 100 } },
          }),
        ),
      ),
  });

  const consQuery = useQuery({
    queryKey: ["homecare", "consumables"],
    enabled: open,
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/consumables", {
            params: { query: { cursor, status: "active", limit: 100 } },
          }),
        ),
      ),
  });

  const resolvedApp = applianceId || appsQuery.data?.items[0]?.id || "";
  const resolvedCon = consumableId || consQuery.data?.items[0]?.id || "";

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/appliance-consumables", {
          body: {
            appliance_id: resolvedApp,
            consumable_id: resolvedCon,
            interval_count: intervalUnit === "manual" ? null : Number(intervalCount) || 6,
            interval_unit: intervalUnit,
            quantity_per_replacement: 1,
            active: true,
          },
        }),
      ),
    onSuccess: () => {
      toast("교체 주기를 연결했어요.");
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="가전·소모품 교체 주기 연결">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="lk-app" className="text-xs font-semibold text-[var(--text-secondary)]">
            가전 선택
          </label>
          <select
            id="lk-app"
            value={resolvedApp}
            onChange={(e) => setApplianceId(e.target.value)}
            className="sb-input"
          >
            {(appsQuery.data?.items ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label htmlFor="lk-con" className="text-xs font-semibold text-[var(--text-secondary)]">
            소모품 선택
          </label>
          <select
            id="lk-con"
            value={resolvedCon}
            onChange={(e) => setConsumableId(e.target.value)}
            className="sb-input"
          >
            {(consQuery.data?.items ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="lk-cnt" className="text-xs font-semibold text-[var(--text-secondary)]">
              교체 주기 숫자
            </label>
            <input
              id="lk-cnt"
              type="number"
              min={1}
              max={intervalUnit === "months" ? 120 : 3650}
              disabled={intervalUnit === "manual"}
              value={intervalUnit === "manual" ? "" : intervalCount}
              onChange={(e) => setIntervalCount(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="lk-unit" className="text-xs font-semibold text-[var(--text-secondary)]">
              단위
            </label>
            <select
              id="lk-unit"
              value={intervalUnit}
              onChange={(e) => setIntervalUnit(e.target.value as "months" | "days" | "manual")}
              className="sb-input"
            >
              <option value="months">개월</option>
              <option value="days">일</option>
              <option value="manual">수동</option>
            </select>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button
            type="submit"
            disabled={mutation.disabled || !resolvedApp || !resolvedCon}
            className="sb-btn-primary"
          >
            {mutation.isPending ? "연결 중..." : "연결 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditLinkSheet({
  item,
  onClose,
  onSaved,
}: {
  item: components["schemas"]["HomecareStatusItem"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [intervalCount, setIntervalCount] = useState("6");
  const [intervalUnit, setIntervalUnit] = useState<"months" | "days" | "manual">("months");
  const [qty, setQty] = useState("1");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!item) return;
    setIntervalCount(String(item.interval_count ?? 6));
    setIntervalUnit(item.interval_unit);
    setQty(String(item.quantity_per_replacement ?? 1));
    setConfirmDelete(false);
  }, [item]);

  const saveMutation = useWriteMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing link");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/appliance-consumables/{link_id}", {
          params: {
            path: { link_id: item.id },
            header: { "If-Match": `"${item.version}"` },
          },
          body: {
            interval_count: intervalUnit === "manual" ? null : Number(intervalCount) || 6,
            interval_unit: intervalUnit,
            quantity_per_replacement: Math.max(1, Number(qty) || 1),
          },
        }),
      );
    },
    onSuccess: () => {
      toast("교체 주기를 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing link");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/appliance-consumables/{link_id}", {
          params: {
            path: { link_id: item.id },
            header: { "If-Match": `"${item.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("교체 주기 연결을 삭제했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!item) return null;

  return (
    <BottomSheet
      open={Boolean(item)}
      onClose={onClose}
      title="교체 주기 수정"
      subtitle={`${item.appliance_name} · ${item.consumable_name}`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-3 gap-2.5">
          <div className="space-y-1">
            <label htmlFor="elk-cnt" className="text-xs font-semibold text-[var(--text-secondary)]">
              주기 숫자
            </label>
            <input
              id="elk-cnt"
              type="number"
              min={1}
              max={intervalUnit === "months" ? 120 : 3650}
              disabled={intervalUnit === "manual"}
              value={intervalUnit === "manual" ? "" : intervalCount}
              onChange={(e) => setIntervalCount(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="elk-unit"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              단위
            </label>
            <select
              id="elk-unit"
              value={intervalUnit}
              onChange={(e) => setIntervalUnit(e.target.value as "months" | "days" | "manual")}
              className="sb-input"
            >
              <option value="months">개월</option>
              <option value="days">일</option>
              <option value="manual">수동</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="elk-qty" className="text-xs font-semibold text-[var(--text-secondary)]">
              1회 수량
            </label>
            <input
              id="elk-qty"
              type="number"
              min={1}
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.disabled}
              onClick={() => deleteMutation.mutate()}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              정말 삭제
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> 삭제
            </button>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={saveMutation.disabled} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
