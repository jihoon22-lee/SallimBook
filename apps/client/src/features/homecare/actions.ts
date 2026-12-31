import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useRef } from "react";
import {
  apiCall,
  apiClient,
  errorMessageKo,
  newIdempotencyKey,
  toApiError,
} from "../../platform/api";
import { todaySeoul } from "../../shared/format";
import { invalidateHomecare } from "../../shared/invalidations";
import { useToast } from "../../shared/ToastProvider";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { counted, type Consumable, type Order, type Replacement } from "./homecare";
import { consumablesOptions, ordersOptions, replacementsOptions } from "./queries";

/** Long enough to notice a wrong press and take it back. */
const UNDO_MS = 5500;

const MESSAGES: Record<string, string> = {
  APPLIANCE_CONSUMABLE_IN_USE:
    "교체 기록이 있어 삭제할 수 없어요. ‘그만 챙기기’를 누르면 목록에서 빠지고 기록은 남아요.",
  APPLIANCE_CONSUMABLE_EXISTS: "이미 이 가전에 연결한 소모품이에요.",
  APPLIANCE_CONSUMABLE_UNAVAILABLE: "지금은 챙기지 않는 교체예요. 가전에서 다시 켜 주세요.",
  APPLIANCE_UNAVAILABLE: "보관한 가전이에요. 다시 쓰기로 바꾼 뒤 저장해 주세요.",
  CONSUMABLE_UNAVAILABLE: "보관한 소모품이에요. 재고에서 다시 쓰기로 바꾼 뒤 저장해 주세요.",
  CONSUMABLE_UNIT_IN_USE: "재고나 구매 기록이 있어 단위는 바꿀 수 없어요.",
  CONSUMABLE_SKU_EXISTS: "규격이 같은 소모품이 이미 있어요. 재고에서 확인해 주세요.",
  INSUFFICIENT_STOCK: "재고가 모자라요. 남은 수량을 먼저 확인해 주세요.",
  STOCK_LIMIT_EXCEEDED: "수량이 너무 커요. 다시 확인해 주세요.",
  STOCK_MOVEMENT_ALREADY_REVERSED: "이미 되돌린 기록이에요.",
  INVALID_HOMECARE_DATE: "날짜를 다시 확인해 주세요. 오늘 이후로는 적을 수 없어요.",
};

/** The server answers in formal Korean for errors only these screens can cause. */
export function homecareErrorKo(error: unknown): string {
  return MESSAGES[toApiError(error).code] ?? errorMessageKo(error);
}

const ifMatch = (version: number) => ({ "If-Match": `"${version}"` });
const once = () => ({ "Idempotency-Key": newIdempotencyKey() });

/**
 * The same input keeps its key until it is saved, so pressing save again after a lost answer
 * finds the first record instead of adding a second one.
 */
export function useRequestKey() {
  const last = useRef<{ input: string; key: string } | null>(null);
  return {
    of(input: unknown): string {
      const text = JSON.stringify(input);
      if (last.current?.input !== text) last.current = { input: text, key: newIdempotencyKey() };
      return last.current.key;
    },
    saved() {
      last.current = null;
    },
  };
}

/* ------------------------------------------------------------------ 재고 */

/** What is left of a consumable at one version. Any change to it moves the version on. */
export interface Stock {
  version: number;
  quantity: number;
}

const stockOf = (item: Replacement): Stock => ({
  version: item.stock_version,
  quantity: item.stock_quantity,
});

export const newer = (a: Stock, b: Stock): Stock => (b.version > a.version ? b : a);

/**
 * Puts the stock a change just left behind into the lists on screen. The next press then uses
 * the right version at once; the refresh that follows brings everything else.
 */
export function keepStock(qc: QueryClient, consumableId: string, { version, quantity }: Stock) {
  qc.setQueryData(
    replacementsOptions.queryKey,
    (data) =>
      data && {
        ...data,
        items: data.items.map((item) =>
          item.consumable_id === consumableId && item.stock_version < version
            ? { ...item, stock_version: version, stock_quantity: quantity }
            : item,
        ),
      },
  );
  qc.setQueryData(
    consumablesOptions.queryKey,
    (data) =>
      data && {
        ...data,
        items: data.items.map((item) =>
          item.id === consumableId && item.version < version
            ? { ...item, version, stock_quantity: quantity }
            : item,
        ),
      },
  );
}

/** Puts a saved record into its list at once, so the next change starts from the right version. */
export function keepSaved<T extends { id: string; version: number }>(
  qc: QueryClient,
  list: { queryKey: QueryKey },
  saved: T,
) {
  qc.setQueryData<{ items: Array<{ id: string }> }>(
    list.queryKey,
    (data) =>
      data && {
        ...data,
        items: data.items.map((item) => (item.id === saved.id ? { ...item, ...saved } : item)),
      },
  );
}

export function keepConsumable(qc: QueryClient, saved: Consumable) {
  keepStock(qc, saved.id, { version: saved.version, quantity: saved.stock_quantity });
  keepSaved(qc, consumablesOptions, saved);
}

