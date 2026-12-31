import { useState } from "react";
import { Link } from "react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatDateKo, formatKrw, todaySeoul } from "../../shared/format";
import { invalidateHomecare } from "../../shared/invalidations";
import { useToast } from "../../shared/ToastProvider";
import {
  Choice,
  ConfirmButton,
  Fact,
  Facts,
  Field,
  MoneyInput,
  Row,
  Rows,
  SheetFooter,
} from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import {
  homecareErrorKo,
  keepConsumable,
  moveStock,
  useRequestKey,
  useStockChange,
} from "./actions";
import { CountInput } from "./fields";
import { cadenceKo, counted, dueNote, stockNote, type Consumable } from "./homecare";
import { ordersOptions, purchasePlanOptions, replacementsOptions } from "./queries";
import { patchConsumable, useArchive } from "./archive";

type ConsumablePatch = components["schemas"]["ConsumablePatch"];

/** How many are left, to add to or to count again, and which appliances use it. */
export function ConsumableSheet({
  item,
  onClose,
  onLink,
  onOrder,
}: {
  item: Consumable;
  onClose: () => void;
  onLink: () => void;
  onOrder: () => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <ConsumableDetail
        item={item}
        onClose={onClose}
        onEdit={() => setEditing(true)}
        onLink={onLink}
        onOrder={onOrder}
      />
      {editing && (
        <EditConsumableSheet
          item={item}
          onClose={() => setEditing(false)}
          onSaved={() => setEditing(false)}
          onRemoved={onClose}
        />
      )}
    </>
  );
}

function ConsumableDetail({
  item,
  onClose,
  onEdit,
  onLink,
  onOrder,
}: {
  item: Consumable;
  onClose: () => void;
  onEdit: () => void;
  onLink: () => void;
  onOrder: () => void;
}) {
  const today = todaySeoul();
  const [mode, setMode] = useState<"add" | "count">("add");
  const [bought, setBought] = useState("1");
  const [cost, setCost] = useState("");
  const [left, setLeft] = useState(String(item.stock_quantity));
  const change = useStockChange(onClose);
  const links = useQuery(replacementsOptions);
  const plan = useQuery(purchasePlanOptions(today));
  const orders = useQuery(ordersOptions);

  const usedBy = (links.data?.items ?? []).filter((link) => link.consumable_id === item.id);
  const receipt = plan.data?.items.find((need) => need.consumable.id === item.id)?.last_receipt;
  const order = orders.data?.items.find((entry) => entry.consumable_id === item.id);
  const delta = mode === "add" ? Number(bought) : Number(left) - item.stock_quantity;
  const note = stockNote(item);

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={item.name}
      subtitle={item.sku_or_model ?? undefined}
      action={
        <button type="button" className="sb-btn-ghost" onClick={onEdit}>
          수정
        </button>
      }
      footer={
        <SheetFooter
          formId="stock"
          submitLabel={mode === "add" ? "재고에 더하기" : "이 수량으로 맞추기"}
          pending={change.isPending}
          disabled={change.disabled || delta === 0 || (mode === "count" && left === "")}
        />
      }
    >
      <p className="text-xs text-[var(--text-muted)]">지금 남은 수량</p>
      <p className="pb-3 text-2xl font-bold tracking-tight tabular-nums">
        {counted(item.stock_quantity, item.unit)}
        {note && <span className="ml-2 text-base font-semibold text-[var(--warning)]">{note}</span>}
      </p>

      <form
        id="stock"
        className="space-y-3 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate({
            item,
            change:
              mode === "add"
                ? { delta, kind: "receipt", reason: "입고", unitCost: cost }
                : { delta, kind: "adjustment", reason: "세어 보고 맞춤" },
          });
        }}
      >
        <Choice
          label="재고를 바꾸는 이유"
          value={mode}
          onChange={setMode}
          options={[
            { value: "add", label: "새로 샀어요" },
            { value: "count", label: "세어 봤어요" },
          ]}
        />
        {mode === "add" ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="산 수량" htmlFor="stk-add">
              <CountInput
                id="stk-add"
                required
                value={bought}
                onChange={setBought}
                unit={item.unit}
              />
            </Field>
            <Field label="한 개 가격" htmlFor="stk-cost" optional>
              <MoneyInput id="stk-cost" value={cost} onChange={setCost} />
            </Field>
          </div>
        ) : (
          <Field label="지금 남은 수량" htmlFor="stk-left">
            <CountInput id="stk-left" required value={left} onChange={setLeft} unit={item.unit} />
          </Field>
        )}
      </form>

      <Facts>
        <Fact label="적다고 알려 줄 때">
          {item.low_stock_threshold === 0
            ? "다 떨어지면"
            : `${counted(item.low_stock_threshold, item.unit)} 이하`}
        </Fact>
        <Fact label="구매">
          {order ? (
            <Link to={`/homecare?tab=orders&focus=${order.id}`} className="sb-inline-btn">
              {counted(order.quantity, item.unit)}
              {order.state === "ordered" ? " 주문함" : " 살 예정"}
            </Link>
          ) : (
            <button type="button" className="sb-inline-btn" onClick={onOrder}>
              살 목록에 담기
            </button>
          )}
        </Fact>
        {receipt && (
          <Fact label="마지막으로 산 날">
            {formatDateKo(receipt.occurred_on)}
            {receipt.unit_cost_krw && `, 한 개 ${formatKrw(receipt.unit_cost_krw)}`}
          </Fact>
        )}
        {item.note && <Fact label="메모">{item.note}</Fact>}
      </Facts>

      <section className="mt-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold text-[var(--text)]">쓰는 가전</h3>
          <button
            type="button"
            className="sb-btn-ghost -mr-2.5 text-[var(--accent-text)]"
            onClick={onLink}
          >
            가전에 연결
          </button>
        </div>
        {usedBy.length > 0 ? (
          <Rows label="쓰는 가전">
            {usedBy.map((link) => (
              <Row
                key={link.id}
                to={`/homecare?tab=due&focus=${link.id}`}
                title={link.appliance_name}
                sub={[cadenceKo(link), dueNote(link.next_check_on, today)]}
                chevron
              />
            ))}
          </Rows>
        ) : (
          <p className="text-xs text-[var(--text-muted)]">
            연결해 두면 바꿀 때를 챙겨 드리고, 교체할 때마다 재고가 줄어요.
          </p>
        )}
      </section>
    </BottomSheet>
  );
}

