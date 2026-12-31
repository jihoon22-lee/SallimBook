import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { DocumentSection } from "../../shared/DocumentSection";
import {
  daysBetween,
  formatDateKo,
  formatDaysLeftKo,
  formatKrw,
  todaySeoul,
} from "../../shared/format";
import { invalidateHomecare } from "../../shared/invalidations";
import { useToast } from "../../shared/ToastProvider";
import {
  ConfirmButton,
  Fact,
  Facts,
  Field,
  MoneyInput,
  Row,
  Rows,
  SheetFooter,
  Status,
} from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { homecareErrorKo, keepSaved, useRequestKey } from "./actions";
import { patchAppliance, useArchive } from "./archive";
import { cadenceKo, dueNote, type Appliance } from "./homecare";
import { patchLink } from "./LinkSheets";
import {
  appliancesOptions,
  consumablesOptions,
  offLinksOptions,
  replacementsOptions,
} from "./queries";

type AppliancePatch = components["schemas"]["AppliancePatch"];

/** Everything about one appliance: warranty, what it uses, and its papers. */
export function ApplianceSheet({
  item,
  onClose,
  onLink,
}: {
  item: Appliance;
  onClose: () => void;
  onLink: () => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <ApplianceDetail
        item={item}
        onClose={onClose}
        onEdit={() => setEditing(true)}
        onLink={onLink}
      />
      {editing && (
        <EditApplianceSheet item={item} onClose={() => setEditing(false)} onRemoved={onClose} />
      )}
    </>
  );
}

function ApplianceDetail({
  item,
  onClose,
  onEdit,
  onLink,
}: {
  item: Appliance;
  onClose: () => void;
  onEdit: () => void;
  onLink: () => void;
}) {
  const today = todaySeoul();
  const replacements = useQuery(replacementsOptions);
  const uses = (replacements.data?.items ?? []).filter((link) => link.appliance_id === item.id);
  const { warranty_until: warranty, warranty_status: covered } = item;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={item.name}
      subtitle={[item.manufacturer, item.model].filter(Boolean).join(" ") || undefined}
      action={
        <button type="button" className="sb-btn-ghost" onClick={onEdit}>
          수정
        </button>
      }
    >
      <Facts>
        <Fact label="보증 만료">
          {warranty ? (
            <>
              {formatDateKo(warranty)}
              <span className="ml-2 font-normal text-[var(--text-muted)]">
                {covered === "expired"
                  ? "끝났어요"
                  : formatDaysLeftKo(daysBetween(today, warranty))}
              </span>
            </>
          ) : (
            "미입력"
          )}
        </Fact>
        <Fact label="구입일">{item.purchased_on ? formatDateKo(item.purchased_on) : "미입력"}</Fact>
        {item.seller && <Fact label="산 곳">{item.seller}</Fact>}
        {item.purchase_price_krw && (
          <Fact label="구입 금액">{formatKrw(item.purchase_price_krw)}</Fact>
        )}
        {item.location && <Fact label="위치">{item.location}</Fact>}
        {item.note && <Fact label="메모">{item.note}</Fact>}
      </Facts>

      <section className="mt-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold text-[var(--text)]">소모품</h3>
          <button
            type="button"
            className="sb-btn-ghost -mr-2.5 text-[var(--accent-text)]"
            onClick={onLink}
          >
            소모품 연결
          </button>
        </div>
        {uses.length > 0 ? (
          <Rows label="소모품">
            {uses.map((link) => (
              <Row
                key={link.id}
                to={`/homecare?tab=due&focus=${link.id}`}
                title={link.consumable_name}
                sub={[
                  cadenceKo(link),
                  dueNote(link.next_check_on, today),
                  link.stock_quantity === 0 && <Status tone="warning">재고 없음</Status>,
                ]}
                chevron
              />
            ))}
          </Rows>
        ) : replacements.data ? (
          <p className="text-xs text-[var(--text-muted)]">
            필터처럼 갈아 주는 것을 연결해 두면 바꿀 때를 챙겨 드려요.
          </p>
        ) : (
          replacements.isLoading && <div aria-hidden className="sb-skeleton h-12" />
        )}
        <OffLinks applianceId={item.id} />
      </section>

      <div className="mt-4">
        <DocumentSection targetKind="appliance" targetId={item.id} title="서류" compact />
      </div>
    </BottomSheet>
  );
}