/** A step back may come after other changes, so it starts from the newest stock on screen. */
function newestStock(qc: QueryClient, consumableId: string, known: Stock): Stock {
  const replacements = qc.getQueryData(replacementsOptions.queryKey)?.items ?? [];
  const consumables = qc.getQueryData(consumablesOptions.queryKey)?.items ?? [];
  return [
    ...replacements.flatMap((item) => (item.consumable_id === consumableId ? stockOf(item) : [])),
    ...consumables.flatMap((item) =>
      item.id === consumableId ? { version: item.version, quantity: item.stock_quantity } : [],
    ),
  ].reduce(newer, known);
}

export interface StockChange {
  delta: number;
  /** Bought stock counts as a purchase; a recount only corrects the number. */
  kind: "receipt" | "adjustment";
  reason: string;
  unitCost?: string | null;
}

export async function moveStock(
  consumableId: string,
  stock: Stock,
  { delta, kind, reason, unitCost }: StockChange,
): Promise<{ movementId: string; stock: Stock }> {
  const moved = await apiCall(() =>
    apiClient.POST("/api/v1/consumables/{consumable_id}/stock-movements", {
      params: {
        path: { consumable_id: consumableId },
        header: { ...ifMatch(stock.version), ...once() },
      },
      body: {
        kind,
        quantity_delta: delta,
        occurred_on: todaySeoul(),
        reason,
        unit_cost_krw: unitCost || null,
      },
    }),
  );
  return {
    movementId: moved.id,
    stock: { version: moved.stock_version, quantity: stock.quantity + delta },
  };
}

/** Changes how many are left, with a way to take the change back. */
export function useStockChange(onSaved?: () => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const undo = async (item: Consumable, delta: number, movementId: string, known: Stock) => {
    const before = newestStock(qc, item.id, known);
    try {
      const undone = await apiCall(() =>
        apiClient.POST("/api/v1/consumables/{consumable_id}/stock-movements/{movement_id}/cancel", {
          params: {
            path: { consumable_id: item.id, movement_id: movementId },
            header: { ...ifMatch(before.version), ...once() },
          },
          body: { occurred_on: todaySeoul(), reason: "방금 바꾼 재고 되돌리기" },
        }),
      );
      const quantity = before.quantity - delta;
      keepStock(qc, item.id, { version: undone.stock_version, quantity });
      toast(`${item.name} 재고를 되돌렸어요. 지금 ${counted(quantity, item.unit)}`);
    } catch (err) {
      toast({ message: homecareErrorKo(err), tone: "error" });
    }
    await invalidateHomecare(qc);
  };
  return useWriteMutation({
    mutationFn: ({ item, change }: { item: Consumable; change: StockChange }) =>
      moveStock(item.id, { version: item.version, quantity: item.stock_quantity }, change),
    onSuccess: ({ movementId, stock }, { item, change }) => {
      onSaved?.();
      keepStock(qc, item.id, stock);
      toast({
        message: `${item.name} 재고를 바꿨어요. 지금 ${counted(stock.quantity, item.unit)}`,
        durationMs: UNDO_MS,
        actionLabel: "되돌리기",
        onAction: () => undo(item, change.delta, movementId, stock),
      });
      // Not awaited: the lists already hold the new stock, so − and + can be pressed again at once.
      void invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });
}

/* ------------------------------------------------------------------ 교체 */

export interface ReplacementEntry {
  item: Replacement;
  on: string;
  quantity: number;
}

export function recordReplacement({ item, on, quantity }: ReplacementEntry, stock: Stock) {
  return apiCall(() =>
    apiClient.POST("/api/v1/appliance-consumables/{link_id}/replacements", {
      params: {
        path: { link_id: item.id },
        header: { ...ifMatch(stock.version), ...once() },
      },
      body: {
        replaced_on: on,
        quantity,
        link_version: item.version,
        clear_next_check_override: true,
      },
    }),
  );
}

/** Takes one replacement back: the stock and the next date return to what they were. */
export function useCancelReplacement() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useWriteMutation({
    mutationFn: async ({
      item,
      replacementId,
      quantity,
      known = stockOf(item),
    }: {
      item: Replacement;
      replacementId: string;
      quantity: number;
      known?: Stock;
    }): Promise<Stock> => {
      const before = newestStock(qc, item.consumable_id, known);
      const undone = await apiCall(() =>
        apiClient.POST(
          "/api/v1/appliance-consumables/{link_id}/replacements/{replacement_id}/cancel",
          {
            params: {
              path: { link_id: item.id, replacement_id: replacementId },
              header: { ...ifMatch(before.version), ...once() },
            },
            body: { occurred_on: todaySeoul(), reason: "잘못 적은 교체 되돌리기" },
          },
        ),
      );
      return { version: undone.stock_version, quantity: before.quantity + quantity };
    },
    onSuccess: async (stock, { item }) => {
      keepStock(qc, item.consumable_id, stock);
      toast("교체 기록을 되돌렸어요.");
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });
}

/** Says that a replacement was saved and offers to take it back, then refreshes the lists. */
export function useReplacementSaved() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { mutate: cancel } = useCancelReplacement();
  return async (
    { item, quantity }: ReplacementEntry,
    before: Stock,
    saved: { stock_version: number; replacement_id: string | null },
  ) => {
    const known = { version: saved.stock_version, quantity: before.quantity - quantity };
    const replacementId = saved.replacement_id;
    keepStock(qc, item.consumable_id, known);
    toast({
      message: `${item.consumable_name} 교체를 기록했어요.`,
      ...(replacementId && {
        durationMs: UNDO_MS,
        actionLabel: "되돌리기",
        onAction: () => cancel({ item, replacementId, quantity, known }),
      }),
    });
    await invalidateHomecare(qc);
  };
}

