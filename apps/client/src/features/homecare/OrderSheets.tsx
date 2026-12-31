import { useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatDayKo, formatKrw, parseKrwBigInt } from "../../shared/format";
import { invalidateHomecare } from "../../shared/invalidations";
import { SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import {
  Choice,
  ConfirmButton,
  Fact,
  Facts,
  Field,
  MoneyInput,
  SheetFooter,
} from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import {
  createOrder,
  homecareErrorKo,
  keepSaved,
  submitOrder,
  useCancelOrder,
  useReceiveOrder,
  useRequestKey,
  useSubmitOrder,
} from "./actions";
import { ConsumableField, consumableIdOf, type PickedConsumable } from "./ConsumableField";
import { CountInput } from "./fields";
import { counted, linkHost, purchaseLink, type Order } from "./homecare";
import { orderOptions, ordersOptions } from "./queries";

type OrderPatch = components["schemas"]["ConsumableOrderPatch"];

/**
 * One purchase: what was paid, where, and the next step. A finished one, which a link can still
 * point at, is loaded on its own and only shown.
 */
export function OrderSheet({
  orderId,
  order: listed,
  onClose,
}: {
  orderId: string;
  /** The purchase as the list has it, while it is under way. */
  order: Order | undefined;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const finished = useQuery({ ...orderOptions(orderId), enabled: !listed });
  const order = listed ?? finished.data;
  if (!order)
    return (
      <BottomSheet open onClose={onClose} title="구매">
        <SheetLoading query={finished} />
      </BottomSheet>
    );
  return (
    <>
      <OrderDetail order={order} onClose={onClose} onEdit={() => setEditing(true)} />
      {editing && <EditOrderSheet order={order} onClose={() => setEditing(false)} />}
    </>
  );
}

const STATE_KO: Record<Order["state"], string> = {
  planned: "살 예정",
  ordered: "주문함",
  received: "받음",
  cancelled: "취소함",
};

function OrderDetail({
  order,
  onClose,
  onEdit,
}: {
  order: Order;
  onClose: () => void;
  onEdit: () => void;
}) {
  const receive = useReceiveOrder(onClose);
  const submit = useSubmitOrder();
  const cancel = useCancelOrder(onClose);
  const underWay = order.state === "planned" || order.state === "ordered";
  const busy = receive.disabled || submit.disabled || cancel.disabled;
  const cost = order.unit_cost_krw;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={order.consumable_name}
      subtitle={order.sku_or_model ?? undefined}
      action={
        underWay && (
          <button type="button" className="sb-btn-ghost" onClick={onEdit}>
            수정
          </button>
        )
      }
      footer={
        underWay && (
          <SheetFooter
            submitLabel="받았어요, 재고에 더하기"
            pending={receive.isPending}
            disabled={busy}
            onSubmit={() => receive.mutate(order)}
          >
            {order.state === "planned" && (
              <button
                type="button"
                className="sb-btn-ghost -ml-2.5"
                disabled={busy}
                onClick={() => submit.mutate(order)}
              >
                {submit.isPending ? "저장 중..." : "주문했어요"}
              </button>
            )}
            <span
              className={
                order.state === "planned"
                  ? "-mr-2.5 ml-auto has-[.sb-btn-danger]:mr-0"
                  : "-ml-2.5 has-[.sb-btn-danger]:ml-0"
              }
            >
              <ConfirmButton
                label="구매 취소"
                confirmLabel="정말 취소"
                pending={cancel.isPending}
                disabled={busy}
                onConfirm={() => cancel.mutate(order)}
              />
            </span>
          </SheetFooter>
        )
      }
    >
      <p className="text-xs text-[var(--text-muted)]">{STATE_KO[order.state]}</p>
      <p className="pb-3 text-2xl font-bold tracking-tight tabular-nums">
        {counted(order.quantity, order.unit)}
      </p>
      <Facts>
        <Fact label="한 개 가격">{formatKrw(cost)}</Fact>
        {cost && order.quantity > 1 && (
          <Fact label="합계">{formatKrw(parseKrwBigInt(cost) * BigInt(order.quantity))}</Fact>
        )}
        {order.ordered_on && <Fact label="주문한 날">{formatDayKo(order.ordered_on)}</Fact>}
        {order.received_on && <Fact label="받은 날">{formatDayKo(order.received_on)}</Fact>}
        {order.purchase_url && (
          <Fact label="사는 곳">
            <a
              href={order.purchase_url}
              target="_blank"
              rel="noopener noreferrer"
              className="sb-inline-btn"
            >
              {linkHost(order.purchase_url)} 열기
            </a>
          </Fact>
        )}
        <Fact label="재고">
          <Link to={`/homecare?tab=stock&focus=${order.consumable_id}`} className="sb-inline-btn">
            남은 수량 보기
          </Link>
        </Fact>
        {order.note && <Fact label="메모">{order.note}</Fact>}
      </Facts>
    </BottomSheet>
  );
}

interface OrderInput {
  quantity: string;
  cost: string;
  url: string;
  note: string;
}

const validOrder = ({ quantity, url }: OrderInput) =>
  Number(quantity) >= 1 && purchaseLink(url) !== undefined;

function OrderFields({
  prefix,
  value,
  unit,
  onChange,
}: {
  prefix: "ord" | "eord";
  value: OrderInput;
  unit?: string;
  onChange: (next: OrderInput) => void;
}) {
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label="수량" htmlFor={`${prefix}-qty`}>
          <CountInput
            id={`${prefix}-qty`}
            required
            value={value.quantity}
            onChange={(quantity) => onChange({ ...value, quantity })}
            unit={unit}
          />
        </Field>
        <Field label="한 개 가격" htmlFor={`${prefix}-cost`} optional>
          <MoneyInput
            id={`${prefix}-cost`}
            value={value.cost}
            onChange={(cost) => onChange({ ...value, cost })}
          />
        </Field>
      </div>
      <Field
        label="사는 곳 주소"
        htmlFor={`${prefix}-url`}
        hint={
          purchaseLink(value.url) === undefined && (
            <span role="alert" className="text-[var(--danger)]">
              상품 페이지 주소를 붙여 넣어 주세요. 가게 이름은 메모에 적으면 돼요.
            </span>
          )
        }
        optional
      >
        <input
          id={`${prefix}-url`}
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          maxLength={2048}
          value={value.url}
          onChange={(e) => onChange({ ...value, url: e.target.value })}
          placeholder="상품 페이지 주소 붙여넣기"
          className="sb-input"
        />
      </Field>
      <Field label="메모" htmlFor={`${prefix}-note`} optional>
        <input
          id={`${prefix}-note`}
          maxLength={2000}
          value={value.note}
          onChange={(e) => onChange({ ...value, note: e.target.value })}
          className="sb-input"
        />
      </Field>
    </>
  );
}

