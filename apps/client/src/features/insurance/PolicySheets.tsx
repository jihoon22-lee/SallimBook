import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import {
  apiCall,
  apiClient,
  errorMessageKo,
  newIdempotencyKey,
  toApiError,
} from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { parseKrwBigInt, sanitizeKrwInput, todaySeoul } from "../../shared/format";
import { OwnerSelect, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { Choice, ConfirmButton, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { useAuth } from "../auth/AuthProvider";
import { POLICY_STATUS_KO, type PolicyStatus } from "./caseLabels";
import { ChangedNotice, Notice } from "./parts";
import { policyTail } from "./policyNumber";
import { createPremiumPlan, linkPremiumPlan, NO_PREMIUM } from "./premium";
import { PremiumFields } from "./PremiumSheet";
import { policyOptions, refreshInsurance, refreshPremiums, useOpened } from "./queries";

type Policy = components["schemas"]["PolicyResponse"];

interface Draft {
  insurer: string;
  product: string;
  insuredId: string;
  holderId: string;
  start: string;
  note: string;
}

const newKeys = () => ({ policy: newIdempotencyKey(), plan: newIdempotencyKey() });

/**
 * A new policy and, when its premium is known, the plan that pays it. The three steps are saved
 * one by one, and one that went through is never sent again.
 */
export function CreatePolicySheet({
  insuredId,
  onClose,
  onCreated,
}: {
  /** Whose policy is missing, when a claim asks for one. */
  insuredId?: string;
  onClose: () => void;
  onCreated: (policyId: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member } = useAuth();
  const [draft, setDraft] = useState<Draft>(() => ({
    insurer: "",
    product: "",
    insuredId: insuredId ?? member?.member_id ?? "",
    holderId: member?.member_id ?? "",
    start: todaySeoul(),
    note: "",
  }));
  const [number, setNumber] = useState("");
  const [premium, setPremium] = useState(NO_PREMIUM);
  // The same answer sent twice keeps its key, so a lost reply cannot add a second record.
  const [keys, setKeys] = useState(newKeys);
  const [saved, setSaved] = useState<{ policyId?: string; planId?: string }>({});
  const withPremium = parseKrwBigInt(premium.amount) > 0n;

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const policyId =
        saved.policyId ??
        (
          await apiCall(() =>
            apiClient.POST("/api/v1/insurance/policies", {
              params: { header: { "Idempotency-Key": keys.policy } },
              body: {
                insurer: draft.insurer.trim(),
                product_name: draft.product.trim(),
                insured_member_id: draft.insuredId || null,
                policyholder_member_id: draft.holderId || null,
                coverage_start: draft.start,
                policy_number: number.trim() || null,
                note: draft.note.trim() || null,
                status: "active",
              },
            }),
          )
        ).id;
      setSaved((before) => ({ ...before, policyId }));
      if (withPremium) {
        const planId =
          saved.planId ??
          (
            await createPremiumPlan(
              { product_name: draft.product, insured_member_id: draft.insuredId || null },
              premium,
              keys.plan,
            )
          ).id;
        setSaved({ policyId, planId });
        await linkPremiumPlan(policyId, planId);
      }
      return policyId;
    },
    onSuccess: async (policyId) => {
      setNumber("");
      await refreshPremiums(qc);
      onCreated(policyId);
      toast(withPremium ? "보험 계약과 보험료 지출을 추가했어요." : "보험 계약을 추가했어요.");
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  // The policy is there already, so leaving now means carrying on without its premium.
  const half = saved.policyId && !mutation.isPending && !mutation.isSuccess ? saved.policyId : null;
  const leave = () => {
    if (!half) return onClose();
    onCreated(half);
    void refreshPremiums(qc);
  };

  return (
    <BottomSheet
      open
      onClose={leave}
      title="보험 계약 추가"
      footer={
        <SheetFooter
          formId="policy-create"
          submitLabel={half ? "다시 시도" : "저장"}
          pending={mutation.isPending}
          disabled={mutation.disabled}
        >
          {half && (
            <button type="button" className="sb-btn-ghost -ml-2.5" onClick={leave}>
              {saved.planId ? "연결하지 않고 마치기" : "보험료 없이 마치기"}
            </button>
          )}
        </SheetFooter>
      }
    >
      <form
        id="policy-create"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        {half && (
          <Notice>
            {saved.planId
              ? "보험 계약과 보험료 지출은 저장했는데 둘을 연결하지 못했어요."
              : "보험 계약은 저장했는데 보험료 지출을 만들지 못했어요."}
          </Notice>
        )}
        <fieldset disabled={Boolean(saved.policyId)} className="min-w-0 space-y-4">
          <PolicyFields
            prefix="ip"
            draft={draft}
            onChange={(next) => {
              setDraft(next);
              setKeys(newKeys());
            }}
          >
            <Field label="증권번호" htmlFor="ip-num" optional>
              <input
                id="ip-num"
                autoComplete="off"
                value={number}
                onChange={(e) => {
                  setNumber(e.target.value);
                  setKeys(newKeys());
                }}
                className="sb-input tabular-nums"
              />
            </Field>
          </PolicyFields>
        </fieldset>
        <fieldset disabled={Boolean(saved.planId)} className="min-w-0 space-y-4">
          <PremiumFields
            prefix="ip"
            optional
            premium={premium}
            onChange={(next) => {
              setPremium(next);
              setKeys((before) => ({ ...before, plan: newIdempotencyKey() }));
            }}
          />
        </fieldset>
      </form>
    </BottomSheet>
  );
}

/** Loads the policy itself, so saving starts from what is stored now. */
export function EditPolicySheet({
  policyId,
  changeNumber,
  onClose,
  onRemoved,
}: {
  policyId: string;
  /** Opens with the number ready to be typed. */
  changeNumber: boolean;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { opened, query, changed } = useOpened(policyOptions(policyId));
  if (opened)
    return (
      <PolicyEditor
        opened={opened}
        changed={changed}
        changeNumber={changeNumber}
        onClose={onClose}
        onRemoved={onRemoved}
      />
    );
  return (
    <BottomSheet open onClose={onClose} title="보험 계약 수정">
      <SheetLoading query={query} />
    </BottomSheet>
  );
}

function PolicyEditor({
  opened,
  changed,
  changeNumber,
  onClose,
  onRemoved,
}: {
  opened: Policy;
  changed: boolean;
  changeNumber: boolean;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft>(() => ({
    insurer: opened.insurer,
    product: opened.product_name,
    insuredId: opened.insured_member_id ?? "",
    holderId: opened.policyholder_member_id ?? "",
    start: opened.coverage_start,
    note: opened.note ?? "",
  }));
  const [end, setEnd] = useState(opened.coverage_end ?? "");
  const [status, setStatus] = useState<PolicyStatus>(opened.status);
  const [paid, setPaid] = useState(opened.premium_paid_before_krw ?? "");
  const [paidThrough, setPaidThrough] = useState(opened.premium_paid_through ?? "");
  const [number, setNumber] = useState("");
  const [numberAction, setNumberAction] = useState<"keep" | "change" | "clear">(
    changeNumber ? "change" : "keep",
  );
  const params = {
    path: { policy_id: opened.id },
    header: { "If-Match": `"${opened.version}"` },
  };

  const save = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/policies/{policy_id}", {
          params,
          body: {
            insurer: draft.insurer.trim(),
            product_name: draft.product.trim(),
            insured_member_id: draft.insuredId || null,
            policyholder_member_id: draft.holderId || null,
            coverage_start: draft.start,
            coverage_end: end || null,
            status,
            premium_paid_before_krw: sanitizeKrwInput(paid) || null,
            premium_paid_through: paidThrough || null,
            note: draft.note.trim() || null,
            ...(numberAction === "clear" ? { policy_number: null } : {}),
            ...(numberAction === "change" && number.trim() ? { policy_number: number.trim() } : {}),
          },
        }),
      ),
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast("보험 계약을 저장했어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const remove = useWriteMutation({
    mutationFn: () =>
      apiCall(() => apiClient.DELETE("/api/v1/insurance/policies/{policy_id}", { params })),
    onSuccess: () => {
      toast("보험 계약을 삭제했어요.");
      onRemoved();
      void refreshInsurance(qc);
    },
    onError: (err) =>
      toast({
        message:
          toApiError(err).code === "INSURANCE_POLICY_IN_USE"
            ? "기록이 이어진 보험은 삭제할 수 없어요. 계약 상태를 종료로 바꾸면 끝난 보험으로 옮겨져요."
            : errorMessageKo(err),
        tone: "error",
      }),
  });
  const outdated = changed && !save.isPending && !save.isSuccess;
  const busy = save.disabled || remove.disabled || outdated;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="보험 계약 수정"
      footer={
        <SheetFooter
          formId="policy-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={busy}
        />
      }
    >
      <form
        id="policy-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {outdated && <ChangedNotice what="보험 계약이" />}
        <PolicyFields
          prefix="eip"
          draft={draft}
          onChange={setDraft}
          dates={
            <Field label="보장 종료일" htmlFor="eip-end" optional>
              <input
                id="eip-end"
                type="date"
                min={draft.start}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                className="sb-input"
              />
            </Field>
          }
        >
          {numberAction === "change" ? (
            <Field label="증권번호" htmlFor="eip-num">
              <NumberInput value={number} onChange={setNumber} />
              {opened.has_number && (
                <button
                  type="button"
                  className="sb-btn-ghost -ml-2.5"
                  onClick={() => {
                    setNumber("");
                    setNumberAction("keep");
                  }}
                >
                  저장된 번호 그대로 두기
                </button>
              )}
            </Field>
          ) : (
            <Field
              label="증권번호"
              hint={numberAction === "clear" && "저장하면 증권번호가 지워져요."}
            >
              <div className="-my-1.5 -ml-2.5 flex flex-wrap items-center">
                {opened.has_number && numberAction === "keep" && (
                  <span className="mr-1 ml-2.5 font-medium tabular-nums">
                    •••• {policyTail(opened.masked_number)}
                  </span>
                )}
                <button
                  type="button"
                  className="sb-btn-ghost text-[var(--accent-text)]"
                  onClick={() => setNumberAction("change")}
                >
                  {opened.has_number ? "바꾸기" : "번호 추가"}
                </button>
                {opened.has_number && (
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
        </PolicyFields>
        <div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="이미 낸 보험료" htmlFor="eip-paid" optional>
              <MoneyInput
                id="eip-paid"
                required={Boolean(paidThrough)}
                value={paid}
                onChange={setPaid}
              />
            </Field>
            <Field label="언제까지 낸 금액" htmlFor="eip-paid-through" optional>
              <input
                id="eip-paid-through"
                type="date"
                max={todaySeoul()}
                required={Boolean(paid)}
                value={paidThrough}
                onChange={(e) => setPaidThrough(e.target.value)}
                className="sb-input"
              />
            </Field>
          </div>
          <p className="sb-hint">그다음 달부터 낸 보험료는 연결한 지출 계획으로 계산해요.</p>
        </div>
        <Field
          label="계약 상태"
          hint={
            status !== "active" &&
            "끝난 보험으로 옮겨지고 한 달 보험료에서 빠져요. 보험료 지출은 지출 계획에서 따로 종료해 주세요."
          }
        >
          <Choice
            label="계약 상태"
            options={(Object.keys(POLICY_STATUS_KO) as PolicyStatus[]).map((value) => ({
              value,
              label: POLICY_STATUS_KO[value],
            }))}
            value={status}
            onChange={setStatus}
          />
        </Field>
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        <div className="-ml-2.5 flex flex-wrap">
          <ConfirmButton
            label="삭제"
            confirmLabel="정말 삭제"
            pendingLabel="삭제 중..."
            pending={remove.isPending}
            disabled={busy}
            onConfirm={() => remove.mutate()}
          />
        </div>
      </div>
    </BottomSheet>
  );
}

/** Asked for by name, so it is ready to be typed in at once. */
function NumberInput({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const ref = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => ref.current?.focus(), []);
  return (
    <input
      id="eip-num"
      ref={ref}
      autoComplete="off"
      required
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="sb-input tabular-nums"
    />
  );
}

function PolicyFields({
  prefix,
  draft,
  onChange,
  dates,
  children,
}: {
  prefix: string;
  draft: Draft;
  onChange: (next: Draft) => void;
  /** Beside the first day of the cover. */
  dates?: ReactNode;
  /** The number, placed after what is printed on the certificate. */
  children: ReactNode;
}) {
  const { data: people } = useHouseholdPeople();
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const start = (
    <Field label="보장 시작일" htmlFor={`${prefix}-start`}>
      <input
        id={`${prefix}-start`}
        type="date"
        required
        value={draft.start}
        onChange={(e) => set({ start: e.target.value })}
        className="sb-input"
      />
    </Field>
  );
  return (
    <>
      <Field label="보험사" htmlFor={`${prefix}-co`}>
        <input
          id={`${prefix}-co`}
          required
          value={draft.insurer}
          onChange={(e) => set({ insurer: e.target.value })}
          placeholder="한빛화재"
          className="sb-input"
        />
      </Field>
      <Field label="상품 이름" htmlFor={`${prefix}-name`}>
        <input
          id={`${prefix}-name`}
          required
          value={draft.product}
          onChange={(e) => set({ product: e.target.value })}
          placeholder="실손의료보험"
          className="sb-input"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="보장받는 사람" htmlFor={`${prefix}-who`}>
          <OwnerSelect
            id={`${prefix}-who`}
            people={people}
            value={draft.insuredId}
            onChange={(insuredId) => set({ insuredId })}
            jointLabel="정하지 않음"
          />
        </Field>
        <Field label="계약한 사람" htmlFor={`${prefix}-holder`}>
          <OwnerSelect
            id={`${prefix}-holder`}
            people={people}
            value={draft.holderId}
            onChange={(holderId) => set({ holderId })}
            jointLabel="정하지 않음"
          />
        </Field>
      </div>
      {dates ? (
        <div className="grid grid-cols-2 gap-3">
          {start}
          {dates}
        </div>
      ) : (
        start
      )}
      {children}
      <Field
        label="메모"
        htmlFor={`${prefix}-note`}
        optional
        hint="고객센터 번호를 적어 두면 계약을 열어 바로 걸 수 있어요."
      >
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