interface Basics {
  name: string;
  sku: string;
  unit: string;
  threshold: string;
}

function BasicFields({
  prefix,
  value,
  onChange,
}: {
  prefix: "con" | "econ";
  value: Basics;
  onChange: (next: Basics) => void;
}) {
  return (
    <>
      <Field label="이름" htmlFor={`${prefix}-name`}>
        <input
          id={`${prefix}-name`}
          required
          maxLength={120}
          value={value.name}
          onChange={(e) => onChange({ ...value, name: e.target.value })}
          placeholder="정수기 필터"
          className="sb-input"
        />
      </Field>
      <Field label="규격이나 모델명" htmlFor={`${prefix}-sku`} optional>
        <input
          id={`${prefix}-sku`}
          maxLength={120}
          value={value.sku}
          onChange={(e) => onChange({ ...value, sku: e.target.value })}
          className="sb-input"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="세는 단위" htmlFor={`${prefix}-unit`}>
          <input
            id={`${prefix}-unit`}
            required
            maxLength={40}
            value={value.unit}
            onChange={(e) => onChange({ ...value, unit: e.target.value })}
            placeholder="개, 팩, 병"
            className="sb-input"
          />
        </Field>
        <Field label="이만큼 남으면 알림" htmlFor={`${prefix}-thr`}>
          <CountInput
            id={`${prefix}-thr`}
            required
            value={value.threshold}
            onChange={(threshold) => onChange({ ...value, threshold })}
          />
        </Field>
      </div>
    </>
  );
}

