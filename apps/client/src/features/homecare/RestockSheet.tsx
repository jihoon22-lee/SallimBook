import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isUnanswered } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { invalidateHomecare } from "../../shared/invalidations";
import { SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { Choice, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import {
  homecareErrorKo,
  keepStock,
  loadStock,
  moveStock,
  newer,
  receiveOrder,
  recordReplacement,
  usePlanOrder,
  useReplacementSaved,
  type ReplacementEntry,
  type Stock,
} from "./actions";
import { CountInput } from "./fields";
import { counted, shortBy } from "./homecare";
import { ordersOptions } from "./queries";

/**
 * The stock does not cover a replacement that was made. Takes in what came, from an open purchase
 * or bought just now, and records the replacement with the same press.
 */
export function RestockSheet({ entry, onClose }: { entry: ReplacementEntry; onClose: () => void }) {
  const { item, quantity } = entry;
  const qc = useQueryClient();
  const { toast } = useToast();
  const saved = useReplacementSaved();
  const orders = useQuery(ordersOptions);
  const missing = shortBy(item, quantity);
  const underWay = orders.data?.items.filter((o) => o.consumable_id === item.consumable_id);
  const order = underWay?.find((o) => o.quantity >= missing);

  const [chosen, setChosen] = useState<"order" | "bought" | null>(null);
  const [bought, setBought] = useState(String(missing));
  const [cost, setCost] = useState("");
  // Stock taken in by an earlier press whose second step failed: it must not be added again.
  const [stocked, setStocked] = useState<Stock | null>(null);
  const from = order ? (chosen ?? "order") : "bought";
  // It may also have arrived on the other phone, or here just before the connection was lost.
  const covered = stocked !== null || missing === 0;
  // A replacement whose answer never came is sent again just as it was, so it counts only once.
  const unanswered = useRef<{ entry: ReplacementEntry; before: Stock } | null>(null);

  const now: Stock = { version: item.stock_version, quantity: item.stock_quantity };
  const takeIn = async () => {
    if (from === "order" && order) {
      await receiveOrder(order);
      return loadStock(item.consumable_id);
    }
    const { stock } = await moveStock(item.consumable_id, now, {
      delta: Number(bought),
      kind: "receipt",
      reason: "교체하면서 입고",
      unitCost: cost,
    });
    return stock;
  };
  const mutation = useWriteMutation({
    mutationFn: async () => {
      if (!unanswered.current) {
        const before = stocked ? newer(stocked, now) : covered ? now : await takeIn();
        setStocked(before);
        keepStock(qc, item.consumable_id, before);
        unanswered.current = { entry, before };
      }
      const sent = unanswered.current;
      return { ...sent, created: await recordReplacement(sent.entry, sent.before) };
    },
    onSuccess: ({ entry: recorded, before, created }) => {
      onClose();
      return saved(recorded, before, created);
    },
    onError: (err) => {
      if (!isUnanswered(err)) unanswered.current = null;
      toast({ message: homecareErrorKo(err), tone: "error" });
      void invalidateHomecare(qc);
    },
  });
  const plan = usePlanOrder(onClose);

  const left =
    item.stock_quantity === 0
      ? "남은 것이 없어요"
      : `${counted(item.stock_quantity, item.unit)} 남아 있어요`;
  return (
    <BottomSheet
      open
      onClose={onClose}
      title="재고를 채우고 기록할까요?"
      subtitle={`${item.consumable_name}, ${left}. 이번 교체에는 ${counted(quantity, item.unit)} 써요.`}
      footer={
        <SheetFooter
          formId="restock"
          submitLabel={covered ? "교체 기록" : "재고에 더하고 교체 기록"}
          pending={mutation.isPending}
          disabled={
            mutation.disabled ||
            (!covered && (!underWay || (from === "bought" && Number(bought) < missing)))
          }
        >
          {!covered && underWay?.length === 0 && (
            <button
              type="button"
              className="sb-btn-ghost -ml-2.5"
              disabled={plan.disabled}
              onClick={() =>
                plan.mutate({
                  order: { consumableId: item.consumable_id, quantity: missing },
                  name: item.consumable_name,
                  unit: item.unit,
                })
              }
            >
              아직 없어요, 살 목록에 담기
            </button>
          )}
        </SheetFooter>
      }
    >
      <form
        id="restock"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        {covered ? (
          <p role="status" className="py-1 text-[var(--text-secondary)]">
            재고는 채워졌어요. 교체 기록만 남았어요.
          </p>
        ) : !underWay ? (
          // Without them a purchase that is on its way would be added a second time.
          <SheetLoading query={orders} />
        ) : (
          <>
            {order && (
              <Choice
                label="어디서 온 것인가요?"
                value={from}
                onChange={setChosen}
                options={[
                  { value: "order", label: `사는 중이던 ${counted(order.quantity, item.unit)}` },
                  { value: "bought", label: "따로 샀어요" },
                ]}
              />
            )}
            {from === "bought" && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="산 수량" htmlFor="rst-qty">
                  <CountInput
                    id="rst-qty"
                    required
                    value={bought}
                    onChange={setBought}
                    unit={item.unit}
                  />
                </Field>
                <Field label="한 개 가격" htmlFor="rst-cost" optional>
                  <MoneyInput id="rst-cost" value={cost} onChange={setCost} />
                </Field>
              </div>
            )}
          </>
        )}
      </form>
    </BottomSheet>
  );
}
