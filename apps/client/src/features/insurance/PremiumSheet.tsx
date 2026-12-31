import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { formatKrw, parseKrwBigInt, todaySeoul } from "../../shared/format";
import { PaymentMethodSelect } from "../../shared/PaymentMethods";
import { expensePlansOptions } from "../../shared/queries";
import { SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { Choice, Field, MoneyInput, Row, Rows, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { planCadence, planNow } from "../living/plans";
import { Notice } from "./parts";
import { createPremiumPlan, linkPremiumPlan, NO_PREMIUM, type PremiumDraft } from "./premium";
import { premiumLinksOptions, refreshPremiums, useLatest } from "./queries";

type Schema = components["schemas"];

/** What a premium costs, and once that is known, when and with what it is paid. */
export function PremiumFields({
  prefix,
  premium,
  onChange,
  optional = false,
}: {
  prefix: string;
  premium: PremiumDraft;
  onChange: (next: PremiumDraft) => void;
  optional?: boolean;
}) {
  const known = parseKrwBigInt(premium.amount) > 0n;
  return (
    <>
      <Field
        label="한 달 보험료"
        htmlFor={`${prefix}-premium`}
        optional={optional}
        hint={
          optional &&
          (known
            ? "지출 계획에 보험료를 함께 만들어요."
            : "적으면 지출 계획에 보험료를 함께 만들어요.")
        }
      >
        <MoneyInput
          id={`${prefix}-premium`}
          required={!optional}
          value={premium.amount}
          onChange={(amount) => onChange({ ...premium, amount })}
        />
      </Field>
      {(known || !optional) && (
        <>
          <Field
            label="나가는 날"
            htmlFor={`${prefix}-day`}
            optional
            hint={
              Number(premium.day) > 28
                ? "그 날이 없는 달에는 마지막 날로 계산해요."
                : "적어 두면 납부 일정에 나와요."
            }
          >
            <div className="relative">
              <input
                id={`${prefix}-day`}
                type="number"
                inputMode="numeric"
                min={1}
                max={31}
                value={premium.day}
                onChange={(e) => onChange({ ...premium, day: e.target.value })}
                className="sb-input pr-9 text-right tabular-nums"
              />
              <span
                aria-hidden
                className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[var(--text-muted)]"
              >
                일
              </span>
            </div>
          </Field>
          <PaymentMethodSelect
            value={premium.payment}
            onChange={(payment) => onChange({ ...premium, payment })}
          />
        </>
      )}
    </>
  );
}

/** Which plans pay for a policy: write a new one, pick one that exists, or let one go. */
export function PremiumSheet({
  policy,
  onClose,
}: {
  policy: Schema["PolicyResponse"];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { query, latest } = useLatest(premiumLinksOptions(policy.id));
  const plans = useQuery(expensePlansOptions);
  const [mode, setMode] = useState<"new" | "pick">("new");
  const [premium, setPremium] = useState(NO_PREMIUM);
  const [key, setKey] = useState(newIdempotencyKey);
  const [picked, setPicked] = useState("");
  // Written already when only the link failed; saving again must not add a second plan.
  const [written, setWritten] = useState<string | null>(null);

  const save = useWriteMutation({
    mutationFn: async () => {
      let planId = written ?? picked;
      if (mode === "new" && !written) {
        planId = (await createPremiumPlan(policy, premium, key)).id;
        setWritten(planId);
      }
      await linkPremiumPlan(policy.id, planId);
    },
    onSuccess: async () => {
      await refreshPremiums(qc);
      toast(mode === "new" ? "보험료 지출을 만들어 연결했어요." : "보험료 지출을 연결했어요.");
      onClose();
    },
    onError: (err) => {
      toast({ message: errorMessageKo(err), tone: "error" });
      void refreshPremiums(qc);
    },
  });

  const links = query.data?.items;
  const canAdd = policy.status === "active";
  const today = todaySeoul();
  const linked = new Set(links?.map((link) => link.rule_id));
  const looksRight = ({ terms }: { terms: { title: string; category: string } }) =>
    Number(`${terms.category} ${terms.title}`.includes("보험"));
  const choices = (plans.data?.items ?? [])
    .flatMap((plan) => (linked.has(plan.id) ? [] : (planNow(plan, today) ?? [])))
    .sort((a, b) => looksRight(b) - looksRight(a));
  const incomplete = mode === "new" ? parseKrwBigInt(premium.amount) <= 0n : !picked;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="보험료"
      subtitle={policy.product_name}
      footer={
        links &&
        canAdd && (
          <SheetFooter
            formId="premium-form"
            submitLabel={written ? "다시 연결" : mode === "new" ? "저장" : "연결"}
            pending={save.isPending}
            disabled={save.disabled || (!written && incomplete)}
          />
        )
      }
    >
      {!links ? (
        <SheetLoading query={query} />
      ) : (
        <>
          {links.length > 0 && (
            <>
              <Rows label="연결한 지출">
                {links.map((link) => (
                  <LinkRow
                    key={link.id}
                    link={link}
                    canLink={canAdd}
                    disabled={!latest || save.isPending}
                  />
                ))}
              </Rows>
              <p className="sb-hint">
                금액이나 날짜가 바뀌었으면 지출을 눌러 고쳐 주세요. 연결을 풀어도 지출 계획과 납부
                기록은 그대로 남아요.
              </p>
            </>
          )}
          {canAdd ? (
            <form
              id="premium-form"
              className={`space-y-4 ${links.length > 0 ? "mt-5" : ""}`}
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate();
              }}
            >
              {links.length > 0 && (
                <h3 className="font-semibold text-[var(--text)]">보험료 지출 더하기</h3>
              )}
              {written && !save.isPending ? (
                <Notice>
                  보험료 지출은 저장했는데 이 계약에 연결하지 못했어요. 다시 연결을 눌러 주세요.
                </Notice>
              ) : (
                <Choice
                  label="보험료를 적는 방법"
                  options={[
                    { value: "new", label: "새로 적기" },
                    { value: "pick", label: "적어 둔 지출 고르기" },
                  ]}
                  value={mode}
                  onChange={setMode}
                  disabled={save.isPending}
                />
              )}
              {written ? null : mode === "new" ? (
                <PremiumFields
                  prefix="pm"
                  premium={premium}
                  onChange={(next) => {
                    setPremium(next);
                    setKey(newIdempotencyKey());
                  }}
                />
              ) : (
                <Field
                  label="보험료로 나가는 지출"
                  htmlFor="pm-plan"
                  hint={
                    plans.data &&
                    choices.length === 0 &&
                    "고를 지출 계획이 없어요. 새로 적기로 만들어 주세요."
                  }
                >
                  <select
                    id="pm-plan"
                    required
                    value={picked}
                    onChange={(e) => setPicked(e.target.value)}
                    className="sb-input"
                  >
                    <option value="">지출을 골라 주세요</option>
                    {choices.map(({ plan, terms }) => (
                      <option key={plan.id} value={plan.id}>
                        {terms.title} ({planCadence(terms)}
                        {terms.expected_amount_krw && `, ${formatKrw(terms.expected_amount_krw)}`})
                      </option>
                    ))}
                  </select>
                </Field>
              )}
            </form>
          ) : (
            <p className="py-3 text-[var(--text-muted)]">
              끝난 보험이라 새 보험료를 연결할 수 없어요.
            </p>
          )}
        </>
      )}
    </BottomSheet>
  );
}

function LinkRow({
  link,
  canLink,
  disabled,
}: {
  link: Schema["PremiumLinkResponse"];
  /** Plans can only be linked again to a policy that is still running. */
  canLink: boolean;
  disabled: boolean;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const toggle = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/policies/{policy_id}/premium-links/{link_id}", {
          params: {
            path: { policy_id: link.policy_id, link_id: link.id },
            header: { "If-Match": `"${link.version}"` },
          },
          body: { active: !link.active },
        }),
      ),
    onSuccess: async () => {
      await refreshPremiums(qc);
      toast(link.active ? "연결을 풀었어요." : "다시 연결했어요.");
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const terms = link.rule.versions.at(-1);
  return (
    <Row
      title={terms?.title ?? "지출 계획"}
      sub={link.active ? undefined : "연결 풀림"}
      to={`/living?tab=plans&focus=${link.rule_id}`}
      end={
        (link.active || canLink) && (
          <button
            type="button"
            className="sb-btn-ghost sb-above -mr-2.5 shrink-0"
            disabled={disabled || toggle.disabled}
            onClick={() => toggle.mutate()}
          >
            {link.active ? "연결 해제" : "다시 연결"}
          </button>
        )
      }
    />
  );
}
