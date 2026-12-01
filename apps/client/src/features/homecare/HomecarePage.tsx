import { useState } from "react";
import type { FormEvent } from "react";
import { useSearchParams } from "react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  CheckCircle2,
  FileText,
  Package,
  Plus,
  RefreshCw,
  ShoppingCart,
  Tv,
  Wrench,
} from "lucide-react";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { formatDateKo, formatKrw, todaySeoul } from "../../shared/format";
import { BottomSheet } from "../../shared/BottomSheet";
import { DocumentSection } from "../../shared/DocumentSection";
import { Badge, EmptyState, ErrorBanner, PageSkeleton, SegmentedTabs } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";

type HomecareTab = "due" | "stock" | "orders" | "appliances";

export function HomecarePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get("tab") as HomecareTab) || "due";
  const [tab, setTab] = useState<HomecareTab>(
    ["due", "stock", "orders", "appliances"].includes(initialTab) ? initialTab : "due",
  );

  const handleTab = (next: HomecareTab) => {
    setTab(next);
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
      {tab === "stock" && <StockTab />}
      {tab === "orders" && <OrdersTab />}
      {tab === "appliances" && <AppliancesTab />}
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
      void qc.invalidateQueries({ queryKey: ["homecare"] });
      void qc.invalidateQueries({ queryKey: ["overview"] });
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
            void qc.invalidateQueries({ queryKey: ["homecare"] });
            void qc.invalidateQueries({ queryKey: ["overview"] });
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
                <div className="flex flex-wrap items-center gap-1.5">
                  {item.replacement_due && <Badge tone="danger">교체 필요</Badge>}
                  {item.low_stock && <Badge tone="warning">재고 부족</Badge>}
                  {!item.replacement_due && !item.low_stock && <Badge tone="positive">여유</Badge>}
                  {item.appliance_location && (
                    <Badge tone="neutral">{item.appliance_location}</Badge>
                  )}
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
          void qc.invalidateQueries({ queryKey: ["homecare"] });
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
            interval_count: Number(intervalCount) || 6,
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
              value={intervalCount}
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

function StockTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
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
            low_stock_threshold: Number(threshold) || 1,
          },
        }),
      ),
    onSuccess: () => {
      setName("");
      setCreateOpen(false);
      toast("소모품을 등록했어요.");
      void qc.invalidateQueries({ queryKey: ["homecare"] });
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
      void qc.invalidateQueries({ queryKey: ["homecare"] });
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
            <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-3.5">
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
              </div>
            </div>
          ))}
        </div>
      )}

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
      void qc.invalidateQueries({ queryKey: ["homecare"] });
      toast("구매 예정 목록에 담았어요.");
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
      void qc.invalidateQueries({ queryKey: ["homecare"] });
      toast(`${order.consumable_name} ${order.quantity}${order.unit} 입고 완료!`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (planQuery.isLoading || ordersQuery.isLoading) return <PageSkeleton />;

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
        <h2 className="px-1 text-sm font-bold text-[var(--text-secondary)]">
          진행 중인 구매·주문 ({openOrders.length})
        </h2>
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
                <button
                  type="button"
                  disabled={receiveMutation.isPending}
                  onClick={() => receiveMutation.mutate(o)}
                  className="sb-btn-primary !min-h-9 text-xs"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  입고 완료
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Appliances Tab                                                          */
/* -------------------------------------------------------------------------- */

function AppliancesTab() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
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
      void qc.invalidateQueries({ queryKey: ["homecare"] });
      void qc.invalidateQueries({ queryKey: ["overview"] });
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
            <article key={app.id} className="sb-card p-4 flex items-start justify-between gap-3">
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
              <button
                type="button"
                onClick={() => setDocApp(app)}
                className="sb-btn-secondary !min-h-8 !px-2.5 text-xs shrink-0"
              >
                <FileText className="h-3.5 w-3.5" /> 서류
              </button>
            </article>
          ))}
        </div>
      )}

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
