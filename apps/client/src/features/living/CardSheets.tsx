import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatCardPan, sanitizeKrwInput, todaySeoul } from "../../shared/format";
import { invalidateFinancial } from "../../shared/invalidations";
import { OwnerSelect, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import {
  paymentFields,
  PaymentMethodSelect,
  paymentSelection,
  PaymentSwitchPanel,
} from "../../shared/PaymentMethods";
import { useToast } from "../../shared/ToastProvider";
import { Choice, ConfirmButton, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { useAuth } from "../auth/AuthProvider";
import {
  cardTail,
  expiryDigits,
  formatExpiry,
  NO_CARD_NUMBER,
  readCardNumber,
  type CardNumberDraft,
} from "./cardNumber";

type Card = components["schemas"]["CardResponse"];

const TYPES: Array<{ value: Card["card_type"]; label: string }> = [
  { value: "credit", label: "신용카드" },
  { value: "debit", label: "체크카드" },
];

interface Draft {
  issuer: string;
  product: string;
  alias: string;
  type: Card["card_type"];
  ownerId: string;
  day: string;
  account: string;
  fee: string;
  note: string;
}

function draftOf(card?: Card): Draft {
  return {
    issuer: card?.issuer_name ?? "",
    product: card?.product_name ?? "",
    alias: card?.alias ?? "",
    type: card?.card_type ?? "credit",
    ownerId: card?.owner_member_id ?? "",
    day: card?.settlement_day ? String(card.settlement_day) : "",
    account: paymentSelection({ account_id: card?.settlement_account_id }),
    fee: card?.annual_fee_krw ?? "",
    note: card?.note ?? "",
  };
}

function bodyOf(draft: Draft, ownerId: string) {
  return {
    owner_member_id: ownerId,
    issuer_name: draft.issuer.trim(),
    product_name: draft.product.trim(),
    alias: draft.alias.trim() || null,
    card_type: draft.type,
    settlement_day: Number(draft.day) || null,
    settlement_account_id: paymentFields(draft.account).account_id,
    annual_fee_krw: sanitizeKrwInput(draft.fee) || null,
    note: draft.note.trim() || null,
  };
}

export function CreateCardSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (cardId: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [draft, setDraft] = useState(() => draftOf());
  const [number, setNumber] = useState(NO_CARD_NUMBER);
  // Saved already when only the number failed; saving again must not add a second card.
  const [created, setCreated] = useState<{ id: string; version: number } | null>(null);
  const ownerId = draft.ownerId || member?.member_id || people?.find((p) => p.active)?.id || "";

  useEffect(() => {
    if (open) return;
    setNumber(NO_CARD_NUMBER);
    setCreated(null);
  }, [open]);
  // Listed already although its number is still missing, so nobody adds it once more.
  useEffect(() => {
    if (created) void invalidateFinancial(qc, [["cards"]]);
  }, [created, qc]);
  const close = () => {
    if (created) setDraft(draftOf());
    onClose();
  };

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const details = number.pan || number.expiry || number.cvc ? readCardNumber(number) : null;
      const card =
        created ??
        (await apiCall(() =>
          apiClient.POST("/api/v1/cards", {
            params: { header: { "Idempotency-Key": newIdempotencyKey() } },
            body: bodyOf(draft, ownerId),
          }),
        ));
      try {
        if (details) await saveNumber(card, details);
      } catch (err) {
        setCreated({ id: card.id, version: card.version });
        throw err;
      }
      return card.id;
    },
    onSuccess: (id) => {
      setDraft(draftOf());
      setNumber(NO_CARD_NUMBER);
      setCreated(null);
      toast("카드를 추가했어요.");
      onCreated(id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={open}
      onClose={close}
      title="카드 추가"
      footer={
        <SheetFooter
          formId="card-create"
          submitLabel={created ? "번호 저장" : "저장"}
          pending={mutation.isPending}
          disabled={mutation.disabled}
        >
          {created && (
            <p role="status" className="text-[var(--warning)]">
              카드는 추가했어요. 카드번호만 아직 저장하지 못했어요.
            </p>
          )}
        </SheetFooter>
      }
    >
      <form
        id="card-create"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        {created ? (
          <NumberFields prefix="c" draft={number} onChange={setNumber} required />
        ) : (
          <CardFields prefix="c" draft={{ ...draft, ownerId }} onChange={setDraft}>
            <NumberFields prefix="c" draft={number} onChange={setNumber} />
          </CardFields>
        )}
      </form>
    </BottomSheet>
  );
}

/** Mounted per card and keeps the version it opened with, so a later change ends in a 409. */
export function EditCardSheet({
  card: opened,
  changeNumber = false,
  onClose,
  onSaved,
  onRemoved,
}: {
  card: Card;
  /** Opens with the number ready to be typed. */
  changeNumber?: boolean;
  onClose: () => void;
  onSaved: () => void;
  onRemoved: () => void;
}) {
  const { toast } = useToast();
  const [card, setCard] = useState(opened);
  const [draft, setDraft] = useState(() => draftOf(opened));
  const [number, setNumber] = useState(NO_CARD_NUMBER);
  const [numberAction, setNumberAction] = useState<"keep" | "change" | "clear">(
    changeNumber ? "change" : "keep",
  );
  const [ending, setEnding] = useState(false);
  const onError = (err: unknown) => toast({ message: errorMessageKo(err), tone: "error" });

  const saveMutation = useWriteMutation({
    mutationFn: async () => {
      const details = numberAction === "change" ? readCardNumber(number) : null;
      const before = bodyOf(draftOf(card), card.owner_member_id);
      const after = bodyOf(draft, draft.ownerId);
      const changes = Object.entries(after).filter(
        ([key, value]) => value !== before[key as keyof typeof before],
      );
      let current = card;
      if (changes.length > 0) {
        current = await apiCall(() =>
          apiClient.PATCH("/api/v1/cards/{card_id}", {
            params: cardParams(card),
            body: { ...Object.fromEntries(changes), closure_ack: false },
          }),
        );
        // Kept in case the number fails, so saving again continues from here.
        setCard(current);
      }
      if (details) await saveNumber(current, details);
      if (numberAction === "clear") {
        await apiCall(() =>
          apiClient.DELETE("/api/v1/cards/{card_id}/stored-details", {
            params: cardParams(current),
          }),
        );
      }
      return changes.length > 0 || numberAction !== "keep";
    },
    onSuccess: (changed) => {
      toast(changed ? "카드 정보를 저장했어요." : "바뀐 내용이 없어요.");
      onSaved();
    },
    onError,
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() => apiClient.DELETE("/api/v1/cards/{card_id}", { params: cardParams(card) })),
    onSuccess: () => {
      toast("카드를 삭제했어요.");
      onRemoved();
    },
    onError,
  });

  const archiveMutation = useWriteMutation({
    mutationFn: async (links: components["schemas"]["PaymentLinksResponse"]) => {
      if (links.resource_id !== card.id || links.as_of_date !== todaySeoul())
        throw new Error("연결 내역을 다시 확인해 주세요.");
      const acknowledged = links.requires_confirmation;
      return apiCall(() =>
        apiClient.POST("/api/v1/cards/{card_id}/archive", {
          params: cardParams(card),
          body: {
            ended_on: links.as_of_date,
            closure_ack: acknowledged,
            ...(acknowledged ? { usage_digest: links.usage_digest } : {}),
          },
        }),
      );
    },
    onSuccess: () => {
      toast("카드 사용을 종료했어요. 지난 기록은 남아 있어요.");
      onRemoved();
    },
    onError,
  });

  const busy = saveMutation.disabled || deleteMutation.disabled || archiveMutation.disabled;
  return (
    <BottomSheet
      open
      onClose={onClose}
      title="카드 수정"
      footer={
        <SheetFooter
          formId="card-edit"
          submitLabel="저장"
          pending={saveMutation.isPending}
          disabled={busy}
        />
      }
    >
      <form
        id="card-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          saveMutation.mutate();
        }}
      >
        <CardFields prefix="ec" draft={draft} onChange={setDraft}>
          {numberAction === "change" ? (
            <div>
              <NumberFields prefix="ec" draft={number} onChange={setNumber} required focusOnMount />
              {card.has_stored_details && (
                <button
                  type="button"
                  className="sb-btn-ghost -ml-2.5"
                  onClick={() => {
                    setNumber(NO_CARD_NUMBER);
                    setNumberAction("keep");
                  }}
                >
                  저장된 번호 그대로 두기
                </button>
              )}
            </div>
          ) : (
            <Field
              label="카드번호"
              hint={numberAction === "clear" && "저장하면 카드번호와 유효기간, CVC가 지워져요."}
            >
              <div className="-my-1.5 -ml-2.5 flex flex-wrap items-center">
                {card.has_stored_details && numberAction === "keep" && (
                  <span className="mr-1 ml-2.5 font-medium tabular-nums">
                    •••• {cardTail(card)}
                  </span>
                )}
                <button
                  type="button"
                  className="sb-btn-ghost text-[var(--accent-text)]"
                  onClick={() => setNumberAction("change")}
                >
                  {card.has_stored_details ? "바꾸기" : "번호 추가"}
                </button>
                {card.has_stored_details && (
                  <button
                    type="button"
                    className="sb-btn-ghost"
                    onClick={() => setNumberAction(numberAction === "clear" ? "keep" : "clear")}
                  >
                    {numberAction === "clear" ? "지우지 않기" : "지우기"}
                  </button>
                )}
              </div>
            </Field>
          )}
        </CardFields>
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        {ending ? (
          <>
            <PaymentSwitchPanel
              source={{ source_kind: "card", source_id: card.id }}
              disabled={busy}
              onArchive={(links) => archiveMutation.mutate(links)}
            />
            <button type="button" className="sb-btn-ghost" onClick={() => setEnding(false)}>
              종료하지 않기
            </button>
          </>
        ) : (
          <div className="-ml-2.5 flex flex-wrap">
            <button type="button" className="sb-btn-ghost" onClick={() => setEnding(true)}>
              사용 종료
            </button>
            <ConfirmButton
              label="삭제"
              confirmLabel="정말 삭제"
              pendingLabel="삭제 중..."
              pending={deleteMutation.isPending}
              disabled={busy}
              onConfirm={() => deleteMutation.mutate()}
            />
          </div>
        )}
      </div>
    </BottomSheet>
  );
}

