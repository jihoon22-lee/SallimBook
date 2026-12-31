import { useState } from "react";
import { Link } from "react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatDayKo, formatKrw, parseKrwBigInt, todaySeoul } from "../../shared/format";
import { personLabel, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import {
  paymentFields,
  PaymentMethodSelect,
  paymentSelection,
  usePaidWith,
} from "../../shared/PaymentMethods";
import { MissingParts, SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import {
  Amount,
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
import { awaitsPayment, BENEFIT_KO, expectedKrw, type BenefitType } from "./caseLabels";
import { CreateCaseSheet } from "./CaseSheets";
import { ChangedNotice, Notice, SheetSection } from "./parts";
import {
  casesOptions,
  claimsOptions,
  payoutOptions,
  policiesOptions,
  refreshInsurance,
  returnsOptions,
  useLatest,
  useOpened,
} from "./queries";
import { ReversedRow } from "./ReceiptSheet";
import { ReturnSheet } from "./ReversePaymentSheet";

type Schema = components["schemas"];
type Claim = Schema["ClaimListItem"];
type Payout = Schema["PayoutResponse"];

/** The part of a deposit that belongs to one case and one kind of benefit. */
interface Share {
  key: string;
  caseId: string;
  /** Null until someone chooses, then the only claim still waiting for money is taken. */
  claimId: string | null;
  policyId: string;
  benefit: BenefitType;
  amount: string;
}

interface Draft {
  /** Null until typed, then the claim says what to expect. */
  amount: string | null;
  on: string;
  account: string;
  note: string;
  shares: Share[];
}

let shareCount = 0;
const newShare = (share: Partial<Share>): Share => ({
  key: `new-${++shareCount}`,
  caseId: "",
  claimId: null,
  policyId: "",
  benefit: "reimbursement",
  amount: "",
  ...share,
});

/** The draft with the claims of its cases, and what would be saved now. */
function usePayoutDraft(draft: Draft, known?: Claim) {
  const caseIds = [...new Set(draft.shares.map((share) => share.caseId).filter(Boolean))];
  const lists = useQueries({ queries: caseIds.map((id) => claimsOptions({ case_id: id })) });
  const rows = draft.shares.map((share) => {
    const list = lists[caseIds.indexOf(share.caseId)];
    const claims = (list?.data?.items ?? []).filter(
      (claim) => claim.claim_state !== "withdrawn" || claim.id === share.claimId,
    );
    const waiting = claims.filter(awaitsPayment);
    const claim =
      share.claimId === null
        ? waiting.length === 1
          ? waiting[0]
          : undefined
        : (claims.find((row) => row.id === share.claimId) ??
          (known?.id === share.claimId ? known : undefined));
    return {
      ...share,
      claims,
      claim,
      claimId: claim?.id ?? (share.claimId || null),
      policyId: claim?.policy_id ?? (share.policyId || null),
      undecided: share.claimId === null && Boolean(list?.isPending),
    };
  });
  const single = rows.length === 1 ? rows[0] : undefined;
  const amount = draft.amount ?? (single?.claim ? expectedKrw(single.claim) : "");
  const total = parseKrwBigInt(amount);
  const shares = single ? [{ ...single, amount }] : rows;
  const shared = shares.reduce((sum, row) => sum + parseKrwBigInt(row.amount), 0n);
  return {
    shares,
    amount,
    suggested: draft.amount === null && amount !== "",
    left: total - shared,
    ready:
      total > 0n &&
      total === shared &&
      shares.every((row) => row.caseId && parseKrwBigInt(row.amount) > 0n && !row.undecided),
    lists,
    body: {
      amount_krw: amount,
      occurred_on: draft.on,
      account_id: paymentFields(draft.account).account_id,
      insurer_note: draft.note.trim() || null,
      allocations: shares.map((row) => ({
        case_id: row.caseId,
        claim_id: row.claimId,
        policy_id: row.policyId,
        benefit_type: row.benefit,
        amount_krw: row.amount,
      })),
    },
  };
}

export function RecordPayoutSheet({
  caseId,
  claim,
  onClose,
  onSaved,
}: {
  /** The case the user came from. Without it the form asks. */
  caseId?: string;
  claim?: Claim;
  onClose: () => void;
  onSaved?: (payoutId: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft>(() => ({
    amount: null,
    on: todaySeoul(),
    account: "",
    note: "",
    shares: [
      newShare({ caseId, claimId: claim?.id ?? null, policyId: claim?.policy_id ?? undefined }),
    ],
  }));
  const [newCase, setNewCase] = useState<string | null>(null);
  const form = usePayoutDraft(draft, claim);
  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: form.body,
        }),
      ),
    onSuccess: async ({ id }) => {
      await refreshInsurance(qc);
      toast("받은 보험금을 적었어요.");
      onClose();
      onSaved?.(id);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  return (
    <>
      <BottomSheet
        open
        onClose={onClose}
        title="받은 보험금 추가"
        footer={
          <SheetFooter
            formId="payout-create"
            submitLabel="저장"
            pending={mutation.isPending}
            disabled={mutation.disabled || !form.ready}
          />
        }
      >
        <form
          id="payout-create"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (form.ready) mutation.mutate();
          }}
        >
          <PayoutFields
            prefix="po"
            draft={draft}
            form={form}
            onChange={setDraft}
            onNewCase={setNewCase}
            fixedCase={Boolean(caseId)}
          />
        </form>
      </BottomSheet>
      <NewCaseSheet share={newCase} onChange={setDraft} onClose={() => setNewCase(null)} />
    </>
  );
}

const withShare = (draft: Draft, key: string, patch: Partial<Share>): Draft => ({
  ...draft,
  shares: draft.shares.map((row) => (row.key === key ? { ...row, ...patch } : row)),
});
/** The claim and the policy belong to the case, so another case starts without them. */
const ofCase = (caseId: string): Partial<Share> => ({ caseId, claimId: null, policyId: "" });

/** Writes down a case that is not in the list yet, and picks it for the part that asked for it. */
function NewCaseSheet({
  share,
  onChange,
  onClose,
}: {
  /** The part of the deposit that needs the case. */
  share: string | null;
  onChange: (update: (draft: Draft) => Draft) => void;
  onClose: () => void;
}) {
  if (share === null) return null;
  return (
    <CreateCaseSheet
      open
      onClose={onClose}
      onCreated={(caseId) => {
        onChange((draft) => withShare(draft, share, ofCase(caseId)));
        onClose();
      }}
    />
  );
}

function PayoutFields({
  prefix,
  draft,
  form,
  onChange,
  onNewCase,
  fixedCase = false,
}: {
  prefix: string;
  draft: Draft;
  form: ReturnType<typeof usePayoutDraft>;
  onChange: (next: Draft) => void;
  /** Asks for a case that is not in the list, for one part of the deposit. */
  onNewCase: (share: string) => void;
  /** Opened from a case, which needs no choosing while the deposit is not split. */
  fixedCase?: boolean;
}) {
  const split = draft.shares.length > 1;
  const askCase = split || !fixedCase;
  const cases = useQuery({ ...casesOptions, enabled: askCase });
  const policies = useQuery(policiesOptions);
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  const setShare = (key: string, patch: Partial<Share>) => onChange(withShare(draft, key, patch));
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label="받은 금액" htmlFor={`${prefix}-amt`}>
          <MoneyInput
            id={`${prefix}-amt`}
            required
            value={form.amount}
            onChange={(amount) => set({ amount })}
          />
        </Field>
        <Field label="받은 날" htmlFor={`${prefix}-dt`}>
          <input
            id={`${prefix}-dt`}
            type="date"
            required
            max={todaySeoul()}
            value={draft.on}
            onChange={(e) => set({ on: e.target.value })}
            className="sb-input"
          />
        </Field>
      </div>
      {form.suggested && (
        <p className="sb-hint">
          {form.shares[0]?.claim?.decided_krw == null
            ? "청구한 금액을 넣어 뒀어요. 받은 금액과 다르면 고쳐 주세요."
            : "보험사가 정한 금액 중 아직 받지 않은 만큼 넣어 뒀어요."}
        </p>
      )}
      <PaymentMethodSelect
        accountOnly
        label="들어온 계좌"
        value={draft.account}
        onChange={(account) => set({ account })}
      />
      <MissingParts queries={[...form.lists, ...(askCase ? [cases] : []), policies]} />
      {form.shares.map((share, index) => (
        <fieldset
          key={share.key}
          className={`min-w-0 space-y-4 ${
            split ? "rounded-2xl border border-[var(--border-strong)] p-3.5" : ""
          }`}
        >
          {split && <legend className="sr-only">{index + 1}번째로 나눈 보험금</legend>}
          {askCase && (
            <CaseSelect
              id={`${prefix}-case-${index}`}
              cases={cases.data?.items ?? []}
              value={share.caseId}
              onChange={(caseId) => setShare(share.key, ofCase(caseId))}
              onNew={() => onNewCase(share.key)}
            />
          )}
          {split && (
            <Field label="이 사건 금액" htmlFor={`${prefix}-alloc-${index}`}>
              <MoneyInput
                id={`${prefix}-alloc-${index}`}
                required
                value={share.amount}
                onChange={(amount) => setShare(share.key, { amount })}
              />
            </Field>
          )}
          <SourceFields
            id={`${prefix}-from-${index}`}
            share={share}
            policies={policies.data?.items ?? []}
            onChange={(patch) => setShare(share.key, patch)}
          />
          {split && (
            <button
              type="button"
              aria-label={`${index + 1}번째로 나눈 보험금 빼기`}
              className="sb-btn-ghost -mb-1.5 -ml-2.5"
              onClick={() => set({ shares: draft.shares.filter((row) => row.key !== share.key) })}
            >
              빼기
            </button>
          )}
        </fieldset>
      ))}
      {split && form.left !== 0n && (
        <p role="status" className="text-[var(--danger)]">
          {form.left > 0n
            ? `나눈 금액이 받은 금액보다 ${formatKrw(form.left)} 적어요.`
            : `나눈 금액이 받은 금액보다 ${formatKrw(-form.left)} 많아요.`}
        </p>
      )}
      <button
        type="button"
        className="sb-btn-ghost -mt-1.5 -ml-2.5 text-left"
        disabled={draft.shares.length >= 200}
        onClick={() =>
          set({
            amount: form.amount,
            shares: [
              // What the form filled in by itself is now part of the answer.
              ...form.shares.map(({ key, caseId, claimId, policyId, benefit, amount }) => ({
                key,
                caseId,
                claimId: claimId ?? "",
                policyId: policyId ?? "",
                benefit,
                amount,
              })),
              newShare({
                caseId: form.shares.at(-1)?.caseId,
                amount: form.left > 0n ? String(form.left) : "",
              }),
            ],
          })
        }
      >
        다른 사건이나 종류로 나누기
      </button>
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

function CaseSelect({
  id,
  cases,
  value,
  onChange,
  onNew,
}: {
  id: string;
  cases: Schema["CaseListItem"][];
  value: string;
  onChange: (caseId: string) => void;
  onNew: () => void;
}) {
  const { data: people } = useHouseholdPeople();
  const today = todaySeoul();
  const sorted = [...cases].sort((a, b) => b.start_on.localeCompare(a.start_on));
  const groups = [
    { label: "진행 중인 사건", items: sorted.filter((row) => row.financial_state !== "settled") },
    { label: "끝난 사건", items: sorted.filter((row) => row.financial_state === "settled") },
  ].filter((group) => group.items.length > 0);
  return (
    <Field label="어느 사건의 보험금인가요?" htmlFor={id}>
      <select
        id={id}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="sb-input"
      >
        <option value="">사건을 골라 주세요</option>
        {value && !cases.some((row) => row.id === value) && (
          // The list may still be on its way, as it is right after the case was added.
          <option value={value}>고른 사건</option>
        )}
        {groups.map((group) => (
          <optgroup key={group.label} label={group.label}>
            {group.items.map((row) => (
              <option key={row.id} value={row.id}>
                {row.title} ({personLabel(people, row.patient_member_id, "individual")},{" "}
                {formatDayKo(row.start_on, today)})
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <button type="button" className="sb-btn-ghost -mb-2 -ml-2.5" onClick={onNew}>
        목록에 없는 사건 추가
      </button>
    </Field>
  );
}

/** Which claim the money answers, or only which policy, and what kind of benefit it is. */
function SourceFields({
  id,
  share,
  policies,
  onChange,
}: {
  id: string;
  share: ReturnType<typeof usePayoutDraft>["shares"][number];
  policies: Schema["PolicyResponse"][];
  onChange: (patch: Partial<Share>) => void;
}) {
  const nameOf = (policyId: string) =>
    policies.find((policy) => policy.id === policyId)?.product_name ?? "보험";
  const today = todaySeoul();
  return (
    <>
      {share.claims.length > 0 && (
        <Field label="어느 청구로 받았나요?" htmlFor={`${id}-claim`}>
          <select
            id={`${id}-claim`}
            value={share.claimId ?? ""}
            onChange={(e) => {
              const claim = share.claims.find((row) => row.id === e.target.value);
              onChange({
                claimId: e.target.value,
                policyId: claim?.policy_id ?? share.policyId ?? "",
              });
            }}
            className="sb-input"
          >
            <option value="">청구 없이 받은 돈</option>
            {share.claims.map((claim) => (
              <option key={claim.id} value={claim.id}>
                {nameOf(claim.policy_id)}
                {claim.submitted_on && `, ${formatDayKo(claim.submitted_on, today)} 청구`}
                {claim.requested_krw && ` ${formatKrw(claim.requested_krw)}`}
              </option>
            ))}
          </select>
        </Field>
      )}
      {!share.claimId && policies.length > 0 && (
        <Field label="보험 계약" htmlFor={`${id}-policy`} optional>
          <select
            id={`${id}-policy`}
            value={share.policyId ?? ""}
            onChange={(e) => onChange({ policyId: e.target.value })}
            className="sb-input"
          >
            <option value="">정하지 않음</option>
            {policies.map((policy) => (
              <option key={policy.id} value={policy.id}>
                {policy.product_name} ({policy.insurer})
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field
        label="보험금 종류"
        hint={
          share.benefit === "reimbursement"
            ? "실손은 낸 병원비를 돌려받은 돈이에요."
            : share.benefit === "fixed" && "정액은 진단비나 입원비처럼 정해진 만큼 받은 돈이에요."
        }
      >
        <Choice
          label="보험금 종류"
          options={(Object.keys(BENEFIT_KO) as BenefitType[]).map((value) => ({
            value,
            label: BENEFIT_KO[value],
          }))}
          value={share.benefit}
          onChange={(benefit) => onChange({ benefit })}
        />
      </Field>
    </>
  );
}

interface PayoutProps {
  payoutId: string;
  /** The case page this is shown on. */
  caseId?: string;
  onClose: () => void;
  /** On a case page, its own claims open there. */
  onOpenClaim?: (claimId: string) => void;
}

/** One deposit from an insurer: which cases it belongs to and what went back. */
export function PayoutSheet({
  onReplaced,
  ...props
}: PayoutProps & {
  /** Correcting a deposit cancels it and writes a new one, so the sheet has to move along. */
  onReplaced: (payoutId: string) => void;
}) {
  const [over, setOver] = useState<{ kind: "edit" | "return" | "returned"; payout: Payout } | null>(
    null,
  );
  const back = () => setOver(null);
  return (
    <>
      <PayoutDetail {...props} onOver={(kind, payout) => setOver({ kind, payout })} />
      {over?.kind === "edit" && (
        <EditPayoutSheet
          payout={over.payout}
          onClose={back}
          onReplaced={onReplaced}
          onRemoved={props.onClose}
        />
      )}
      {over?.kind === "return" && (
        <ReturnSheet payout={over.payout} caseId={props.caseId} onClose={back} />
      )}
      {over?.kind === "returned" && (
        <BottomSheet open onClose={back} title="받은 보험금 수정">
          <Notice>
            보험사에 돌려준 기록이 있는 보험금이에요. 고치려면 돌려준 기록을 먼저 지워 주세요.
          </Notice>
        </BottomSheet>
      )}
    </>
  );
}

function PayoutDetail({
  payoutId,
  caseId,
  onClose,
  onOpenClaim,
  onOver,
}: PayoutProps & { onOver: (kind: "edit" | "return" | "returned", payout: Payout) => void }) {
  const { query, latest } = useLatest(payoutOptions(payoutId));
  const returns = useLatest(returnsOptions(payoutId));
  const policies = useQuery(policiesOptions);
  const paidWith = usePaidWith();
  const payout = query.data;
  const today = todaySeoul();
  if (!payout || payout.cash.state !== "active")
    return (
      <BottomSheet open onClose={onClose} title="받은 보험금">
        {payout ? (
          <p className="py-3 text-[var(--text-secondary)]">지운 보험금 기록이에요.</p>
        ) : (
          <SheetLoading query={query} />
        )}
      </BottomSheet>
    );

  const account = paidWith(payout.cash);
  const sentBack = returns.query.data ?? [];
  const ready = Boolean(latest && returns.latest);
  const titleOf = (id: string) => payout.cases?.find((row) => row.id === id)?.title ?? "보험 사건";
  const policyName = (id: string | null | undefined) =>
    id && (policies.data?.items.find((row) => row.id === id)?.product_name ?? "보험 계약");
  return (
    <BottomSheet
      open
      onClose={onClose}
      title="받은 보험금"
      action={
        <button
          type="button"
          className="sb-btn-ghost"
          disabled={!ready}
          onClick={() => latest && onOver(sentBack.length > 0 ? "returned" : "edit", latest)}
        >
          수정
        </button>
      }
    >
      <MissingParts queries={[query, returns.query, policies]} />
      {payout.cash.occurred_on && (
        <p className="text-xs text-[var(--text-muted)]">
          {formatDayKo(payout.cash.occurred_on, today)}에 받았어요
        </p>
      )}
      <p className="pb-3 text-2xl font-bold tracking-tight tabular-nums">
        {formatKrw(payout.cash.amount_krw)}
      </p>
      <Facts>
        <Fact label="들어온 계좌">
          {account ? (
            <Link to={account.to} className="sb-inline-btn">
              {account.name}
            </Link>
          ) : (
            "정하지 않음"
          )}
        </Fact>
        {[...new Set([payout.insurer_note, payout.cash.note].filter(Boolean))].map((note) => (
          <Fact key={note} label="메모">
            {note}
          </Fact>
        ))}
      </Facts>

      <SheetSection
        title={payout.allocations.length > 1 ? "사건별로 나눈 금액" : "보험금을 받은 사건"}
      >
        <Rows>
          {payout.allocations.map((share) => {
            const claimId = share.claim_id;
            const here = share.case_id === caseId;
            return (
              <Row
                key={share.id}
                title={titleOf(share.case_id)}
                sub={[policyName(share.policy_id), BENEFIT_KO[share.benefit_type]]}
                amount={
                  payout.allocations.length > 1 ? <Amount krw={share.amount_krw} /> : undefined
                }
                chevron={!here || Boolean(claimId)}
                {...(here
                  ? { onOpen: claimId ? () => onOpenClaim?.(claimId) : undefined }
                  : {
                      to:
                        `/insurance/cases/${share.case_id}` + (claimId ? `?focus=${claimId}` : ""),
                    })}
              />
            );
          })}
        </Rows>
      </SheetSection>

      {sentBack.length > 0 && (
        <SheetSection title="보험사에 돌려준 돈">
          <Rows>
            {sentBack.map((row) => (
              <ReversedRow
                key={row.id}
                kind="return"
                item={row}
                name="돌려준 보험금"
                disabled={!returns.latest}
              />
            ))}
          </Rows>
        </SheetSection>
      )}

      <div className="mt-4 -ml-2.5">
        <button
          type="button"
          className="sb-btn-ghost"
          disabled={!ready}
          onClick={() => latest && onOver("return", latest)}
        >
          돌려준 보험금 기록
        </button>
      </div>
    </BottomSheet>
  );
}

function EditPayoutSheet({
  payout: start,
  onClose,
  onReplaced,
  onRemoved,
}: {
  payout: Payout;
  onClose: () => void;
  onReplaced: (payoutId: string) => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [id] = useState(start.id);
  const { opened = start, changed } = useOpened(payoutOptions(id), start);
  const [draft, setDraft] = useState<Draft>(() => ({
    amount: opened.cash.amount_krw,
    on: opened.cash.occurred_on ?? todaySeoul(),
    account: paymentSelection(opened.cash),
    note: opened.insurer_note ?? "",
    shares: opened.allocations.map((row) =>
      newShare({
        key: row.id,
        caseId: row.case_id,
        claimId: row.claim_id ?? "",
        policyId: row.policy_id ?? "",
        benefit: row.benefit_type,
        amount: row.amount_krw,
      }),
    ),
  }));
  const [newCase, setNewCase] = useState<string | null>(null);
  const form = usePayoutDraft(draft);
  const params = () => ({
    path: { resource_id: opened.id },
    header: { "If-Match": `"${opened.version}"`, "Idempotency-Key": newIdempotencyKey() },
  });
  const save = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts/{resource_id}/correct", {
          params: params(),
          body: { ...form.body, note: opened.cash.note, reason: "보험금 수령 정정" },
        }),
      ),
    onSuccess: async (replacement) => {
      onReplaced(replacement.id);
      await refreshInsurance(qc);
      toast("받은 보험금을 고쳤어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const remove = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/payouts/{resource_id}/void", {
          params: params(),
          body: { reason: "보험금 수령 취소" },
        }),
      ),
    onSuccess: () => {
      toast("받은 보험금 기록을 지웠어요.");
      onRemoved();
      void refreshInsurance(qc);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const outdated = changed && !save.isPending && !save.isSuccess;
  const busy = save.disabled || remove.disabled || outdated;
  return (
    <>
      <BottomSheet
        open
        onClose={onClose}
        title="받은 보험금 수정"
        footer={
          <SheetFooter
            formId="payout-edit"
            submitLabel="저장"
            pending={save.isPending}
            disabled={busy || !form.ready}
          />
        }
      >
        <form
          id="payout-edit"
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (form.ready) save.mutate();
          }}
        >
          {outdated && <ChangedNotice what="받은 보험금이" />}
          <PayoutFields
            prefix="epo"
            draft={draft}
            form={form}
            onChange={setDraft}
            onNewCase={setNewCase}
          />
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
      <NewCaseSheet share={newCase} onChange={setDraft} onClose={() => setNewCase(null)} />
    </>
  );
}