export function useReplace(onSaved?: () => void) {
  const { toast } = useToast();
  const saved = useReplacementSaved();
  return useWriteMutation({
    mutationFn: (entry: ReplacementEntry) => recordReplacement(entry, stockOf(entry.item)),
    onSuccess: (created, entry) => {
      onSaved?.();
      return saved(entry, stockOf(entry.item), created);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });
}

/* ------------------------------------------------------------------ 구매 */

export function submitOrder(order: { id: string; version: number }) {
  return apiCall(() =>
    apiClient.POST("/api/v1/consumable-orders/{order_id}/submit", {
      params: {
        path: { order_id: order.id },
        header: { ...ifMatch(order.version), ...once() },
      },
      body: { ordered_on: todaySeoul() },
    }),
  );
}

/**
 * Adds a purchase to the stock. One that was only planned is marked as ordered on the way; if the
 * second step fails it stays ordered, and the next press goes on from there.
 */
export async function receiveOrder(order: Order): Promise<void> {
  const { version } = order.state === "planned" ? await submitOrder(order) : order;
  const stock = await loadStock(order.consumable_id);
  await apiCall(() =>
    apiClient.POST("/api/v1/consumable-orders/{order_id}/receive", {
      params: {
        path: { order_id: order.id },
        header: { ...ifMatch(version), ...once() },
      },
      body: { received_on: todaySeoul(), stock_version: stock.version },
    }),
  );
}

export async function loadStock(consumableId: string): Promise<Stock> {
  const consumable = await apiCall(() =>
    apiClient.GET("/api/v1/consumables/{consumable_id}", {
      params: { path: { consumable_id: consumableId } },
    }),
  );
  return { version: consumable.version, quantity: consumable.stock_quantity };
}

export function useReceiveOrder(onReceived?: () => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useWriteMutation({
    mutationFn: (order: Order) => receiveOrder(order),
    onSuccess: async (_received, order) => {
      onReceived?.();
      toast(
        `${order.consumable_name} ${counted(order.quantity, order.unit)} 받았어요. 재고에 더했어요.`,
      );
      await invalidateHomecare(qc);
    },
    onError: async (err) => {
      toast({ message: homecareErrorKo(err), tone: "error" });
      // The first of the two steps may have been saved.
      await invalidateHomecare(qc);
    },
  });
}

export function useSubmitOrder() {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useWriteMutation({
    mutationFn: (order: Order) => submitOrder(order),
    onSuccess: async (submitted, order) => {
      keepSaved(qc, ordersOptions, { ...order, ...submitted, state: "ordered" });
      toast(`${order.consumable_name} 주문을 표시했어요.`);
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });
}

export function useCancelOrder(onCancelled: () => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useWriteMutation({
    mutationFn: (order: Order) =>
      apiCall(() =>
        apiClient.POST("/api/v1/consumable-orders/{order_id}/cancel", {
          params: {
            path: { order_id: order.id },
            header: { ...ifMatch(order.version), ...once() },
          },
          body: { reason: "구매 취소" },
        }),
      ),
    onSuccess: async (_cancelled, order) => {
      onCancelled();
      toast(`${order.consumable_name} 구매를 취소했어요.`);
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });
}

export interface NewOrder {
  consumableId: string;
  quantity: number;
  unitCost?: string | null;
  url?: string | null;
  note?: string | null;
}

export function createOrder(order: NewOrder, key: string) {
  return apiCall(() =>
    apiClient.POST("/api/v1/consumable-orders", {
      params: { header: { "Idempotency-Key": key } },
      body: {
        consumable_id: order.consumableId,
        quantity: order.quantity,
        unit_cost_krw: order.unitCost || null,
        purchase_url: order.url || null,
        note: order.note || null,
      },
    }),
  );
}

/** Puts something that ran short on the list of things to buy. */
export function usePlanOrder(onPlanned?: (orderId: string) => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const requestKey = useRequestKey();
  return useWriteMutation({
    mutationFn: ({ order }: { order: NewOrder; name: string; unit: string }) =>
      createOrder(order, requestKey.of(order)),
    onSuccess: async (created, { order, name, unit }) => {
      requestKey.saved();
      onPlanned?.(created.id);
      toast(`${name} ${counted(order.quantity, unit)} 살 목록에 담았어요.`);
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });
}
