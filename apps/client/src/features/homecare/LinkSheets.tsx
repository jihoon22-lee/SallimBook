import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatDayKo } from "../../shared/format";
import { invalidateHomecare } from "../../shared/invalidations";
import { useToast } from "../../shared/ToastProvider";
import { ConfirmButton, Field, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { homecareErrorKo, keepSaved, useRequestKey } from "./actions";
import { ConsumableField, consumableIdOf, type PickedConsumable } from "./ConsumableField";
import { CadenceField, cadenceBody, CountInput, validCadence, type Cadence } from "./fields";
import { byName, type Replacement } from "./homecare";
import { appliancesOptions, offLinksOptions, replacementsOptions } from "./queries";

type LinkPatch = components["schemas"]["ApplianceConsumablePatch"];

export function patchLink(link: { id: string; version: number }, body: LinkPatch) {
  return apiCall(() =>
    apiClient.PATCH("/api/v1/appliance-consumables/{link_id}", {
      params: { path: { link_id: link.id }, header: { "If-Match": `"${link.version}"` } },
      body,
    }),
  );
}

/** Which appliance uses which consumable, and how often it is replaced. */
export function AddLinkSheet({
  applianceId = "",
  consumableId = "",
  onClose,
  onSaved,
}: {
  applianceId?: string;
  consumableId?: string;
  onClose: () => void;
  onSaved: (linkId: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const appliances = useQuery(appliancesOptions);
  const off = useQuery(offLinksOptions);
  const requestKey = useRequestKey();

  const [appliance, setAppliance] = useState(applianceId);
  const [consumable, setConsumable] = useState<PickedConsumable>({ id: consumableId, newName: "" });
  const [cadence, setCadence] = useState<Cadence>({ unit: "months", count: "6" });
  const [perTime, setPerTime] = useState("1");
  const [nextOn, setNextOn] = useState("");

  const appliancesInUse = byName(
    (appliances.data?.items ?? []).filter((row) => row.status === "active"),
  );

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const target = await consumableIdOf(consumable, requestKey);
      const schedule = {
        ...cadenceBody(cadence),
        quantity_per_replacement: Number(perTime),
        next_check_override: nextOn || null,
      };
      // One that was turned off continues with its history.
      const before = off.data?.items.find(
        (link) => link.appliance_id === appliance && link.consumable_id === target,
      );
      if (before) return patchLink(before, { ...schedule, active: true });
      return apiCall(() =>
        apiClient.POST("/api/v1/appliance-consumables", {
          body: { ...schedule, appliance_id: appliance, consumable_id: target, active: true },
        }),
      );
    },
    onSuccess: async (link) => {
      onSaved(link.id);
      toast("교체 주기를 저장했어요.");
      await invalidateHomecare(qc);
    },
    onError: (err) => {
      toast({ message: homecareErrorKo(err), tone: "error" });
      void invalidateHomecare(qc);
    },
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="교체 주기 추가"
      footer={
        <SheetFooter
          formId="link-add"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled || !validCadence(cadence) || Number(perTime) < 1}
        />
      }
    >
      <form
        id="link-add"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <Field
          label="가전"
          htmlFor="lk-app"
          hint={
            appliances.data && appliancesInUse.length === 0
              ? "아직 등록한 가전이 없어요. 가전 탭에서 먼저 추가해 주세요."
              : undefined
          }
        >
          <select
            id="lk-app"
            required
            value={appliance}
            onChange={(e) => setAppliance(e.target.value)}
            className="sb-input"
          >
            <option value="">골라 주세요</option>
            {appliancesInUse.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </Field>
        <ConsumableField prefix="lk" value={consumable} onChange={setConsumable} />
        <CadenceField id="lk-cnt" value={cadence} onChange={setCadence} />
        <div className="grid grid-cols-2 items-start gap-3">
          <Field label="한 번에 쓰는 수량" htmlFor="lk-qty">
            <CountInput id="lk-qty" required value={perTime} onChange={setPerTime} />
          </Field>
          <Field label="다음 교체일" htmlFor="lk-next" optional>
            <input
              id="lk-next"
              type="date"
              value={nextOn}
              onChange={(e) => setNextOn(e.target.value)}
              className="sb-input"
            />
          </Field>
        </div>
        <p className="sb-hint !-mt-2">
          다음 교체일을 비워 두면 교체를 처음 기록한 날부터 계산해요.
        </p>
      </form>
    </BottomSheet>
  );
}

export function EditLinkSheet({
  item,
  onClose,
  onSaved,
  onRemoved,
}: {
  item: Replacement;
  onClose: () => void;
  onSaved: () => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [link] = useState(item);
  const [cadence, setCadence] = useState<Cadence>({
    unit: link.interval_unit,
    count: String(link.interval_count ?? 6),
  });
  const [perTime, setPerTime] = useState(String(link.quantity_per_replacement));
  const [nextOn, setNextOn] = useState(link.next_check_on ?? "");
  const [note, setNote] = useState(link.note ?? "");
  const fail = (err: unknown) => toast({ message: homecareErrorKo(err), tone: "error" });

  const save = useWriteMutation({
    mutationFn: () => {
      const next = cadenceBody(cadence);
      const patch: LinkPatch = {};
      if (
        next.interval_unit !== link.interval_unit ||
        next.interval_count !== (link.interval_count ?? null)
      )
        Object.assign(patch, next);
      if (Number(perTime) !== link.quantity_per_replacement)
        patch.quantity_per_replacement = Number(perTime);
      // The date shown may be computed; only one the user moves becomes a fixed date.
      if (nextOn !== (link.next_check_on ?? "")) patch.next_check_override = nextOn || null;
      if ((note.trim() || null) !== (link.note ?? null)) patch.note = note.trim() || null;
      return Object.keys(patch).length === 0 ? Promise.resolve(null) : patchLink(link, patch);
    },
    onSuccess: async (saved) => {
      if (saved) keepSaved(qc, replacementsOptions, saved);
      onSaved();
      toast(saved ? "교체 주기를 저장했어요." : "바뀐 내용이 없어요.");
      if (saved) await invalidateHomecare(qc);
    },
    onError: fail,
  });
  const turnOff = useWriteMutation({
    mutationFn: () => patchLink(link, { active: false }),
    onSuccess: async () => {
      onRemoved();
      toast(
        `${link.consumable_name} 교체를 더 챙기지 않아요. ${link.appliance_name}에서 다시 켤 수 있어요.`,
      );
      await invalidateHomecare(qc);
    },
    onError: fail,
  });
  const remove = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.DELETE("/api/v1/appliance-consumables/{link_id}", {
          params: {
            path: { link_id: link.id },
            header: { "If-Match": `"${link.version}"` },
          },
        }),
      ),
    onSuccess: async () => {
      onRemoved();
      toast("교체 주기를 삭제했어요.");
      await invalidateHomecare(qc);
    },
    onError: fail,
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="교체 주기 수정"
      subtitle={`${link.consumable_name}, ${link.appliance_name}`}
      footer={
        <SheetFooter
          formId="link-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={save.disabled || !validCadence(cadence) || Number(perTime) < 1}
        />
      }
    >
      <form
        id="link-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <CadenceField id="elk-cnt" value={cadence} onChange={setCadence} />
        <Field
          label="다음 교체일"
          htmlFor="elk-next"
          hint={
            link.last_replaced_on
              ? `마지막 교체는 ${formatDayKo(link.last_replaced_on)}이에요. 비워 두면 그날부터 주기로 계산해요.`
              : "비워 두면 교체를 처음 기록한 날부터 계산해요."
          }
          optional
        >
          <input
            id="elk-next"
            type="date"
            value={nextOn}
            onChange={(e) => setNextOn(e.target.value)}
            className="sb-input"
          />
        </Field>
        <Field label="한 번에 쓰는 수량" htmlFor="elk-qty">
          <CountInput
            id="elk-qty"
            required
            value={perTime}
            onChange={setPerTime}
            unit={link.unit}
          />
        </Field>
        <Field label="메모" htmlFor="elk-note" optional>
          <input
            id="elk-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </Field>
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        <div className="-ml-2.5 flex flex-wrap">
          <ConfirmButton
            label="그만 챙기기"
            confirmLabel="목록에서 빼기"
            tone="neutral"
            pending={turnOff.isPending}
            disabled={turnOff.disabled}
            onConfirm={() => turnOff.mutate()}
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
      </div>
    </BottomSheet>
  );
}
