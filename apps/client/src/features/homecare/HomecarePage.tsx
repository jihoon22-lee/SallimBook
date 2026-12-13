import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  CheckCircle2,
  FileText,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  ShoppingCart,
  Trash2,
  Tv,
  Wrench,
  X,
} from "lucide-react";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import {
  formatDateKo,
  formatKrw,
  formatKrwInputDisplay,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import { BottomSheet } from "../../shared/BottomSheet";
import { DocumentSection } from "../../shared/DocumentSection";
import { invalidateHomecare } from "../../shared/invalidations";
import { Badge, EmptyState, ErrorBanner, PageSkeleton, SegmentedTabs } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";

type HomecareTab = "due" | "stock" | "orders" | "appliances";

export function HomecarePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawTab = searchParams.get("tab") as HomecareTab | null;
  const tab: HomecareTab =
    rawTab && ["due", "stock", "orders", "appliances"].includes(rawTab) ? rawTab : "due";

  const handleTab = (next: HomecareTab) => {
    setSearchParams(next === "due" ? {} : { tab: next }, { replace: true });
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight text-[var(--text)]">가전·소모품</h1>
        <p className="text-xs text-[var(--text-muted)]">
          오늘 교체할 필터·소모품부터 재고, 구매 계획, 가전 보증까지 한 화면에서 관리해요.
        </p>
      </div>

      <SegmentedTabs
        value={tab}
        onChange={handleTab}
        items={[
          { id: "due", label: "오늘 교체" },
          { id: "stock", label: "재고" },
          { id: "orders", label: "구매·주문" },
          { id: "appliances", label: "가전" },
        ]}
      />

      {tab === "due" && <DueReplacementsTab />}
      {tab === "stock" && <StockTab focusId={searchParams.get("focus")} />}
      {tab === "orders" && <OrdersTab />}
      {tab === "appliances" && <AppliancesTab focusId={searchParams.get("focus")} />}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 1. Due Replacements (1-Tap Replace + 5s Undo Toast)                        */
/* -------------------------------------------------------------------------- */

function DueReplacementsTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [linkOpen, setLinkOpen] = useState(false);
  const [editingLink, setEditingLink] = useState<
    components["schemas"]["HomecareStatusItem"] | null
  >(null);

  const statusQuery = useQuery({
    queryKey: ["homecare", "status"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/homecare/status", {
          params: { query: { limit: 100 } },
        }),
      ),
  });

  const replaceMutation = useMutation({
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
                    path: { link_id: item.id, replacement_id: created.id },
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
                  replaceMutation.isPending ||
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
      apiCall(() =>
        apiClient.GET("/api/v1/appliances", {
          params: { query: { status: "active", limit: 100 } },
        }),
      ),
  });

  const consQuery = useQuery({
    queryKey: ["homecare", "consumables"],
    enabled: open,
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/consumables", {
          params: { query: { status: "active", limit: 100 } },
        }),
      ),
  });

  const resolvedApp = applianceId || appsQuery.data?.items[0]?.id || "";
  const resolvedCon = consumableId || consQuery.data?.items[0]?.id || "";

  const mutation = useMutation({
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
            disabled={mutation.isPending || !resolvedApp || !resolvedCon}
            className="sb-btn-primary"
          >
            {mutation.isPending ? "연결 중..." : "연결 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. Consumables Stock Tab                                                   */
/* -------------------------------------------------------------------------- */

function StockTab({ focusId }: { focusId: string | null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingConsumable, setEditingConsumable] = useState<
    components["schemas"]["ConsumableResponse"] | null
  >(null);
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("개");
  const [threshold, setThreshold] = useState("1");

  const query = useQuery({
    queryKey: ["homecare", "consumables"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/consumables", {
          params: { query: { status: "active", limit: 100 } },
        }),
      ),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/consumables", {
          body: {
            name: name.trim(),
            unit: unit.trim() || "개",
            low_stock_threshold: threshold === "" ? 0 : Math.max(0, Number(threshold)),
          },
        }),
      ),
    onSuccess: () => {
      setName("");
      setCreateOpen(false);
      toast("소모품을 등록했어요.");
      void invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const restockMutation = useMutation({
    mutationFn: ({
      item,
      delta,
    }: {
      item: components["schemas"]["ConsumableResponse"];
      delta: number;
    }) =>
      apiCall(() =>
        apiClient.POST("/api/v1/consumables/{consumable_id}/stock-movements", {
          params: {
            path: { consumable_id: item.id },
            header: {
              "If-Match": `"${item.version}"`,
              "Idempotency-Key": newIdempotencyKey(),
            },
          },
          body: {
            kind: delta > 0 ? "receipt" : "adjustment",
            quantity_delta: delta,
            occurred_on: todaySeoul(),
            reason: delta > 0 ? "빠른 입고" : "재고 차감",
          },
        }),
      ),
    onSuccess: (_res, { item, delta }) => {
      void invalidateHomecare(qc);
      toast(`${item.name} 재고를 ${delta > 0 ? `+${delta}` : delta}${item.unit} 반영했어요.`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />
          소모품 추가
        </button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Package className="h-6 w-6" />}
          title="등록된 소모품이 없어요"
          description="정수기 필터, 공기청정기 필터, 세제 등 자주 쓰는 소모품 재고를 관리해 보세요."
        />
      ) : (
        <div className="sb-card divide-y divide-[var(--border)]/70">
          {items.map((item) => (
            <div
              key={item.id}
              className={`flex items-center justify-between gap-3 px-4 py-3.5 ${
                focusId === item.id
                  ? "bg-[var(--accent-soft)]/50 ring-2 ring-inset ring-[var(--accent)]"
                  : ""
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-sm font-bold text-[var(--text)]">{item.name}</span>
                  {item.low_stock && <Badge tone="warning">재고 부족</Badge>}
                </div>
                <p className="mt-0.5 text-xs text-[var(--text-muted)] tabular-nums">
                  현재 {item.stock_quantity}
                  {item.unit}
                  {item.low_stock_threshold !== null
                    ? ` · 알림 기준 ${item.low_stock_threshold}${item.unit}`
                    : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={restockMutation.isPending || item.stock_quantity <= 0}
                  onClick={() => restockMutation.mutate({ item, delta: -1 })}
                  className="sb-btn-secondary !min-h-8 !px-2.5 text-xs"
                >
                  -1
                </button>
                <button
                  type="button"
                  disabled={restockMutation.isPending}
                  onClick={() => restockMutation.mutate({ item, delta: 1 })}
                  className="sb-btn-primary !min-h-8 !px-3 text-xs"
                >
                  +1 입고
                </button>
                <button
                  type="button"
                  onClick={() => setEditingConsumable(item)}
                  aria-label={`${item.name} 수정`}
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <EditConsumableSheet
        item={editingConsumable}
        onClose={() => setEditingConsumable(null)}
        onSaved={() => {
          setEditingConsumable(null);
          void invalidateHomecare(qc);
        }}
      />

      <BottomSheet open={createOpen} onClose={() => setCreateOpen(false)} title="새 소모품 추가">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="space-y-1">
            <label
              htmlFor="con-name"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              소모품 이름 *
            </label>
            <input
              id="con-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: 정수기 나노필터"
              className="sb-input"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="con-unit"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                단위
              </label>
              <input
                id="con-unit"
                required
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="개, 팩, 병"
                className="sb-input"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="con-thr"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                부족 알림 기준
              </label>
              <input
                id="con-thr"
                type="number"
                min={0}
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                className="sb-input text-center tabular-nums"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={createMutation.isPending} className="sb-btn-primary">
              저장
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Purchase Plan & Orders Tab                                              */
/* -------------------------------------------------------------------------- */

function OrdersTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [orderOpen, setOrderOpen] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  const planQuery = useQuery({
    queryKey: ["homecare", "purchase-plan"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/homecare/purchase-plan", { params: { query: { limit: 100 } } }),
      ),
  });

  const ordersQuery = useQuery({
    queryKey: ["homecare", "orders"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/consumable-orders", { params: { query: { limit: 100 } } }),
      ),
  });

  const quickOrderMutation = useMutation({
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

  const submitOrderMutation = useMutation({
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

  const receiveMutation = useMutation({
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

  const cancelOrderMutation = useMutation({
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
                    {p.consumable.unit}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={quickOrderMutation.isPending}
                  onClick={() =>
                    quickOrderMutation.mutate({
                      consumableId: p.consumable.id,
                      qty: p.shortage_quantity,
                    })
                  }
                  className="sb-btn-secondary !min-h-9 text-xs"
                >
                  <ShoppingCart className="h-3.5 w-3.5" />
                  구매 예정 담기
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
                      disabled={submitOrderMutation.isPending}
                      onClick={() => submitOrderMutation.mutate(o)}
                      className="sb-btn-secondary !min-h-9 text-xs"
                    >
                      주문 완료 처리
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={receiveMutation.isPending}
                    onClick={() => receiveMutation.mutate(o)}
                    className="sb-btn-primary !min-h-9 text-xs"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    입고 완료
                  </button>
                  {confirmCancelId === o.id ? (
                    <button
                      type="button"
                      disabled={cancelOrderMutation.isPending}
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

/* -------------------------------------------------------------------------- */
/* 4. Appliances Tab                                                          */
/* -------------------------------------------------------------------------- */

function AppliancesTab({ focusId }: { focusId: string | null }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingApp, setEditingApp] = useState<components["schemas"]["ApplianceResponse"] | null>(
    null,
  );
  const [docApp, setDocApp] = useState<components["schemas"]["ApplianceResponse"] | null>(null);

  const [name, setName] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [location, setLocation] = useState("");
  const [warrantyUntil, setWarrantyUntil] = useState("");

  const query = useQuery({
    queryKey: ["homecare", "appliances"],
    queryFn: () =>
      apiCall(() =>
        apiClient.GET("/api/v1/appliances", {
          params: { query: { status: "active", limit: 100 } },
        }),
      ),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/appliances", {
          body: {
            name: name.trim(),
            manufacturer: manufacturer.trim() || null,
            location: location.trim() || null,
            warranty_until: warrantyUntil || null,
          },
        }),
      ),
    onSuccess: () => {
      setName("");
      setManufacturer("");
      setLocation("");
      setWarrantyUntil("");
      setCreateOpen(false);
      toast("가전을 등록했어요.");
      void invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (query.isLoading) return <PageSkeleton />;
  if (query.isError) {
    return (
      <ErrorBanner message={errorMessageKo(query.error)} onRetry={() => void query.refetch()} />
    );
  }

  const items = query.data?.items ?? [];

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-10 text-xs"
        >
          <Plus className="h-4 w-4" />
          가전 추가
        </button>
      </div>

      {items.length === 0 ? (
        <EmptyState
          icon={<Tv className="h-6 w-6" />}
          title="등록된 가전이 없어요"
          description="냉장고, 건조기, 정수기, 에어컨 등을 등록하고 구매 영수증과 보증 기간을 보관해 보세요."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {items.map((app) => (
            <article
              key={app.id}
              className={`sb-card p-4 flex items-start justify-between gap-3 ${
                focusId === app.id ? "ring-2 ring-[var(--accent)] border-[var(--accent)]" : ""
              }`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  {app.location && <Badge tone="neutral">{app.location}</Badge>}
                  {app.warranty_status === "expired" && <Badge tone="neutral">보증 만료</Badge>}
                  {app.warranty_status === "active" && <Badge tone="positive">보증 유효</Badge>}
                </div>
                <h3 className="mt-1.5 truncate text-base font-bold text-[var(--text)]">
                  {app.name}
                </h3>
                <p className="text-xs text-[var(--text-muted)]">
                  {[app.manufacturer, app.model].filter(Boolean).join(" · ") || "제조사 미입력"}
                  {app.warranty_until ? ` · 보증 ~${formatDateKo(app.warranty_until)}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => setDocApp(app)}
                  className="sb-btn-secondary !min-h-8 !px-2.5 text-xs shrink-0"
                >
                  <FileText className="h-3.5 w-3.5" /> 서류
                </button>
                <button
                  type="button"
                  onClick={() => setEditingApp(app)}
                  aria-label={`${app.name} 수정`}
                  className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text)]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      <EditApplianceSheet
        item={editingApp}
        onClose={() => setEditingApp(null)}
        onSaved={() => {
          setEditingApp(null);
          void invalidateHomecare(qc);
        }}
      />

      <BottomSheet
        open={Boolean(docApp)}
        onClose={() => setDocApp(null)}
        title={docApp ? `${docApp.name} 영수증·설명서` : "가전 서류"}
      >
        {docApp && (
          <DocumentSection targetKind="appliance" targetId={docApp.id} title="첨부 서류" compact />
        )}
      </BottomSheet>

      <BottomSheet open={createOpen} onClose={() => setCreateOpen(false)} title="새 가전 추가">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createMutation.mutate();
          }}
          className="space-y-4"
        >
          <div className="space-y-1">
            <label
              htmlFor="app-name"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              가전 이름 *
            </label>
            <input
              id="app-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="예: 거실 공기청정기, 주방 정수기"
              className="sb-input"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor="app-mfr"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                제조사
              </label>
              <input
                id="app-mfr"
                value={manufacturer}
                onChange={(e) => setManufacturer(e.target.value)}
                placeholder="LG전자, 삼성"
                className="sb-input"
              />
            </div>
            <div className="space-y-1">
              <label
                htmlFor="app-loc"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                설치 위치
              </label>
              <input
                id="app-loc"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="거실, 주방"
                className="sb-input"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label htmlFor="app-war" className="text-xs font-semibold text-[var(--text-secondary)]">
              무상 보증 만료일 (선택)
            </label>
            <input
              id="app-war"
              type="date"
              value={warrantyUntil}
              onChange={(e) => setWarrantyUntil(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCreateOpen(false)} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={createMutation.isPending} className="sb-btn-primary">
              저장
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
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

  const saveMutation = useMutation({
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

  const deleteMutation = useMutation({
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
              disabled={deleteMutation.isPending}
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
            <button type="submit" disabled={saveMutation.isPending} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditConsumableSheet({
  item,
  onClose,
  onSaved,
}: {
  item: components["schemas"]["ConsumableResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("개");
  const [threshold, setThreshold] = useState("1");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!item) return;
    setName(item.name);
    setUnit(item.unit);
    setThreshold(item.low_stock_threshold !== null ? String(item.low_stock_threshold) : "0");
    setConfirmDelete(false);
  }, [item]);

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing consumable");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/consumables/{consumable_id}", {
          params: {
            path: { consumable_id: item.id },
            header: { "If-Match": `"${item.version}"` },
          },
          body: {
            name: name.trim(),
            unit: unit.trim() || "개",
            low_stock_threshold: threshold === "" ? 0 : Math.max(0, Number(threshold)),
          },
        }),
      );
    },
    onSuccess: () => {
      toast("소모품 정보를 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing consumable");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/consumables/{consumable_id}", {
          params: {
            path: { consumable_id: item.id },
            header: { "If-Match": `"${item.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("소모품을 삭제했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!item) return null;

  return (
    <BottomSheet open={Boolean(item)} onClose={onClose} title="소모품 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="econ-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            소모품 이름 *
          </label>
          <input
            id="econ-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="econ-unit"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              단위
            </label>
            <input
              id="econ-unit"
              required
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="econ-thr"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              부족 알림 기준
            </label>
            <input
              id="econ-thr"
              type="number"
              min={0}
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.isPending}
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
            <button type="submit" disabled={saveMutation.isPending} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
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
      apiCall(() =>
        apiClient.GET("/api/v1/consumables", {
          params: { query: { status: "active", limit: 100 } },
        }),
      ),
  });

  const resolvedCon = consumableId || consQuery.data?.items[0]?.id || "";

  const mutation = useMutation({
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
            disabled={mutation.isPending || !resolvedCon}
            className="sb-btn-primary"
          >
            {mutation.isPending ? "저장 중..." : "주문 추가"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

function EditApplianceSheet({
  item,
  onClose,
  onSaved,
}: {
  item: components["schemas"]["ApplianceResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [manufacturer, setManufacturer] = useState("");
  const [model, setModel] = useState("");
  const [location, setLocation] = useState("");
  const [warrantyUntil, setWarrantyUntil] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!item) return;
    setName(item.name);
    setManufacturer(item.manufacturer ?? "");
    setModel(item.model ?? "");
    setLocation(item.location ?? "");
    setWarrantyUntil(item.warranty_until ?? "");
    setConfirmDelete(false);
  }, [item]);

  const saveMutation = useMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing appliance");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/appliances/{appliance_id}", {
          params: {
            path: { appliance_id: item.id },
            header: { "If-Match": `"${item.version}"` },
          },
          body: {
            name: name.trim(),
            manufacturer: manufacturer.trim() || null,
            model: model.trim() || null,
            location: location.trim() || null,
            warranty_until: warrantyUntil || null,
          },
        }),
      );
    },
    onSuccess: () => {
      toast("가전 정보를 수정했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useMutation({
    mutationFn: () => {
      if (!item) throw new Error("missing appliance");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/appliances/{appliance_id}", {
          params: {
            path: { appliance_id: item.id },
            header: { "If-Match": `"${item.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("가전을 삭제했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!item) return null;

  return (
    <BottomSheet open={Boolean(item)} onClose={onClose} title="가전 정보 수정">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="eapp-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            가전 이름 *
          </label>
          <input
            id="eapp-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eapp-mfr"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              제조사
            </label>
            <input
              id="eapp-mfr"
              value={manufacturer}
              onChange={(e) => setManufacturer(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eapp-mod"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              모델명
            </label>
            <input
              id="eapp-mod"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="eapp-loc"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              설치 위치
            </label>
            <input
              id="eapp-loc"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="eapp-war"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              보증 만료일
            </label>
            <input
              id="eapp-war"
              type="date"
              value={warrantyUntil}
              onChange={(e) => setWarrantyUntil(e.target.value)}
              className="sb-input"
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmDelete ? (
            <button
              type="button"
              disabled={deleteMutation.isPending}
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
            <button type="submit" disabled={saveMutation.isPending} className="sb-btn-primary">
              {saveMutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