const cardParams = (card: { id: string; version: number }) => ({
  path: { card_id: card.id },
  header: { "If-Match": `"${card.version}"` },
});

function saveNumber(
  card: { id: string; version: number },
  body: components["schemas"]["CardStoredDetailsInput"],
) {
  return apiCall(() =>
    apiClient.PUT("/api/v1/cards/{card_id}/stored-details", {
      params: cardParams(card),
      body,
    }),
  );
}

function CardFields({
  prefix,
  draft,
  onChange,
  children,
}: {
  prefix: string;
  draft: Draft;
  onChange: (next: Draft) => void;
  /** The number, placed after what is printed on the front of the card. */
  children: ReactNode;
}) {
  const { data: people } = useHouseholdPeople();
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label="카드사" htmlFor={`${prefix}-issuer`}>
          <input
            id={`${prefix}-issuer`}
            required
            value={draft.issuer}
            onChange={(e) => set({ issuer: e.target.value })}
            placeholder="현대카드"
            className="sb-input"
          />
        </Field>
        <Field label="카드 이름" htmlFor={`${prefix}-name`}>
          <input
            id={`${prefix}-name`}
            required
            value={draft.product}
            onChange={(e) => set({ product: e.target.value })}
            placeholder="제로 에디션"
            className="sb-input"
          />
        </Field>
      </div>
      <Field label="부르는 이름" htmlFor={`${prefix}-alias`} optional>
        <input
          id={`${prefix}-alias`}
          value={draft.alias}
          onChange={(e) => set({ alias: e.target.value })}
          placeholder="생활비 카드"
          className="sb-input"
        />
      </Field>
      <Field label="종류">
        <Choice
          label="종류"
          options={TYPES}
          value={draft.type}
          onChange={(type) => set({ type })}
        />
      </Field>
      {children}
      <div className="grid grid-cols-2 gap-3">
        <Field label="결제일" htmlFor={`${prefix}-day`} optional>
          <select
            id={`${prefix}-day`}
            value={draft.day}
            onChange={(e) => set({ day: e.target.value })}
            className="sb-input"
          >
            <option value="">정하지 않음</option>
            {Array.from({ length: 31 }, (_, idx) => (
              <option key={idx} value={String(idx + 1)}>
                매월 {idx + 1}일
              </option>
            ))}
          </select>
        </Field>
        <Field label="명의" htmlFor={`${prefix}-owner`}>
          <OwnerSelect
            id={`${prefix}-owner`}
            people={people}
            value={draft.ownerId}
            onChange={(ownerId) => set({ ownerId })}
            allowJoint={false}
          />
        </Field>
      </div>
      <PaymentMethodSelect
        accountOnly
        value={draft.account}
        onChange={(account) => set({ account })}
      />
      <Field label="연회비" htmlFor={`${prefix}-fee`} optional>
        <MoneyInput id={`${prefix}-fee`} value={draft.fee} onChange={(fee) => set({ fee })} />
      </Field>
      <Field label="메모" htmlFor={`${prefix}-note`} optional>
        <input
          id={`${prefix}-note`}
          value={draft.note}
          onChange={(e) => set({ note: e.target.value })}
          className="sb-input"
        />
      </Field>
    </>
  );
}