/** Replacements that were turned off, with a way back. */
function OffLinks({ applianceId }: { applianceId: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const off = useQuery(offLinksOptions);
  const consumables = useQuery(consumablesOptions);
  const links = (off.data?.items ?? []).filter((link) => link.appliance_id === applianceId);
  const nameOf = (id: string) => consumables.data?.items.find((item) => item.id === id)?.name;

  const turnOn = useWriteMutation({
    mutationFn: (link: (typeof links)[number]) => patchLink(link, { active: true }),
    onSuccess: async (_saved, link) => {
      toast(`${nameOf(link.consumable_id) ?? "소모품"} 교체를 다시 챙겨요.`);
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });

  if (links.length === 0 || !consumables.data) return null;
  return (
    <Rows label="챙기지 않는 소모품">
      {links.map((link) => (
        <Row
          key={link.id}
          title={nameOf(link.consumable_id) ?? "보관한 소모품"}
          sub="지금은 챙기지 않아요"
          end={
            <button
              type="button"
              className="sb-btn-secondary shrink-0"
              aria-label={`${nameOf(link.consumable_id) ?? "소모품"} 다시 챙기기`}
              disabled={turnOn.disabled}
              onClick={() => turnOn.mutate(link)}
            >
              다시 챙기기
            </button>
          }
        />
      ))}
    </Rows>
  );
}

interface ApplianceInput {
  name: string;
  manufacturer: string;
  model: string;
  location: string;
  purchasedOn: string;
  warrantyUntil: string;
}

function ApplianceFields({
  prefix,
  value,
  onChange,
}: {
  prefix: "app" | "eapp";
  value: ApplianceInput;
  onChange: (next: ApplianceInput) => void;
}) {
  const text = (id: string, key: keyof ApplianceInput, label: string, placeholder?: string) => (
    <Field label={label} htmlFor={`${prefix}-${id}`} optional>
      <input
        id={`${prefix}-${id}`}
        maxLength={120}
        value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        placeholder={placeholder}
        className="sb-input"
      />
    </Field>
  );
  const date = (id: string, key: keyof ApplianceInput, label: string, max?: string) => (
    <Field label={label} htmlFor={`${prefix}-${id}`} optional>
      <input
        id={`${prefix}-${id}`}
        type="date"
        max={max}
        value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        className="sb-input"
      />
    </Field>
  );
  return (
    <>
      <Field label="이름" htmlFor={`${prefix}-name`}>
        <input
          id={`${prefix}-name`}
          required
          maxLength={120}
          value={value.name}
          onChange={(e) => onChange({ ...value, name: e.target.value })}
          placeholder="거실 공기청정기"
          className="sb-input"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        {date("on", "purchasedOn", "구입일", todaySeoul())}
        {date("war", "warrantyUntil", "보증 만료일")}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {text("mfr", "manufacturer", "제조사")}
        {text("mod", "model", "모델명")}
      </div>
      {text("loc", "location", "위치", "거실")}
    </>
  );
}

const orNull = (value: string) => value.trim() || null;

export function AddApplianceSheet({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (appliance: Appliance) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const requestKey = useRequestKey();
  const [input, setInput] = useState<ApplianceInput>({
    name: "",
    manufacturer: "",
    model: "",
    location: "",
    purchasedOn: "",
    warrantyUntil: "",
  });

  const mutation = useWriteMutation({
    mutationFn: () => {
      const body = {
        name: input.name.trim(),
        manufacturer: orNull(input.manufacturer),
        model: orNull(input.model),
        location: orNull(input.location),
        purchased_on: input.purchasedOn || null,
        warranty_until: input.warrantyUntil || null,
      };
      return apiCall(() =>
        apiClient.POST("/api/v1/appliances", {
          params: { header: { "Idempotency-Key": requestKey.of(body) } },
          body,
        }),
      );
    },
    onSuccess: async (created) => {
      onSaved(created);
      await invalidateHomecare(qc);
    },
    onError: (err) => toast({ message: homecareErrorKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="가전 추가"
      footer={
        <SheetFooter
          formId="appliance-add"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="appliance-add"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <ApplianceFields prefix="app" value={input} onChange={setInput} />
        <p className="sb-hint">영수증과 설명서는 저장한 뒤 이 가전을 눌러 첨부할 수 있어요.</p>
      </form>
    </BottomSheet>
  );
}

function EditApplianceSheet({
  item,
  onClose,
  onRemoved,
}: {
  item: Appliance;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [appliance] = useState(item);
  const [input, setInput] = useState<ApplianceInput>({
    name: appliance.name,
    manufacturer: appliance.manufacturer ?? "",
    model: appliance.model ?? "",
    location: appliance.location ?? "",
    purchasedOn: appliance.purchased_on ?? "",
    warrantyUntil: appliance.warranty_until ?? "",
  });
  const [seller, setSeller] = useState(appliance.seller ?? "");
  const [price, setPrice] = useState(appliance.purchase_price_krw ?? "");
  const [note, setNote] = useState(appliance.note ?? "");
  const fail = (err: unknown) => toast({ message: homecareErrorKo(err), tone: "error" });

  const save = useWriteMutation({
    mutationFn: () => {
      const next = {
        manufacturer: orNull(input.manufacturer),
        model: orNull(input.model),
        location: orNull(input.location),
        purchased_on: input.purchasedOn || null,
        warranty_until: input.warrantyUntil || null,
        seller: orNull(seller),
        purchase_price_krw: price || null,
        note: orNull(note),
      };
      const patch: AppliancePatch = Object.fromEntries(
        Object.entries(next).filter(
          ([key, value]) => value !== (appliance[key as keyof typeof next] ?? null),
        ),
      );
      if (input.name.trim() !== appliance.name) patch.name = input.name.trim();
      return Object.keys(patch).length === 0
        ? Promise.resolve(null)
        : patchAppliance(appliance, patch);
    },
    onSuccess: async (saved) => {
      if (saved) keepSaved(qc, appliancesOptions, saved);
      onClose();
      toast(saved ? "가전 정보를 저장했어요." : "바뀐 내용이 없어요.");
      if (saved) await invalidateHomecare(qc);
    },
    onError: fail,
  });
  const archive = useArchive("appliance", onRemoved);
  const remove = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.DELETE("/api/v1/appliances/{appliance_id}", {
          params: {
            path: { appliance_id: appliance.id },
            header: { "If-Match": `"${appliance.version}"` },
          },
        }),
      ),
    onSuccess: async () => {
      onRemoved();
      toast(`${appliance.name} 삭제했어요.`);
      await invalidateHomecare(qc);
    },
    onError: fail,
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="가전 수정"
      footer={
        <SheetFooter
          formId="appliance-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={save.disabled}
        />
      }
    >
      <form
        id="appliance-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <ApplianceFields prefix="eapp" value={input} onChange={setInput} />
        <div className="grid grid-cols-2 gap-3">
          <Field label="산 곳" htmlFor="eapp-seller" optional>
            <input
              id="eapp-seller"
              maxLength={120}
              value={seller}
              onChange={(e) => setSeller(e.target.value)}
              className="sb-input"
            />
          </Field>
          <Field label="구입 금액" htmlFor="eapp-price" optional>
            <MoneyInput id="eapp-price" value={price} onChange={setPrice} />
          </Field>
        </div>
        <Field label="메모" htmlFor="eapp-note" optional>
          <input
            id="eapp-note"
            maxLength={2000}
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
            onConfirm={() => archive.mutate({ item: appliance, ended: true })}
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
          보관하면 목록과 교체 알림에서 빠지고 기록과 서류는 남아요. 언제든 다시 쓸 수 있어요.
        </p>
      </div>
    </BottomSheet>
  );
}
