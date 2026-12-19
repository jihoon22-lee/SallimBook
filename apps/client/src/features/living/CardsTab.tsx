import {
  type OwnerFilterValue,
  useHouseholdPeople,
  ownerMatches,
  personLabel,
  OwnerSelect,
} from "../../shared/OwnerFilterBar";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { allPages } from "../../shared/pages";
import {
  apiCall,
  apiClient,
  errorMessageKo,
  ApiError,
  newIdempotencyKey,
} from "../../platform/api";
import { PageSkeleton, ErrorBanner, EmptyState, Badge } from "../../shared/Skeleton";
import { Plus, CreditCard } from "lucide-react";
import { CARD_TYPE_KO } from "./moneyLabels";
import {
  formatMaskedCardPan,
  formatKrw,
  sanitizeKrwInput,
  formatKrwInputDisplay,
  formatCardPan,
} from "../../shared/format";
import { invalidateFinancial } from "../../shared/invalidations";
import { CardDetailSheet } from "./CardDetailSheet";
import { useToast } from "../../shared/ToastProvider";
import { useAuth } from "../auth/AuthProvider";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { paymentFields, PaymentMethodSelect } from "../../shared/PaymentMethods";
import { BottomSheet } from "../../shared/BottomSheet";

export function CardsTab({
  ownerFilter,
  focusId,
}: {
  ownerFilter: OwnerFilterValue;
  focusId: string | null;
}) {
  const qc = useQueryClient();
  const { data: people } = useHouseholdPeople();
  const [createOpen, setCreateOpen] = useState(false);
  const [activeCardId, setActiveCardId] = useState<string | null>(null);

  const cardsQuery = useQuery({
    queryKey: ["cards"],
    queryFn: () =>
      allPages((cursor) =>
        apiCall(() =>
          apiClient.GET("/api/v1/cards", {
            params: { query: { cursor, status: "active", limit: 100 } },
          }),
        ),
      ),
  });

  if (cardsQuery.isLoading) return <PageSkeleton />;
  if (cardsQuery.isError) {
    return (
      <ErrorBanner
        message={errorMessageKo(cardsQuery.error)}
        onRetry={() => void cardsQuery.refetch()}
      />
    );
  }

  const allCards = cardsQuery.data?.items ?? [];
  const cards = allCards.filter((c) => ownerMatches(ownerFilter, c.owner_member_id, "individual"));
  const activeCard = allCards.find((c) => c.id === activeCardId) ?? null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-[var(--text-muted)]">
          카드를 누르면 카드번호(4자리 구분)·유효기간·CVC 확인, 정보 수정까지 바로 할 수 있어요.
        </p>
        <button
          type="button"
          onClick={() => setCreateOpen(true)}
          className="sb-btn-primary !min-h-10 shrink-0 text-xs"
        >
          <Plus className="h-4 w-4" />
          카드 추가
        </button>
      </div>

      {cards.length === 0 ? (
        <EmptyState
          icon={<CreditCard className="h-6 w-6" />}
          title="등록된 카드가 없어요"
          description="부부가 함께 쓰는 신용·체크카드를 등록해 두면 결제일과 카드번호를 바로 찾을 수 있어요."
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {cards.map((card) => (
            <button
              key={card.id}
              type="button"
              onClick={() => setActiveCardId(card.id)}
              className={`sb-card p-4 text-left transition-all hover:border-[var(--accent)]/60 ${
                focusId === card.id ? "ring-2 ring-[var(--accent)] border-[var(--accent)]" : ""
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Badge tone="accent">{CARD_TYPE_KO[card.card_type] ?? card.card_type}</Badge>
                  <Badge tone="neutral">
                    {personLabel(people, card.owner_member_id, "individual")}
                  </Badge>
                </div>
                {card.has_stored_details && <Badge tone="positive">상세 저장됨</Badge>}
              </div>
              <h3 className="mt-2.5 text-base font-bold text-[var(--text)]">
                {card.alias || card.product_name}
              </h3>
              <p className="mt-0.5 font-mono text-xs tracking-wider text-[var(--text-muted)] tabular-nums">
                {card.issuer_name} · {formatMaskedCardPan(card.masked_number, card.last_four)}
              </p>
              <div className="mt-3 flex items-center justify-between text-xs text-[var(--text-secondary)]">
                <span>
                  {card.settlement_day ? `결제일 매월 ${card.settlement_day}일` : "결제일 미지정"}
                </span>
                {card.annual_fee_krw && (
                  <span className="tabular-nums">연회비 {formatKrw(card.annual_fee_krw)}</span>
                )}
              </div>
            </button>
          ))}
        </div>
      )}

      <CreateCardSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          void invalidateFinancial(qc, [["cards"]]);
        }}
      />

      <CardDetailSheet
        card={activeCard}
        onClose={() => setActiveCardId(null)}
        onUpdated={async () => {
          await invalidateFinancial(qc, [["cards"]]);
        }}
        onRemoved={() => {
          setActiveCardId(null);
          void invalidateFinancial(qc, [["cards"]]);
        }}
      />
    </div>
  );
}

function CreateCardSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [issuer, setIssuer] = useState("");
  const [productName, setProductName] = useState("");
  const [alias, setAlias] = useState("");
  const [cardType, setCardType] = useState<"credit" | "debit">("credit");
  const [ownerId, setOwnerId] = useState(member?.member_id ?? "");
  const [settlement, setSettlement] = useState("");
  const [settlementDay, setSettlementDay] = useState("14");
  const [annualFee, setAnnualFee] = useState("");
  const [pan, setPan] = useState("");
  const [expiryMonth, setExpiryMonth] = useState("");
  const [expiryYear, setExpiryYear] = useState("");
  const [cvc, setCvc] = useState("");
  const [createdCard, setCreatedCard] = useState<{ id: string; version: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setCreatedCard(null);
      setSettlement("");
      setPan("");
      setExpiryMonth("");
      setExpiryYear("");
      setCvc("");
    }
  }, [open]);

  const resolvedOwner = ownerId || people?.find((p) => p.active)?.id || member?.member_id || "";

  const mutation = useWriteMutation({
    mutationFn: async () => {
      const cleanPan = pan.replace(/\D/g, "");
      const hasDetails = cleanPan.length > 0;
      const expMonthNum = Number(expiryMonth);
      const expYearNum = Number(expiryYear.length === 2 ? `20${expiryYear}` : expiryYear);
      const cleanCvc = cvc.replace(/\D/g, "");
      if (hasDetails) {
        if (cleanPan.length < 13 || cleanPan.length > 19) {
          throw new ApiError(422, "VALIDATION_ERROR", "카드번호는 숫자 13~19자리로 입력해 주세요.");
        }
        if (!expiryMonth || !expiryYear || expMonthNum < 1 || expMonthNum > 12) {
          throw new ApiError(
            422,
            "VALIDATION_ERROR",
            "카드번호를 입력할 때는 올바른 만료 월(1~12)과 연도를 함께 입력해 주세요.",
          );
        }
        if (expYearNum < 2020 || expYearNum > 2099) {
          throw new ApiError(422, "VALIDATION_ERROR", "유효기간 연도를 확인해 주세요.");
        }
        if (cleanCvc && (cleanCvc.length < 3 || cleanCvc.length > 4)) {
          throw new ApiError(422, "VALIDATION_ERROR", "CVC는 숫자 3~4자리로 입력해 주세요.");
        }
      }
      const targetCard =
        createdCard ??
        (await apiCall(() =>
          apiClient.POST("/api/v1/cards", {
            params: { header: { "Idempotency-Key": newIdempotencyKey() } },
            body: {
              owner_member_id: resolvedOwner,
              issuer_name: issuer.trim(),
              product_name: productName.trim(),
              alias: alias.trim() || null,
              card_type: cardType,
              settlement_day: Number(settlementDay) || null,
              settlement_account_id: paymentFields(settlement).account_id,
              annual_fee_krw: sanitizeKrwInput(annualFee) || null,
            },
          }),
        ));
      if (!createdCard) {
        setCreatedCard({ id: targetCard.id, version: targetCard.version });
      }
      if (hasDetails) {
        await apiCall(() =>
          apiClient.PUT("/api/v1/cards/{card_id}/stored-details", {
            params: {
              path: { card_id: targetCard.id },
              header: { "If-Match": `"${targetCard.version}"` },
            },
            body: {
              pan: cleanPan,
              expiry_month: expMonthNum,
              expiry_year: expYearNum,
              cvc: cleanCvc || null,
            },
          }),
        );
      }
      return targetCard;
    },
    onSuccess: () => {
      setCreatedCard(null);
      setIssuer("");
      setProductName("");
      setAlias("");
      setAnnualFee("");
      setPan("");
      setExpiryMonth("");
      setExpiryYear("");
      setCvc("");
      toast("카드를 등록했어요.");
      onCreated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="새 카드 추가">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="c-issuer"
              className="text-xs font-semibold text-[var(--text-secondary)]"
            >
              카드사 *
            </label>
            <input
              id="c-issuer"
              required
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder="예: 현대카드, 신한카드"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="c-type" className="text-xs font-semibold text-[var(--text-secondary)]">
              종류
            </label>
            <select
              id="c-type"
              value={cardType}
              onChange={(e) => setCardType(e.target.value as "credit" | "debit")}
              className="sb-input"
            >
              <option value="credit">신용카드</option>
              <option value="debit">체크카드</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="c-name" className="text-xs font-semibold text-[var(--text-secondary)]">
              카드 이름 *
            </label>
            <input
              id="c-name"
              required
              value={productName}
              onChange={(e) => setProductName(e.target.value)}
              placeholder="예: ZERO Edition3"
              className="sb-input"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="c-alias" className="text-xs font-semibold text-[var(--text-secondary)]">
              별칭 (선택)
            </label>
            <input
              id="c-alias"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              placeholder="예: 생활비 카드"
              className="sb-input"
            />
          </div>
        </div>

        <div className="space-y-1">
          <label htmlFor="c-owner" className="text-xs font-semibold text-[var(--text-secondary)]">
            명의자
          </label>
          <OwnerSelect
            id="c-owner"
            people={people}
            value={resolvedOwner}
            onChange={setOwnerId}
            allowJoint={false}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label htmlFor="c-day" className="text-xs font-semibold text-[var(--text-secondary)]">
              결제일 (선택)
            </label>
            <input
              id="c-day"
              type="number"
              min={1}
              max={31}
              value={settlementDay}
              onChange={(e) => setSettlementDay(e.target.value)}
              className="sb-input text-center tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="c-fee" className="text-xs font-semibold text-[var(--text-secondary)]">
              연회비 (원)
            </label>
            <input
              id="c-fee"
              inputMode="numeric"
              value={formatKrwInputDisplay(annualFee)}
              onChange={(e) => setAnnualFee(sanitizeKrwInput(e.target.value))}
              placeholder="15,000"
              className="sb-input text-right tabular-nums"
            />
          </div>
        </div>

        <PaymentMethodSelect
          accountOnly
          enabled={open}
          value={settlement}
          onChange={setSettlement}
        />
        {/* Optional Card Number / Expiry / CVC right at creation */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-subtle)]/60 p-3.5 space-y-3">
          <p className="text-xs font-semibold text-[var(--text-secondary)]">
            카드번호·유효기간·CVC (선택 · 서버 암호화 저장)
          </p>
          <input
            id="c-pan"
            aria-label="카드번호"
            inputMode="numeric"
            value={pan}
            onChange={(e) => setPan(formatCardPan(e.target.value))}
            placeholder="4000 0000 0000 0002 (4자리 자동 띄어쓰기)"
            className="sb-input font-mono tracking-wider tabular-nums"
          />
          <div className="grid grid-cols-3 gap-2">
            <input
              aria-label="유효기간 월"
              inputMode="numeric"
              maxLength={2}
              value={expiryMonth}
              onChange={(e) => setExpiryMonth(e.target.value.replace(/\D/g, ""))}
              placeholder="월 (MM)"
              className="sb-input text-center tabular-nums"
            />
            <input
              aria-label="유효기간 연도"
              inputMode="numeric"
              maxLength={4}
              value={expiryYear}
              onChange={(e) => setExpiryYear(e.target.value.replace(/\D/g, ""))}
              placeholder="연도 (YYYY)"
              className="sb-input text-center tabular-nums"
            />
            <input
              aria-label="CVC 보안코드"
              inputMode="numeric"
              maxLength={4}
              value={cvc}
              onChange={(e) => setCvc(e.target.value.replace(/\D/g, ""))}
              placeholder="CVC"
              className="sb-input text-center tabular-nums"
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
            {mutation.isPending ? "저장 중..." : "카드 저장"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}
