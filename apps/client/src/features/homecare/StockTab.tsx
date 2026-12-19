import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useToast } from "../../shared/ToastProvider";
import { useState, useEffect } from "react";
import { type components } from "@sallimbook/api-client";
import { allPages } from "../../shared/pages";
import { apiCall, apiClient, newIdempotencyKey, errorMessageKo } from "../../platform/api";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { invalidateHomecare } from "../../shared/invalidations";
import { todaySeoul } from "../../shared/format";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { Plus, Package, Pencil, Trash2 } from "lucide-react";
import { BottomSheet } from "../../shared/BottomSheet";

export function StockTab({ focusId }: { focusId: string | null }) {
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
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/consumables", {
            params: { query: { cursor, status: "active", limit: 100 } },
          }),
        ),
      ),
  });

  const createMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/consumables", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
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

  const restockMutation = useWriteMutation({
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
                  disabled={restockMutation.disabled || item.stock_quantity <= 0}
                  onClick={() => restockMutation.mutate({ item, delta: -1 })}
                  className="sb-btn-secondary !min-h-8 !px-2.5 text-xs"
                >
                  -1
                </button>
                <button
                  type="button"
                  disabled={restockMutation.disabled}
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
            <button type="submit" disabled={createMutation.disabled} className="sb-btn-primary">
              저장
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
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

  const saveMutation = useWriteMutation({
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

  const deleteMutation = useWriteMutation({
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