function NumberFields({
  prefix,
  draft,
  onChange,
  required = false,
  focusOnMount = false,
}: {
  prefix: string;
  draft: CardNumberDraft;
  onChange: (next: CardNumberDraft) => void;
  required?: boolean;
  focusOnMount?: boolean;
}) {
  const first = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    if (focusOnMount) first.current?.focus();
  }, [focusOnMount]);
  const set = (patch: Partial<CardNumberDraft>) => onChange({ ...draft, ...patch });
  return (
    <div className="space-y-4">
      <Field
        label="카드번호"
        htmlFor={`${prefix}-pan`}
        hint="서버에 암호화해서 보관하고 목록에는 끝 네 자리만 보여요."
        optional={!required}
      >
        <input
          ref={first}
          id={`${prefix}-pan`}
          inputMode="numeric"
          autoComplete="off"
          required={required}
          value={formatCardPan(draft.pan)}
          onChange={(e) => set({ pan: e.target.value.replace(/\D/g, "").slice(0, 19) })}
          className="sb-input tabular-nums"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="유효기간" htmlFor={`${prefix}-expiry`} optional={!required}>
          <input
            id={`${prefix}-expiry`}
            inputMode="numeric"
            autoComplete="off"
            required={required}
            value={formatExpiry(draft.expiry)}
            onChange={(e) => set({ expiry: expiryDigits(e.target.value) })}
            placeholder="월/연도"
            className="sb-input tabular-nums"
          />
        </Field>
        <Field label="CVC" htmlFor={`${prefix}-cvc`} optional>
          <input
            id={`${prefix}-cvc`}
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            value={draft.cvc}
            onChange={(e) => set({ cvc: e.target.value.replace(/\D/g, "") })}
            className="sb-input tabular-nums"
          />
        </Field>
      </div>
    </div>
  );
}