export function AddOrderSheet({
  consumableId = "",
  onClose,
  onSaved,
}: {
  consumableId?: string;
  onClose: () => void;
  onSaved: (orderId: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const consumableKey = useRequestKey();
  const orderKey = useRequestKey();
  const [consumable, setConsumable] = useState<PickedConsumable>({ id: consumableId, newName: "" });
  const [state, setState] = useState<"planned" | "ordered">("planned");
  const [input, setInput] = useState<OrderInput>({ quantity: "1", cost: "", url: "", note: "" });

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const order = {
        consumableId: await consumableIdOf(consumable, consumableKey),
        quantity: Number(input.quantity),
        unitCost: input.cost,
        url: purchaseLink(input.url),
        note: input.note.trim(),
      };
      const created = await createOrder(order, orderKey.of(order));
      return state === "ordered" ? submitOrder(created) : created;
    },
    onSuccess: async ({ id }) => {
      onSaved(id);
      toast(state === "ordered" ? "주문을 적었어요." : "살 목록에 담았어요.");
      await invalidateHomecare(qc);
    },
    onError: async (err) => {
      toast({ message: homecareErrorKo(err), tone: "error" });
      await invalidateHomecare(qc);
    },
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="구매 추가"
      footer={
        <SheetFooter
          formId="order-add"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled || !validOrder(input)}
        />
      }
    >
      <form
        id="order-add"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <ConsumableField prefix="ord" value={consumable} onChange={setConsumable} />
        <Choice
          label="구매 상태"
          value={state}
          onChange={setState}
          options={[
            { value: "planned", label: "살 예정이에요" },
            { value: "ordered", label: "주문했어요" },
          ]}
        />
        <OrderFields prefix="ord" value={input} onChange={setInput} />
      </form>
    </BottomSheet>
  );
}

function EditOrderSheet({ order: opened, onClose }: { order: Order; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [order] = useState(opened);
  const [input, setInput] = useState<OrderInput>({
    quantity: String(order.quantity),
    cost: order.unit_cost_krw ?? "",
    url: order.purchase_url ?? "",
    note: order.note ?? "",
  });

  const save = useWriteMutation({
    mutationFn: () => {
      const patch: OrderPatch = {};
      const cost = input.cost || null;
      const url = purchaseLink(input.url) ?? null;
      const note = input.note.trim() || null;
      if (Number(input.quantity) !== order.quantity) patch.quantity = Number(input.quantity);
      if (cost !== (order.unit_cost_krw ?? null)) patch.unit_cost_krw = cost;
      if (url !== (order.purchase_url ?? null)) patch.purchase_url = url;
      if (note !== (order.note ?? null)) patch.note = note;
      if (Object.keys(patch).length === 0) return Promise.resolve(null);
      return apiCall(() =>
        apiClient.PATCH("/api/v1/consumable-orders/{order_id}", {
          params: {
            path: { order_id: order.id },
            header: { "If-Match": `"${order.version}"` },
          },
          body: patch,
        }),
      );
    },
    onSuccess: async (saved) => {
      if (saved) keepSaved(qc, ordersOptions, saved);
      onClose();
      toast(saved ? "구매 내용을 저장했어요." : "바뀐 내용이 없어요.");
      if (saved) await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="구매 수정"
      subtitle={order.consumable_name}
      footer={
        <SheetFooter
          formId="order-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={save.disabled || !validOrder(input)}
        />
      }
    >
      <form
        id="order-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <OrderFields prefix="eord" value={input} unit={order.unit} onChange={setInput} />
      </form>
    </BottomSheet>
  );
}
