import { useQuery } from "@tanstack/react-query";
import { addKrw, formatKrw, todaySeoul } from "../../shared/format";
import { cardsOptions, expensePlansOptions } from "../../shared/queries";
import { Amount, Row, Rows } from "../../shared/ui";
import { planCadence, planNow, planOrder } from "./plans";

/** Plans paid from one account or card, or paying back one loan. */
export function LinkedPlans({
  by,
  id,
  title,
}: {
  by: "account_id" | "card_id" | "loan_asset_id";
  id: string;
  title: string;
}) {
  const plans = useQuery(expensePlansOptions);
  const today = todaySeoul();
  const linked = (plans.data?.items ?? [])
    .flatMap((plan) => planNow(plan, today) ?? [])
    .filter(({ terms }) => terms[by] === id)
    .sort((a, b) => planOrder(a.terms) - planOrder(b.terms));
  if (linked.length === 0) return null;
  const monthly = linked.flatMap(({ terms, pending }) =>
    pending || terms.monthly_equivalent_krw === null ? [] : terms.monthly_equivalent_krw,
  );
  return (
    <section className="mt-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="font-semibold text-[var(--text)]">{title}</h3>
        {monthly.length > 1 && (
          <p className="text-[var(--text-secondary)] tabular-nums">
            한 달 {formatKrw(addKrw(monthly))}
          </p>
        )}
      </div>
      <Rows>
        {linked.map(({ plan, terms, pending }) => (
          <Row
            key={plan.id}
            title={terms.title}
            sub={pending ? `${planCadence(terms)}, 시작 전` : planCadence(terms)}
            amount={<Amount krw={terms.expected_amount_krw} empty="금액 미정" />}
            to={`/living?tab=plans&focus=${plan.id}`}
          />
        ))}
      </Rows>
    </section>
  );
}

/** Cards whose bill is paid from one account. */
export function LinkedCards({ accountId }: { accountId: string }) {
  const cards = useQuery(cardsOptions);
  const linked = (cards.data?.items ?? []).filter((c) => c.settlement_account_id === accountId);
  if (linked.length === 0) return null;
  return (
    <section className="mt-5">
      <h3 className="font-semibold text-[var(--text)]">이 계좌에서 결제되는 카드</h3>
      <Rows>
        {linked.map((card) => (
          <Row
            key={card.id}
            title={card.alias || card.product_name}
            sub={[card.issuer_name, card.settlement_day && `매월 ${card.settlement_day}일 결제`]
              .filter(Boolean)
              .join(", ")}
            to={`/living?tab=cards&focus=${card.id}`}
            chevron
          />
        ))}
      </Rows>
    </section>
  );
}