export function AddConsumableSheet({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (consumableId: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const requestKey = useRequestKey();
  const [basics, setBasics] = useState<Basics>({ name: "", sku: "", unit: "개", threshold: "1" });
  const [left, setLeft] = useState("");

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const body = {
        name: basics.name.trim(),
        sku_or_model: basics.sku.trim() || null,
        unit: basics.unit.trim(),
        low_stock_threshold: Number(basics.threshold),
      };
      const created = await apiCall(() =>
        apiClient.POST("/api/v1/consumables", {
          params: { header: { "Idempotency-Key": requestKey.of(body) } },
          body,
        }),
      );
      const quantity = Number(left);
      if (quantity > 0 && created.stock_quantity === 0) {
        try {
          await moveStock(
            created.id,
            { version: created.version, quantity: 0 },
            { delta: quantity, kind: "adjustment", reason: "처음 수량" },
          );
        } catch {
          // It may have been saved although no answer came.
          return { id: created.id, stocked: false };
        }
      }
      return { id: created.id, stocked: true };
    },
    onSuccess: async ({ id, stocked }) => {
      onSaved(id);
      toast(
        stocked
          ? `${basics.name.trim()} 추가했어요.`
          : {
              message: "소모품은 저장했어요. 남은 수량은 목록에서 확인해 주세요.",
              tone: "error",
            },
      );
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="소모품 추가"
      footer={
        <SheetFooter
          formId="consumable-add"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="consumable-add"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <BasicFields prefix="con" value={basics} onChange={setBasics} />
        <Field label="지금 남은 수량" htmlFor="con-left" optional>
          <CountInput
            id="con-left"
            value={left}
            onChange={setLeft}
            unit={basics.unit.trim() || undefined}
          />
        </Field>
      </form>
    </BottomSheet>
  );
}

function EditConsumableSheet({
  item,
  onClose,
  onSaved,
  onRemoved,
}: {
  item: Consumable;
  onClose: () => void;
  onSaved: () => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [consumable] = useState(item);
  const [basics, setBasics] = useState<Basics>({
    name: item.name,
    sku: item.sku_or_model ?? "",
    unit: item.unit,
    threshold: String(item.low_stock_threshold),
  });
  const [note, setNote] = useState(item.note ?? "");

  const save = useWriteMutation({
    mutationFn: () => {
      const patch: ConsumablePatch = {};
      const name = basics.name.trim();
      const sku = basics.sku.trim() || null;
      const unit = basics.unit.trim();
      const nextNote = note.trim() || null;
      if (name !== consumable.name) patch.name = name;
      if (sku !== (consumable.sku_or_model ?? null)) patch.sku_or_model = sku;
      if (unit !== consumable.unit) patch.unit = unit;
      if (Number(basics.threshold) !== consumable.low_stock_threshold)
        patch.low_stock_threshold = Number(basics.threshold);
      if (nextNote !== (consumable.note ?? null)) patch.note = nextNote;
      return Object.keys(patch).length === 0
        ? Promise.resolve(null)
        : patchConsumable(consumable, patch);
    },
    onSuccess: async (saved) => {
      if (saved) keepConsumable(qc, saved);
      onSaved();
      toast(saved ? "소모품 정보를 저장했어요." : "바뀐 내용이 없어요.");
      if (saved) await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });
  const archive = useArchive("consumable", onRemoved);
  const remove = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.DELETE("/api/v1/consumables/{consumable_id}", {
          params: {
            path: { consumable_id: consumable.id },
            header: { "If-Match": `"${consumable.version}"` },
          },
        }),
      ),
    onSuccess: async () => {
      onRemoved();
      toast(`${consumable.name} 삭제했어요.`);
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="소모품 수정"
      footer={
        <SheetFooter
          formId="consumable-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={save.disabled}
        />
      }
    >
      <form
        id="consumable-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <BasicFields prefix="econ" value={basics} onChange={setBasics} />
        <Field label="메모" htmlFor="econ-note" optional>
          <input
            id="econ-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </Field>
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        <div className="-ml-2.5 flex flex-wrap">
          <ConfirmButton
            label="보관"
            confirmLabel="보관하기"
            tone="neutral"
            pending={archive.isPending}
            disabled={archive.disabled}
            onConfirm={() => archive.mutate({ item: consumable, ended: true })}
          />
          <ConfirmButton
            label="삭제"
            confirmLabel="정말 삭제"
            pendingLabel="삭제 중..."
            pending={remove.isPending}
            disabled={remove.disabled}
            onConfirm={() => remove.mutate()}
          />
        </div>
        <p className="text-xs text-[var(--text-muted)]">
          보관하면 목록과 교체 알림에서 빠지고 기록은 남아요. 언제든 다시 쓸 수 있어요.
        </p>
      </div>
    </BottomSheet>
  );
}
