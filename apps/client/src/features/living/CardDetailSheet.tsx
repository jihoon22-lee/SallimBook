import { type components } from "@sallimbook/api-client";
import { useToast } from "../../shared/ToastProvider";
import { useAuth } from "../auth/AuthProvider";
import { useHouseholdPeople, OwnerSelect } from "../../shared/OwnerFilterBar";
import { useState, useEffect } from "react";
import {
  paymentSelection,
  paymentFields,
  PaymentMethodSelect,
  PaymentSwitchPanel,
} from "../../shared/PaymentMethods";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { useWriteMutation } from "../../shared/useWriteMutation";
import {
  sanitizeKrwInput,
  todaySeoul,
  formatCardPan,
  formatMaskedCardPan,
  formatKrwInputDisplay,
} from "../../shared/format";
import { BottomSheet } from "../../shared/BottomSheet";
import { CARD_TYPE_KO } from "./moneyLabels";
import { EyeOff, Eye, Pencil, Copy, Trash2, Archive } from "lucide-react";
import { nativeAuth } from "../../platform/nativeAuth";

export function CardDetailSheet({
  card,
  onClose,
  onUpdated,
  onRemoved,
}: {
  card: components["schemas"]["CardResponse"] | null;
  onClose: () => void;
  onUpdated: () => Promise<void> | void;
  onRemoved: () => void;
}) {
  const { toast } = useToast();
  const { appLock } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [revealed, setRevealed] = useState<
    components["schemas"]["CardStoredDetailsResponse"] | null
  >(null);
  const [mode, setMode] = useState<"view" | "edit-secret" | "edit-meta">("view");
  const [pan, setPan] = useState("");
  const [expiryMonth, setExpiryMonth] = useState("");
  const [expiryYear, setExpiryYear] = useState("");
  const [cvc, setCvc] = useState("");
  const [loadingReveal, setLoadingReveal] = useState(false);

  // Auto-mask revealed card details after 30s and clear secrets on lock/background.
  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(() => setRevealed(null), 30_000);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  useEffect(() => {
    if (appLock?.locked) {
      setRevealed(null);
      setPan("");
      setExpiryMonth("");
      setExpiryYear("");
      setCvc("");
    }
  }, [appLock?.locked]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        setRevealed(null);
        setPan("");
        setExpiryMonth("");
        setExpiryYear("");
        setCvc("");
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // Meta fields
  const [issuer, setIssuer] = useState("");
  const [productName, setProductName] = useState("");
  const [alias, setAlias] = useState("");
  const [cardType, setCardType] = useState<"credit" | "debit">("credit");
  const [ownerId, setOwnerId] = useState("");
  const [settlement, setSettlement] = useState("");
  const [settlementDay, setSettlementDay] = useState("");
  const [annualFee, setAnnualFee] = useState("");
  const [confirmAction, setConfirmAction] = useState<"delete" | "archive" | null>(null);

  useEffect(() => {
    if (!card) return;
    setIssuer(card.issuer_name);
    setProductName(card.product_name);
    setAlias(card.alias ?? "");
    setCardType(card.card_type);
    setOwnerId(card.owner_member_id);
    setSettlement(paymentSelection({ account_id: card.settlement_account_id }));
    setSettlementDay(card.settlement_day ? String(card.settlement_day) : "");
    setAnnualFee(card.annual_fee_krw ?? "");
    setConfirmAction(null);
  }, [card]);

  const handleClose = () => {
    setRevealed(null);
    setMode("view");
    setPan("");
    setExpiryMonth("");
    setExpiryYear("");
    setCvc("");
    setConfirmAction(null);
    onClose();
  };

  const handleReveal = async () => {
    if (!card) return;
    if (revealed) {
      setRevealed(null);
      return;
    }
    setLoadingReveal(true);
    try {
      const res = await apiCall(() =>
        apiClient.POST("/api/v1/cards/{card_id}/stored-details/reveal", {
          params: { path: { card_id: card.id } },
        }),
      );
      setRevealed(res);
    } catch (err) {
      toast({ message: errorMessageKo(err), tone: "error" });
    } finally {
      setLoadingReveal(false);
    }
  };

  const saveSecretMutation = useWriteMutation({
    mutationFn: () => {
      if (!card) throw new Error("no card");
      return apiCall(() =>
        apiClient.PUT("/api/v1/cards/{card_id}/stored-details", {
          params: {
            path: { card_id: card.id },
            header: { "If-Match": `"${card.version}"` },
          },
          body: {
            pan: pan.replace(/\D/g, ""),
            expiry_month: Number(expiryMonth),
            expiry_year: Number(expiryYear.length === 2 ? `20${expiryYear}` : expiryYear),
            cvc: cvc.replace(/\D/g, "") || null,
          },
        }),
      );
    },
    onSuccess: async () => {
      setMode("view");
      setPan("");
      setExpiryMonth("");
      setExpiryYear("");
      setCvc("");
      toast("카드 상세 정보를 안전하게 저장했어요.");
      await onUpdated();
      if (card) {
        try {
          const fresh = await apiCall(() =>
            apiClient.POST("/api/v1/cards/{card_id}/stored-details/reveal", {
              params: { path: { card_id: card.id } },
            }),
          );
          setRevealed(fresh);
        } catch {
          // ignore
        }
      }
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const saveMetaMutation = useWriteMutation({
    mutationFn: () => {
      if (!card) throw new Error("no card");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/cards/{card_id}", {
          params: {
            path: { card_id: card.id },
            header: { "If-Match": `"${card.version}"` },
          },
          body: {
            issuer_name: issuer.trim(),
            product_name: productName.trim(),
            alias: alias.trim() || null,
            card_type: cardType,
            owner_member_id: ownerId || card.owner_member_id,
            settlement_day: Number(settlementDay) || null,
            settlement_account_id: paymentFields(settlement).account_id,
            annual_fee_krw: sanitizeKrwInput(annualFee) || null,
            closure_ack: false,
          },
        }),
      );
    },
    onSuccess: async () => {
      setMode("view");
      toast("카드 기본 정보를 수정했어요.");
      await onUpdated();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const deleteMutation = useWriteMutation({
    mutationFn: () => {
      if (!card) throw new Error("no card");
      return apiCall(() =>
        apiClient.DELETE("/api/v1/cards/{card_id}", {
          params: {
            path: { card_id: card.id },
            header: { "If-Match": `"${card.version}"` },
          },
        }),
      );
    },
    onSuccess: () => {
      toast("카드를 삭제했어요.");
      setRevealed(null);
      setMode("view");
      onRemoved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  const archiveMutation = useWriteMutation({
    mutationFn: async (links: components["schemas"]["PaymentLinksResponse"]) => {
      if (!card || links.resource_id !== card.id || links.as_of_date !== todaySeoul())
        throw new Error("연결 내역을 다시 확인해 주세요.");
      const endedOn = links.as_of_date;
      const closureAck = links.requires_confirmation;
      const usageDigest = closureAck ? links.usage_digest : null;
      return apiCall(() =>
        apiClient.POST("/api/v1/cards/{card_id}/archive", {
          params: {
            path: { card_id: card.id },
            header: { "If-Match": `"${card.version}"` },
          },
          body: {
            ended_on: endedOn,
            closure_ack: closureAck,
            ...(usageDigest ? { usage_digest: usageDigest } : {}),
          },
        }),
      );
    },
    onSuccess: () => {
      toast("카드를 사용 종료(보관) 처리했어요.");
      setRevealed(null);
      setMode("view");
      onRemoved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!card) return null;

  return (
    <BottomSheet
      open={Boolean(card)}
      onClose={handleClose}
      title={card.alias || card.product_name}
      subtitle={`${card.issuer_name} · ${CARD_TYPE_KO[card.card_type] ?? card.card_type}`}
    >
      <div className="space-y-4">
        {mode === "view" && (
          <>
            <div className="rounded-2xl bg-gradient-to-br from-[#1f5d56] to-[#133b37] p-5 text-white shadow-md space-y-4">
              <div className="flex items-center justify-between text-xs text-white/80">
                <span>{card.issuer_name}</span>
                <span>{card.settlement_day ? `결제일 ${card.settlement_day}일` : ""}</span>
              </div>
              <p className="font-mono text-lg font-bold tracking-widest tabular-nums">
                {revealed
                  ? formatCardPan(revealed.pan)
                  : formatMaskedCardPan(card.masked_number, card.last_four)}
              </p>
              <div className="flex items-center justify-between text-xs text-white/90 tabular-nums">
                <span>
                  유효기간{" "}
                  {revealed
                    ? `${String(revealed.expiry_month).padStart(2, "0")}/${String(revealed.expiry_year).slice(-2)}`
                    : "••/••"}
                </span>
                <span>CVC {revealed ? (revealed.cvc ?? "—") : "•••"}</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {card.has_stored_details && (
                <button
                  type="button"
                  disabled={loadingReveal}
                  onClick={() => void handleReveal()}
                  className="sb-btn-primary flex-1 text-xs"
                >
                  {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  {loadingReveal
                    ? "불러오는 중..."
                    : revealed
                      ? "번호 숨기기"
                      : "카드번호·CVC 보기"}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (revealed) {
                    setPan(formatCardPan(revealed.pan));
                    setExpiryMonth(String(revealed.expiry_month).padStart(2, "0"));
                    setExpiryYear(String(revealed.expiry_year));
                    setCvc(revealed.cvc ?? "");
                  }
                  setMode("edit-secret");
                }}
                className="sb-btn-secondary flex-1 text-xs"
              >
                {card.has_stored_details ? "번호 수정" : "카드번호·CVC 등록"}
              </button>
              <button
                type="button"
                onClick={() => setMode("edit-meta")}
                className="sb-btn-secondary !px-3 text-xs"
              >
                <Pencil className="h-3.5 w-3.5" /> 정보 수정
              </button>
            </div>

            {revealed && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await nativeAuth.copySensitiveText(revealed.pan, "카드번호");
                    toast(ok ? "카드번호를 복사했어요." : "복사하지 못했어요.");
                  }}
                  className="sb-btn-secondary text-xs"
                >
                  <Copy className="h-3.5 w-3.5" /> 카드번호 복사
                </button>
                <button
                  type="button"
                  disabled={!revealed.cvc}
                  onClick={async () => {
                    if (!revealed.cvc) return;
                    const ok = await nativeAuth.copySensitiveText(revealed.cvc, "CVC");
                    toast(ok ? "CVC를 복사했어요." : "복사하지 못했어요.");
                  }}
                  className="sb-btn-secondary text-xs"
                >
                  <Copy className="h-3.5 w-3.5" /> CVC 복사
                </button>
              </div>
            )}
          </>
        )}

        {mode === "edit-secret" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveSecretMutation.mutate();
            }}
            className="space-y-3.5"
          >
            <div className="space-y-1">
              <label
                htmlFor="cd-pan"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                카드번호 (4자리 자동 구분 · 13~19자리 숫자) *
              </label>
              <input
                id="cd-pan"
                required
                inputMode="numeric"
                value={pan}
                onChange={(e) => setPan(formatCardPan(e.target.value))}
                placeholder="4000 0000 0000 0002"
                className="sb-input font-mono tracking-wider tabular-nums"
              />
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="space-y-1">
                <label
                  htmlFor="cd-mm"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  만료 월 (MM) *
                </label>
                <input
                  id="cd-mm"
                  required
                  inputMode="numeric"
                  maxLength={2}
                  value={expiryMonth}
                  onChange={(e) => setExpiryMonth(e.target.value.replace(/\D/g, ""))}
                  placeholder="12"
                  className="sb-input text-center tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="cd-yy"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  만료 연도 (YYYY) *
                </label>
                <input
                  id="cd-yy"
                  required
                  inputMode="numeric"
                  maxLength={4}
                  value={expiryYear}
                  onChange={(e) => setExpiryYear(e.target.value.replace(/\D/g, ""))}
                  placeholder="2029"
                  className="sb-input text-center tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="cd-cvc"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  CVC (선택)
                </label>
                <input
                  id="cd-cvc"
                  inputMode="numeric"
                  maxLength={4}
                  value={cvc}
                  onChange={(e) => setCvc(e.target.value.replace(/\D/g, ""))}
                  placeholder="123"
                  className="sb-input text-center tabular-nums"
                />
              </div>
            </div>

            <p className="text-[11px] text-[var(--text-muted)]">
              입력한 카드번호와 CVC는 서버에서 AES-256-GCM으로 암호화해 안전하게 보관해요.
            </p>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setPan("");
                  setExpiryMonth("");
                  setExpiryYear("");
                  setCvc("");
                  setMode("view");
                }}
                className="sb-btn-secondary"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={saveSecretMutation.disabled}
                className="sb-btn-primary"
              >
                {saveSecretMutation.isPending ? "저장 중..." : "암호화 저장"}
              </button>
            </div>
          </form>
        )}

        {mode === "edit-meta" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveMetaMutation.mutate();
            }}
            className="space-y-4"
          >
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="ec-issuer"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  카드사 *
                </label>
                <input
                  id="ec-issuer"
                  required
                  value={issuer}
                  onChange={(e) => setIssuer(e.target.value)}
                  className="sb-input"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="ec-type"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  종류
                </label>
                <select
                  id="ec-type"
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
                <label
                  htmlFor="ec-name"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  카드 이름 *
                </label>
                <input
                  id="ec-name"
                  required
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  className="sb-input"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="ec-alias"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  별칭 (선택)
                </label>
                <input
                  id="ec-alias"
                  value={alias}
                  onChange={(e) => setAlias(e.target.value)}
                  className="sb-input"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label
                htmlFor="ec-owner"
                className="text-xs font-semibold text-[var(--text-secondary)]"
              >
                명의자
              </label>
              <OwnerSelect
                id="ec-owner"
                people={people}
                value={ownerId}
                onChange={setOwnerId}
                allowJoint={false}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label
                  htmlFor="ec-day"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  결제일
                </label>
                <input
                  id="ec-day"
                  type="number"
                  min={1}
                  max={31}
                  value={settlementDay}
                  onChange={(e) => setSettlementDay(e.target.value)}
                  className="sb-input text-center tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="ec-fee"
                  className="text-xs font-semibold text-[var(--text-secondary)]"
                >
                  연회비 (원)
                </label>
                <input
                  id="ec-fee"
                  inputMode="numeric"
                  value={formatKrwInputDisplay(annualFee)}
                  onChange={(e) => setAnnualFee(sanitizeKrwInput(e.target.value))}
                  className="sb-input text-right tabular-nums"
                />
              </div>
            </div>

            <PaymentMethodSelect accountOnly value={settlement} onChange={setSettlement} />
            {confirmAction === "archive" && (
              <PaymentSwitchPanel
                source={{ source_kind: "card", source_id: card.id }}
                disabled={archiveMutation.disabled}
                onArchive={(links) => archiveMutation.mutate(links)}
              />
            )}
            <div className="flex items-center justify-between gap-2 pt-2">
              <div className="flex items-center gap-1.5">
                {confirmAction === "delete" ? (
                  <button
                    type="button"
                    disabled={deleteMutation.disabled}
                    onClick={() => deleteMutation.mutate()}
                    className="sb-btn-danger !min-h-9 !px-3 text-xs"
                  >
                    정말 삭제
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAction("delete")}
                    className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> 삭제
                  </button>
                )}
                {confirmAction === "archive" ? (
                  <button
                    type="button"
                    className="sb-btn-ghost text-xs"
                    onClick={() => setConfirmAction(null)}
                  >
                    종료 취소
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmAction("archive")}
                    className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--text-muted)]"
                  >
                    <Archive className="h-3.5 w-3.5" /> 사용 종료
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setMode("view")} className="sb-btn-secondary">
                  취소
                </button>
                <button
                  type="submit"
                  disabled={saveMetaMutation.disabled}
                  className="sb-btn-primary"
                >
                  {saveMetaMutation.isPending ? "저장 중..." : "저장"}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </BottomSheet>
  );
}
