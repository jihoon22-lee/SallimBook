import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import { useState } from "react";
import {
  addDaysIso,
  todaySeoul,
  formatKrw,
  sanitizeKrwInput,
  formatKrwInputDisplay,
} from "../../shared/format";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { invalidateHomecare } from "../../shared/invalidations";
import { type components } from "@sallimbook/api-client";
import { PageSkeleton, ErrorBanner, Badge } from "../../shared/Skeleton";
import { ShoppingCart, Plus, CheckCircle2, X } from "lucide-react";
import { BottomSheet } from "../../shared/BottomSheet";

export function OrdersTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [orderOpen, setOrderOpen] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  const through = addDaysIso(todaySeoul(), 90);
  const planQuery = useQuery({
    queryKey: ["homecare", "purchase-plan", through],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/homecare/purchase-plan", {
            params: { query: { cursor, through, limit: 100 } },
          }),
        ),
      ),
  });

  const ordersQuery = useQuery({
    queryKey: ["homecare", "orders"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/consumable-orders", { params: { query: { cursor, limit: 100 } } }),
        ),
      ),
  });

  const quickOrderMutation = useWriteMutation({
    mutationFn: ({ consumableId, qty }: { consumableId: string; qty: number }) =>
      apiCall(() =>
        apiClient.POST("/api/v1/consumable-orders", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: { consumable_id: consumableId, quantity: Math.max(1, qty) },
        }),
      ),
    onSuccess: () => {
      void invalidateHomecare(qc);
      toast("구매 예정 목록에 담았어요.");
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const submitOrderMutation = useWriteMutation({
    mutationFn: (order: components["schemas"]["ConsumableOrderResponse"]) =>
      apiCall(() =>
        apiClient.POST("/api/v1/consumable-orders/{order_id}/submit", {
          params: {
            path: { order_id: order.id },
            header: {
              "If-Match": `"${order.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: { ordered_on: todaySeoul() },
        }),
      ),
    onSuccess: (_res, order) => {
      void invalidateHomecare(qc);
      toast(`${order.consumable_name} 주문을 완료 처리했어요.`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const receiveMutation = useWriteMutation({
    mutationFn: async (order: components["schemas"]["ConsumableOrderResponse"]) => {
      const consumable = await apiCall(() =>
        apiClient.GET("/api/v1/consumables/{consumable_id}", {
          params: { path: { consumable_id: order.consumable_id } },
        }),
      );
      return apiCall(() =>
        apiClient.POST("/api/v1/consumable-orders/{order_id}/receive", {
          params: {
            path: { order_id: order.id },
            header: {
              "If-Match": `"${order.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            received_on: todaySeoul(),
            stock_version: consumable.version,
          },
        }),
      );
    },
    onSuccess: (_res, order) => {
      void invalidateHomecare(qc);
      toast(`${order.consumable_name} ${order.quantity}${order.unit} 입고 완료!`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const cancelOrderMutation = useWriteMutation({
    mutationFn: (order: components["schemas"]["ConsumableOrderResponse"]) =>
      apiCall(() =>
        apiClient.POST("/api/v1/consumable-orders/{order_id}/cancel", {
          params: {
            path: { order_id: order.id },
            header: {
              "If-Match": `"${order.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: { reason: "주문 취소" },
        }),
      ),
    onSuccess: (_res, order) => {
      setConfirmCancelId(null);
      void invalidateHomecare(qc);
      toast(`${order.consumable_name} 주문을 취소했어요.`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (planQuery.isLoading || ordersQuery.isLoading) return <PageSkeleton />;
  if (planQuery.isError || ordersQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(planQuery.error ?? ordersQuery.error)}
        onRetry={() => {
          void planQuery.refetch();
          void ordersQuery.refetch();
        }}
      />
    );
  }

  const shortages = (planQuery.data?.items ?? []).filter((p) => p.shortage_quantity > 0);
  const openOrders = (ordersQuery.data?.items ?? []).filter(
    (o) => o.state === "planned" || o.state === "ordered",
  );

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <h2 className="px-1 text-sm font-bold text-[var(--text-secondary)]">
          90일 내 부족 예상 소모품 ({shortages.length})
        </h2>
        {shortages.length === 0 ? (
          <div className="sb-card-subtle px-4 py-6 text-center text-xs text-[var(--text-muted)]">
            당장 추가로 사야 할 부족 소모품이 없어요.
          </div>
        ) : (
          <div className="sb-card divide-y divide-[var(--border)]/70">
            {shortages.map((p) => (
              <div
                key={p.consumable.id}
                className="flex items-center justify-between gap-3 px-4 py-3.5"
              >
                <div>
                  <p className="text-sm font-bold text-[var(--text)]">{p.consumable.name}</p>
                  <p className="text-xs text-[var(--text-muted)] tabular-nums">
                    필요 {p.demand_quantity} · 부족 {p.shortage_quantity}
                    {p.consumable.unit} · 구매 예정 {p.planned_quantity} · 주문 중{" "}
                    {p.ordered_quantity}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={quickOrderMutation.disabled || p.additional_quantity === 0}
                  onClick={() =>
                    quickOrderMutation.mutate({
                      consumableId: p.consumable.id,
                      qty: p.additional_quantity,
                    })
                  }
                  className="sb-btn-secondary !min-h-9 text-xs"
                >
                  <ShoppingCart className="h-3.5 w-3.5" />
                  {p.additional_quantity > 0
                    ? `추가 ${p.additional_quantity}${p.consumable.unit} 구매 예정 담기`
                    : "구매 예정·주문 중"}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-sm font-bold text-[var(--text-secondary)]">
            진행 중인 구매·주문 ({openOrders.length})
          </h2>
          <button
            type="button"
            onClick={() => setOrderOpen(true)}
            className="sb-btn-secondary !min-h-8 !px-2.5 text-xs"
          >
            <Plus className="h-3.5 w-3.5" /> 주문 추가
          </button>
        </div>
        {openOrders.length === 0 ? (
          <div className="sb-card-subtle px-4 py-6 text-center text-xs text-[var(--text-muted)]">
            진행 중인 주문이 없어요.
          </div>
        ) : (
          <div className="sb-card divide-y divide-[var(--border)]/70">
            {openOrders.map((o) => (
              <div key={o.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-bold text-[var(--text)]">
                      {o.consumable_name} ({o.quantity}
                      {o.unit})
                    </span>
                    <Badge tone="accent">{o.state === "ordered" ? "주문 완료" : "구매 예정"}</Badge>
                  </div>
                  {o.unit_cost_krw && (
                    <p className="text-xs text-[var(--text-muted)] tabular-nums">
                      단가 {formatKrw(o.unit_cost_krw)}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {o.state === "planned" && (
                    <button
                      type="button"
                      disabled={submitOrderMutation.disabled}
                      onClick={() => submitOrderMutation.mutate(o)}
                      className="sb-btn-secondary !min-h-9 text-xs"
                    >
                      주문 완료 처리
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={receiveMutation.disabled}
                    onClick={() => receiveMutation.mutate(o)}
                    className="sb-btn-primary !min-h-9 text-xs"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    입고 완료
                  </button>
                  {confirmCancelId === o.id ? (
                    <button
                      type="button"
                      disabled={cancelOrderMutation.disabled}
                      onClick={() => cancelOrderMutation.mutate(o)}
                      className="sb-btn-danger !min-h-9 !px-2.5 text-xs"
                    >
                      취소 확인
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmCancelId(o.id)}
                      aria-label={`${o.consumable_name} 주문 취소`}
                      className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--danger)]"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <CreateOrderSheet
        open={orderOpen}
        onClose={() => setOrderOpen(false)}
        onCreated={() => {
          setOrderOpen(false);
          void invalidateHomecare(qc);
        }}
      />
    </div>
  );
}

function CreateOrderSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const [consumableId, setConsumableId] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [unitCost, setUnitCost] = useState("");
  const [note, setNote] = useState("");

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

  const resolvedCon = consumableId || consQuery.data?.items[0]?.id || "";

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/consumable-orders", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            consumable_id: resolvedCon,
            quantity: Math.max(1, Number(quantity) || 1),
            unit_cost_krw: sanitizeKrwInput(unitCost) || null,
            note: note.trim() || null,
          },
        }),
      ),
    onSuccess: () => {
      setQuantity("1");
      setUnitCost("");
      setNote("");
      toast("구매 예정 주문을 추가했어요.");
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="소모품 구매·주문 추가">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="ord-con" className="text-xs font-semibold text-[var(--text-secondary)]">
            소모품 선택 *
          </label>
          <select
            id="ord-con"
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
            <label htmlFor="ord-qty" className="text-xs font-semibold text-[var(--text-secondary)]">
              수량 *
            </label>
            <input
              id="ord-qty"
              type="number"
              min={1}
              required
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="ord-cost"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              단가 (원 · 선택)
            </label>
            <input
              id="ord-cost"
              inputMode="numeric"
              value={formatKrwInputDisplay(unitCost)}
              onChange={(e) => setUnitCost(sanitizeKrwInput(e.target.value))}
              placeholder="15,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="ord-note" className="text-xs font-semibold text-[var(--text-secondary)]">
            메모 (선택)
          </label>
          <input
            id="ord-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="구매처 등 참고 메모"
            className="sb-input"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button
            type="submit"
            disabled={mutation.disabled || !resolvedCon}
            className="sb-btn-primary"
          >
            {mutation.isPending ? "저장 중..." : "주문 추가"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}
