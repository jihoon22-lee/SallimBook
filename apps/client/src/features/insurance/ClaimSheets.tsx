import { useState } from "react";
import { Link } from "react-router";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import {
  addKrw,
  formatDayKo,
  formatKrw,
  parseKrwBigInt,
  sanitizeKrwInput,
  todaySeoul,
} from "../../shared/format";
import { personLabel, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { MissingParts, SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import {
  Amount,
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
import {
  CLAIM_STATE_KO,
  claimState,
  isOver,
  POLICY_STATUS_KO,
  unpaidKrw,
  type ClaimState,
} from "./caseLabels";
import { ChangedNotice, Notice, SheetSection } from "./parts";
import { RecordPayoutSheet } from "./PayoutSheets";
import { CreatePolicySheet } from "./PolicySheets";
import {
  claimOptions,
  claimPayoutsOptions,
  policiesOptions,
  refreshInsurance,
  useLatest,
  useOpened,
} from "./queries";

type Schema = components["schemas"];
type Claim = Schema["ClaimListItem"];
type ClaimDetailData = Schema["ClaimResponse"];
type Policy = Schema["PolicyResponse"];

/** A receipt as the claim forms show it. */
export interface Receipt {
  id: string;
  name: string;
  on: string | null;
  /** What was paid, less what came back. Only this is a cost to claim. */
  amount: string;
  /** What the hospital or pharmacy gave back. */
  refunded: string;
  /** Part of a claim that was not withdrawn. */
  claimed: boolean;
}

/** A receipt whose whole amount came back leaves nothing to claim. */
export const claimable = (receipt: Receipt) => receipt.amount !== "0";

const sumOf = (receipts: Receipt[], chosen: ReadonlySet<string>) =>
  addKrw(receipts.filter((row) => chosen.has(row.id)).map((row) => row.amount));

/** Receipts not yet claimed with the chosen policy are ticked beforehand. */
export function CreateClaimSheet({
  caseId,
  patientId,
  receipts: all,
  claims,
  onClose,
}: {
  caseId: string;
  patientId: string;
  receipts: Receipt[];
  claims: Claim[];
  onClose: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [choice, setChoice] = useState("");
  const policies = useQuery(policiesOptions);
  const earlier = useQueries({
    queries: claims
      .filter((claim) => claim.claim_state !== "withdrawn" && claim.expense_count > 0)
      .map((claim) => claimOptions(claim.id)),
  });
  const waiting = !policies.data || earlier.some((claim) => claim.isPending);
  const receipts = all.filter(claimable);
  return (
    <>
      {waiting || policies.data.items.length === 0 ? (
        <BottomSheet open onClose={onClose} title="보험 청구 추가">
          {waiting ? (
            <SheetLoading query={policies} />
          ) : (
            <Notice
              action={
                <button type="button" className="sb-btn-primary" onClick={() => setAdding(true)}>
                  보험 계약 추가
                </button>
              }
            >
              아직 등록한 보험 계약이 없어요. 계약을 추가하면 이어서 청구를 적을 수 있어요.
            </Notice>
          )}
        </BottomSheet>
      ) : (
        <ClaimForm
          caseId={caseId}
          patientId={patientId}
          receipts={receipts}
          policies={policies.data.items}
          earlier={earlier.flatMap((claim) => claim.data ?? [])}
          unsure={earlier.some((claim) => claim.isError)}
          choice={choice}
          onChoose={setChoice}
          onAddPolicy={() => setAdding(true)}
          onClose={onClose}
        />
      )}
      {adding && (
        <CreatePolicySheet
          insuredId={patientId}
          onClose={() => setAdding(false)}
          onCreated={(policyId) => {
            setChoice(policyId);
            setAdding(false);
          }}
        />
      )}
    </>
  );
}

function ClaimForm({
  caseId,
  patientId,
  receipts,
  policies,
  earlier,
  unsure,
  choice,
  onChoose,
  onAddPolicy,
  onClose,
}: {
  caseId: string;
  patientId: string;
  receipts: Receipt[];
  policies: Policy[];
  /** Claims of this case that still count, with their receipts. */
  earlier: ClaimDetailData[];
  /** Some earlier claims could not be read, so nothing is ticked beforehand. */
  unsure: boolean;
  choice: string;
  onChoose: (policyId: string) => void;
  onAddPolicy: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: people } = useHouseholdPeople();
  const claimedWith = (policyId: string) =>
    new Set(earlier.flatMap((claim) => (claim.policy_id === policyId ? claim.expense_ids : [])));
  const hasUnclaimed = (policyId: string) => {
    const claimed = claimedWith(policyId);
    return receipts.some((receipt) => !claimed.has(receipt.id));
  };

  const fits = policies.filter((policy) => policy.insured_member_id === patientId);
  const others = policies.filter((policy) => policy.insured_member_id !== patientId);
  const inUse = fits.filter((policy) => policy.status === "active");
  const used = inUse.filter((policy) => earlier.some((claim) => claim.policy_id === policy.id));
  const suggested =
    [...used, ...inUse].find((policy) => hasUnclaimed(policy.id)) ?? inUse[0] ?? fits[0];
  const policyId = choice || suggested?.id || "";

  const claimed = claimedWith(policyId);
  const [ticked, setTicked] = useState<{ policyId: string; ids: Set<string> } | null>(null);
  const chosen =
    ticked?.policyId === policyId
      ? ticked.ids
      : new Set(
          unsure ? [] : receipts.flatMap((receipt) => (claimed.has(receipt.id) ? [] : receipt.id)),
        );
  const [typed, setTyped] = useState<string | null>(null);
  const sum = sumOf(receipts, chosen);
  const requested = typed ?? (sum === "0" ? "" : sum);
  const [submittedOn, setSubmittedOn] = useState(todaySeoul);

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/claims", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            case_id: caseId,
            policy_id: policyId,
            expense_ids: [...chosen],
            requested_krw: parseKrwBigInt(requested) > 0n ? requested : null,
            claim_state: "submitted",
            submitted_on: submittedOn,
          },
        }),
      ),
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast("보험 청구를 적었어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="보험 청구 추가"
      footer={
        <SheetFooter
          formId="claim-create"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled || !policyId}
        />
      }
    >
      <form
        id="claim-create"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <Field label="청구한 보험" htmlFor="cl-pol">
          <select
            id="cl-pol"
            required
            value={policyId}
            onChange={(e) => onChoose(e.target.value)}
            className="sb-input"
          >
            {!policyId && <option value="">보험을 골라 주세요</option>}
            <PolicyOptions
              label={`${personLabel(people, patientId, "individual")} 보험`}
              policies={fits}
            />
            <PolicyOptions label="다른 보험" policies={others} />
          </select>
          <button type="button" className="sb-btn-ghost -mb-2 -ml-2.5" onClick={onAddPolicy}>
            목록에 없는 보험 추가
          </button>
        </Field>
        <ReceiptPicker
          receipts={receipts}
          chosen={chosen}
          claimed={claimed}
          onChange={(ids) => setTicked({ policyId, ids })}
        />
        {unsure && (
          <p className="sb-hint">
            먼저 청구한 영수증을 확인하지 못했어요. 이번에 청구한 영수증을 골라 주세요.
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="청구 금액" htmlFor="cl-req">
            <MoneyInput id="cl-req" value={requested} onChange={setTyped} />
          </Field>
          <Field label="청구한 날" htmlFor="cl-date">
            <input
              id="cl-date"
              type="date"
              required
              max={todaySeoul()}
              value={submittedOn}
              onChange={(e) => setSubmittedOn(e.target.value)}
              className="sb-input"
            />
          </Field>
        </div>
      </form>
    </BottomSheet>
  );
}

function PolicyOptions({ label, policies }: { label: string; policies: Policy[] }) {
  if (policies.length === 0) return null;
  // Insurers accept claims for years after a policy ends, so those stay at the end of the list.
  const sorted = [...policies].sort(
    (a, b) => Number(b.status === "active") - Number(a.status === "active"),
  );
  return (
    <optgroup label={label}>
      {sorted.map((policy) => (
        <option key={policy.id} value={policy.id}>
          {policy.product_name} ({policy.insurer})
          {policy.status !== "active" && `, ${POLICY_STATUS_KO[policy.status]}`}
        </option>
      ))}
    </optgroup>
  );
}

function ReceiptPicker({
  receipts,
  chosen,
  claimed,
  onChange,
}: {
  receipts: Receipt[];
  chosen: ReadonlySet<string>;
  /** Receipts this policy was already asked to pay. */
  claimed?: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const today = todaySeoul();
  if (receipts.length === 0)
    return (
      <p className="text-[var(--text-muted)]">
        이 사건에 청구할 영수증이 없어요. 금액만 적어 두고 영수증은 나중에 넣어도 돼요.
      </p>
    );
  return (
    <fieldset className="min-w-0">
      <legend className="sb-label">청구한 영수증</legend>
      <div className="sb-rows rounded-xl border border-[var(--border-strong)] px-3.5">
        {receipts.map((receipt) => (
          <label
            key={receipt.id}
            className="flex min-h-14 cursor-pointer items-center gap-3 py-2 text-[var(--text)]"
          >
            <input
              type="checkbox"
              checked={chosen.has(receipt.id)}
              onChange={(e) => {
                const next = new Set(chosen);
                if (e.target.checked) next.add(receipt.id);
                else next.delete(receipt.id);
                onChange(next);
              }}
              className="h-5 w-5 shrink-0 accent-[var(--accent)]"
            />
            <span className="min-w-0 flex-1">
              <span className="sb-row-title block">{receipt.name}</span>
              <span className="sb-row-sub">
                {receipt.on && <span>{formatDayKo(receipt.on, today)}</span>}
                {receipt.refunded !== "0" && (
                  <span>환불 {formatKrw(receipt.refunded)}을 뺐어요</span>
                )}
                {claimed?.has(receipt.id) && <span>이미 청구했어요</span>}
              </span>
            </span>
            <Amount krw={receipt.amount} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

interface ClaimProps {
  claimId: string;
  /** What the case page already knows, shown until the claim itself arrives. */
  item?: Claim;
  receipts: Receipt[];
  onClose: () => void;
  onOpenReceipt: (expenseId: string) => void;
  onOpenPayout: (payoutId: string) => void;
}

/** One claim: where it stands, what was sent with it and what came back. */
export function ClaimSheet(props: ClaimProps) {
  const [over, setOver] = useState<{ kind: "edit" | "payout"; claim: ClaimDetailData } | null>(
    null,
  );
  const back = () => setOver(null);
  return (
    <>
      <ClaimDetail {...props} onOver={(kind, claim) => setOver({ kind, claim })} />
      {over?.kind === "edit" && (
        <EditClaimSheet claim={over.claim} receipts={props.receipts} onClose={back} />
      )}
      {over?.kind === "payout" && (
        <RecordPayoutSheet caseId={over.claim.case_id} claim={over.claim} onClose={back} />
      )}
    </>
  );
}

function ClaimDetail({
  claimId,
  item,
  receipts,
  onClose,
  onOpenReceipt,
  onOpenPayout,
  onOver,
}: ClaimProps & { onOver: (kind: "edit" | "payout", claim: ClaimDetailData) => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { query, latest } = useLatest(claimOptions(claimId));
  const payouts = useQuery(claimPayoutsOptions(claimId));
  const policies = useQuery(policiesOptions);
  const move = useWriteMutation({
    mutationFn: ({ from, to }: { from: Claim; to: "reviewing" | "closed" }) =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/claims/{claim_id}", {
          params: {
            path: { claim_id: from.id },
            header: { "If-Match": `"${from.version}"` },
          },
          body: {
            claim_state: to,
            reason: to === "closed" ? "보험 청구 마침" : "보완 서류 제출",
          },
        }),
      ),
    onSuccess: async (_claim, { to }) => {
      await refreshInsurance(qc);
      toast(to === "closed" ? "청구를 마쳤어요." : "서류를 낸 것으로 바꿨어요.");
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const claim = query.data ?? item;
  if (!claim)
    return (
      <BottomSheet open onClose={onClose} title="보험 청구">
        <SheetLoading query={query} />
      </BottomSheet>
    );

  const today = todaySeoul();
  const policy = policies.data?.items.find((row) => row.id === claim.policy_id);
  const state = claimState(claim);
  const wantsDocuments = claim.claim_state === "documents_required";
  const received = parseKrwBigInt(claim.net_received_krw);
  const unpaid = unpaidKrw(claim);
  const evidence = query.data?.evidence_summaries ?? [];
  const paid = payouts.data?.items ?? [];
  // One deposit may hold money for several claims.
  const shareOf = (payout: Schema["PayoutListItem"]) =>
    payout.claim_amount_krw ?? payout.cash.amount_krw;
  const refundOf = (expenseId: string) =>
    receipts.find((receipt) => receipt.id === expenseId)?.refunded ?? "0";
  const busy = !latest || move.disabled;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={policy ? `${policy.product_name} 청구` : "보험 청구"}
      subtitle={policy?.insurer}
      action={
        <button
          type="button"
          className="sb-btn-ghost"
          disabled={busy}
          onClick={() => latest && onOver("edit", latest)}
        >
          수정
        </button>
      }
    >
      <MissingParts queries={[query, payouts, policies]} />
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-[var(--text-muted)]">
        <p>
          {claim.submitted_on
            ? `${formatDayKo(claim.submitted_on, today)}에 청구했어요`
            : "청구한 날을 적지 않았어요"}
        </p>
        <Status tone={state.tone}>{state.label}</Status>
      </div>
      <p className="pb-3 text-2xl font-bold tracking-tight tabular-nums">
        {claim.requested_krw == null ? "금액 미입력" : formatKrw(claim.requested_krw)}
      </p>

      {wantsDocuments && (
        <Notice
          action={
            <button
              type="button"
              className="sb-btn-primary"
              disabled={busy}
              onClick={() => latest && move.mutate({ from: latest, to: "reviewing" })}
            >
              서류 냈어요
            </button>
          }
        >
          {claim.decision_note ? (
            <>
              <p className="text-xs text-[var(--text-muted)]">보험사가 요청한 서류</p>
              <p className="font-medium whitespace-pre-line">{claim.decision_note}</p>
            </>
          ) : (
            "보험사가 서류를 더 내 달라고 했어요."
          )}
        </Notice>
      )}

      <Facts>
        {policy && (
          <Fact label="보험 계약">
            <Link to={`/insurance?tab=policies&focus=${policy.id}`} className="sb-inline-btn">
              {policy.product_name}
            </Link>
          </Fact>
        )}
        {claim.decided_krw != null && (
          <Fact label="보험사가 정한 금액">{formatKrw(claim.decided_krw)}</Fact>
        )}
        {(paid.length > 0 || received !== 0n || claim.decided_krw != null) && (
          <Fact label="받은 보험금">
            {formatKrw(received)}
            {parseKrwBigInt(claim.returned_krw) > 0n && (
              <span className="block text-xs font-normal text-[var(--text-muted)]">
                돌려준 {formatKrw(claim.returned_krw)}을 뺀 금액이에요
              </span>
            )}
          </Fact>
        )}
        {unpaid > 0n && <Fact label="덜 받은 금액">{formatKrw(unpaid)}</Fact>}
        {claim.claim_reference && <Fact label="접수 번호">{claim.claim_reference}</Fact>}
        {claim.decision_note && !wantsDocuments && (
          <Fact label="메모">
            <span className="whitespace-pre-line">{claim.decision_note}</span>
          </Fact>
        )}
      </Facts>

      {claim.claim_state !== "withdrawn" && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="sb-btn-secondary"
            disabled={busy}
            onClick={() => latest && onOver("payout", latest)}
          >
            받은 보험금 기록
          </button>
          {received > 0n && !isOver(claim) && (
            <button
              type="button"
              className="sb-btn-secondary"
              disabled={busy}
              onClick={() => latest && move.mutate({ from: latest, to: "closed" })}
            >
              청구 마치기
            </button>
          )}
        </div>
      )}

      {paid.length > 0 && (
        <SheetSection title="들어온 보험금">
          <Rows>
            {paid.map((payout) => (
              <Row
                key={payout.id}
                title={payout.insurer_note || "보험금"}
                sub={[
                  payout.cash.occurred_on && formatDayKo(payout.cash.occurred_on, today),
                  shareOf(payout) !== payout.cash.amount_krw && (
                    <span key="whole">입금 {formatKrw(payout.cash.amount_krw)} 중</span>
                  ),
                ]}
                amount={<Amount krw={shareOf(payout)} />}
                onOpen={() => onOpenPayout(payout.id)}
                chevron
              />
            ))}
          </Rows>
        </SheetSection>
      )}

      {evidence.length > 0 && (
        <SheetSection title="청구한 영수증">
          <Rows>
            {evidence.map((receipt) => (
              <Row
                key={receipt.expense_id}
                title={receipt.provider_name || receipt.node_title}
                sub={[
                  formatDayKo(receipt.occurred_on, today),
                  refundOf(receipt.expense_id) !== "0" &&
                    `환불 ${formatKrw(refundOf(receipt.expense_id))}`,
                ]}
                amount={<Amount krw={receipt.amount_krw} />}
                onOpen={() => onOpenReceipt(receipt.expense_id)}
                chevron
              />
            ))}
          </Rows>
        </SheetSection>
      )}
    </BottomSheet>
  );
}

function EditClaimSheet({
  claim,
  receipts: all,
  onClose,
}: {
  claim: ClaimDetailData;
  receipts: Receipt[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { opened = claim, changed } = useOpened(claimOptions(claim.id), claim);
  const [state, setState] = useState<ClaimState>(opened.claim_state);
  const [submittedOn, setSubmittedOn] = useState(opened.submitted_on ?? "");
  const [decided, setDecided] = useState(opened.decided_krw ?? "");
  const [reference, setReference] = useState(opened.claim_reference ?? "");
  const [note, setNote] = useState(opened.decision_note ?? "");
  const [before] = useState(() => new Set(opened.expense_ids));
  const receipts = all.filter((receipt) => claimable(receipt) || before.has(receipt.id));
  const [chosen, setChosen] = useState<ReadonlySet<string>>(before);
  // An amount that was the sum of its receipts keeps following them.
  const [typed, setTyped] = useState<string | null>(() =>
    opened.requested_krw === sumOf(receipts, before) ? null : (opened.requested_krw ?? ""),
  );
  const sum = sumOf(receipts, chosen);
  const requested = typed ?? (sum === "0" ? "" : sum);
  const regrouped = chosen.size !== before.size || [...chosen].some((id) => !before.has(id));

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/claims/{claim_id}", {
          params: {
            path: { claim_id: opened.id },
            header: { "If-Match": `"${opened.version}"` },
          },
          body: {
            claim_state: state,
            submitted_on: submittedOn || null,
            requested_krw: sanitizeKrwInput(requested) || null,
            decided_krw: sanitizeKrwInput(decided) || null,
            claim_reference: reference.trim() || null,
            decision_note: note.trim() || null,
            ...(regrouped ? { expense_ids: [...chosen] } : {}),
            reason: "보험 청구 수정",
          },
        }),
      ),
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast("보험 청구를 저장했어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const outdated = changed && !mutation.isPending && !mutation.isSuccess;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="보험 청구 수정"
      footer={
        <SheetFooter
          formId="claim-edit"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled || outdated}
        />
      }
    >
      <form
        id="claim-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        {outdated && <ChangedNotice what="청구가" />}
        <div className="grid grid-cols-2 gap-3">
          <Field label="진행 상태" htmlFor="ec-st">
            <select
              id="ec-st"
              value={state}
              onChange={(e) => setState(e.target.value as ClaimState)}
              className="sb-input"
            >
              {Object.entries(CLAIM_STATE_KO).map(([value, { label }]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="청구한 날" htmlFor="ec-dt">
            <input
              id="ec-dt"
              type="date"
              max={todaySeoul()}
              value={submittedOn}
              onChange={(e) => setSubmittedOn(e.target.value)}
              className="sb-input"
            />
          </Field>
        </div>
        <Field
          label={state === "documents_required" ? "보험사가 요청한 서류" : "메모"}
          htmlFor="ec-note"
          optional
        >
          <input
            id="ec-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="청구 금액" htmlFor="ec-req">
            <MoneyInput id="ec-req" value={requested} onChange={setTyped} />
          </Field>
          <Field label="보험사가 정한 금액" htmlFor="ec-dec">
            <MoneyInput id="ec-dec" value={decided} onChange={setDecided} />
          </Field>
        </div>
        <ReceiptPicker receipts={receipts} chosen={chosen} onChange={setChosen} />
        <Field label="접수 번호" htmlFor="ec-ref" optional>
          <input
            id="ec-ref"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            className="sb-input"
          />
        </Field>
      </form>
    </BottomSheet>
  );
}
