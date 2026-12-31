import { useState } from "react";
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
import { sanitizeKrwInput, todaySeoul } from "../../shared/format";
import { paymentFields, PaymentMethodSelect } from "../../shared/PaymentMethods";
import { SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { ConfirmButton, Field, MoneyInput, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { VISIT_KIND_KO, type VisitKind } from "./caseLabels";
import { ChangedNotice } from "./parts";
import { refreshInsurance, useOpened, visitOptions } from "./queries";

type Visit = components["schemas"]["MedicalNodeResponse"];

const KINDS: VisitKind[] = ["outpatient", "inpatient", "surgery", "follow_up", "pharmacy"];

/** A hospital visit and the pharmacy after it, saved together with what was paid. */
export function QuickVisitSheet({ caseId, onClose }: { caseId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todaySeoul();
  const [kind, setKind] = useState<VisitKind>("outpatient");
  const [occurredOn, setOccurredOn] = useState(today);
  const [hospital, setHospital] = useState("");
  const [hospitalAmount, setHospitalAmount] = useState("");
  const [pharmacy, setPharmacy] = useState("");
  const [pharmacyAmount, setPharmacyAmount] = useState("");
  const [payment, setPayment] = useState("");
  const [note, setNote] = useState("");
  const onlyPharmacy = kind === "pharmacy";

  const mutation = useWriteMutation({
    mutationFn: () => {
      const paid = paymentFields(payment);
      const withPharmacy = !onlyPharmacy && Boolean(pharmacy.trim() || pharmacyAmount);
      return apiCall(() =>
        apiClient.POST("/api/v1/insurance/cases/{case_id}/quick-visit", {
          params: {
            path: { case_id: caseId },
            header: { "Idempotency-Key": newIdempotencyKey() },
          },
          body: {
            occurred_on: occurredOn,
            visit_kind: kind,
            hospital_name: hospital.trim(),
            hospital_amount_krw: sanitizeKrwInput(hospitalAmount) || null,
            hospital_account_id: paid.account_id,
            hospital_card_id: paid.card_id,
            pharmacy_name: (withPharmacy && pharmacy.trim()) || null,
            pharmacy_amount_krw: (withPharmacy && sanitizeKrwInput(pharmacyAmount)) || null,
            pharmacy_account_id: withPharmacy ? paid.account_id : null,
            pharmacy_card_id: withPharmacy ? paid.card_id : null,
            note: note.trim() || null,
          },
        }),
      );
    },
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast("진료와 영수증을 저장했어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="진료와 영수증 추가"
      footer={
        <SheetFooter
          formId="visit-create"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="visit-create"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="진료 종류" htmlFor="qv-kind">
            <select
              id="qv-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as VisitKind)}
              className="sb-input"
            >
              {KINDS.map((value) => (
                <option key={value} value={value}>
                  {value === "pharmacy" ? "약국만" : VISIT_KIND_KO[value]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="다녀온 날" htmlFor="qv-date">
            <input
              id="qv-date"
              type="date"
              required
              max={today}
              value={occurredOn}
              onChange={(e) => setOccurredOn(e.target.value)}
              className="sb-input"
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={onlyPharmacy ? "약국 이름" : "병원 이름"} htmlFor="qv-hosp">
            <input
              id="qv-hosp"
              required
              value={hospital}
              onChange={(e) => setHospital(e.target.value)}
              placeholder={onlyPharmacy ? "온누리약국" : "연세정형외과"}
              className="sb-input"
            />
          </Field>
          <Field label={onlyPharmacy ? "약값" : "병원비"} htmlFor="qv-hamt">
            <MoneyInput id="qv-hamt" value={hospitalAmount} onChange={setHospitalAmount} />
          </Field>
        </div>
        {!onlyPharmacy && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="약국 이름" htmlFor="qv-pharm" optional>
              <input
                id="qv-pharm"
                value={pharmacy}
                onChange={(e) => setPharmacy(e.target.value)}
                placeholder="온누리약국"
                className="sb-input"
              />
            </Field>
            <Field label="약값" htmlFor="qv-pamt" optional>
              <MoneyInput id="qv-pamt" value={pharmacyAmount} onChange={setPharmacyAmount} />
            </Field>
          </div>
        )}
        <PaymentMethodSelect value={payment} onChange={setPayment} />
        <Field label="메모" htmlFor="qv-note" optional>
          <input
            id="qv-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="물리치료, 처방약 3일분"
            className="sb-input"
          />
        </Field>
      </form>
    </BottomSheet>
  );
}

/** A receipt for a visit that is already written down. */
export function AddReceiptSheet({
  visit,
  onClose,
  onEditVisit,
}: {
  visit: Visit;
  onClose: () => void;
  onEditVisit: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const today = todaySeoul();
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState(visit.start_on ?? today);
  const [payment, setPayment] = useState("");
  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/medical-expenses", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            case_id: visit.case_id,
            node_id: visit.id,
            amount_krw: sanitizeKrwInput(amount),
            occurred_on: occurredOn,
            provider_name: visit.provider_name ?? null,
            ...paymentFields(payment),
          },
        }),
      ),
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast("영수증을 적었어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  return (
    <BottomSheet
      open
      onClose={onClose}
      title="영수증 적기"
      subtitle={visit.provider_name || visit.label}
      action={
        <button type="button" className="sb-btn-ghost" onClick={onEditVisit}>
          진료 정보 수정
        </button>
      }
      footer={
        <SheetFooter
          formId="receipt-create"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled || !Number(amount)}
        />
      }
    >
      <form
        id="receipt-create"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <Field label="낸 금액" htmlFor="rc-amt">
          <MoneyInput id="rc-amt" required focusOnMount value={amount} onChange={setAmount} />
        </Field>
        <Field label="결제한 날" htmlFor="rc-dt">
          <input
            id="rc-dt"
            type="date"
            required
            max={today}
            value={occurredOn}
            onChange={(e) => setOccurredOn(e.target.value)}
            className="sb-input"
          />
        </Field>
        <PaymentMethodSelect value={payment} onChange={setPayment} />
      </form>
    </BottomSheet>
  );
}

/** The visit itself: where, when and what it was for. Amounts belong to its receipts. */
export function EditVisitSheet({
  visit,
  onClose,
  onRemoved,
}: {
  visit: Visit;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { opened, query, changed } = useOpened(visitOptions(visit.case_id, visit.id));
  if (opened)
    return <VisitEditor visit={opened} changed={changed} onClose={onClose} onRemoved={onRemoved} />;
  return (
    <BottomSheet open onClose={onClose} title="진료 정보 수정">
      <SheetLoading query={query} />
    </BottomSheet>
  );
}

function VisitEditor({
  visit,
  changed,
  onClose,
  onRemoved,
}: {
  visit: Visit;
  changed: boolean;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [provider, setProvider] = useState(visit.provider_name ?? visit.label);
  // A title of its own is rare: adding a visit uses the hospital name for both.
  const ownTitle = visit.label !== (visit.provider_name ?? visit.label);
  const [label, setLabel] = useState(visit.label);
  const [startOn, setStartOn] = useState(visit.start_on ?? "");
  const [note, setNote] = useState(visit.note ?? "");
  // A visit of one day moves as a whole; a longer stay keeps the day it ended.
  const longer = visit.end_on && visit.end_on !== visit.start_on && visit.end_on >= startOn;
  const endOn = visit.end_on ? (longer ? visit.end_on : startOn || null) : null;
  const params = {
    path: { case_id: visit.case_id, node_id: visit.id },
    header: { "If-Match": `"${visit.version}"` },
  };
  const save = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/cases/{case_id}/nodes/{node_id}", {
          params,
          body: {
            label: (ownTitle ? label.trim() : provider.trim()) || visit.label,
            provider_name: provider.trim() || null,
            start_on: startOn || null,
            end_on: endOn,
            note: note.trim() || null,
          },
        }),
      ),
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast("진료 정보를 저장했어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const remove = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.DELETE("/api/v1/insurance/cases/{case_id}/nodes/{node_id}", { params }),
      ),
    onSuccess: () => {
      toast("진료를 삭제했어요.");
      onRemoved();
      void refreshInsurance(qc);
    },
    onError: (err) =>
      toast({
        message:
          toApiError(err).code === "MEDICAL_NODE_IN_USE"
            ? "영수증이나 약국 기록이 이어져 있는 진료는 삭제할 수 없어요."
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
      title="진료 정보 수정"
      footer={
        <SheetFooter
          formId="visit-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={busy}
        />
      }
    >
      <form
        id="visit-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {outdated && <ChangedNotice what="진료 정보가" />}
        <Field label="병원이나 약국 이름" htmlFor="en-prov">
          <input
            id="en-prov"
            required={!ownTitle}
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className="sb-input"
          />
        </Field>
        {ownTitle && (
          <Field label="제목" htmlFor="en-lbl">
            <input
              id="en-lbl"
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="sb-input"
            />
          </Field>
        )}
        <Field label="다녀온 날" htmlFor="en-dt">
          <input
            id="en-dt"
            type="date"
            max={todaySeoul()}
            value={startOn}
            onChange={(e) => setStartOn(e.target.value)}
            className="sb-input"
          />
        </Field>
        <Field label="메모" htmlFor="en-note" optional>
          <input
            id="en-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="sb-input"
          />
        </Field>
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        <div className="-ml-2.5 flex flex-wrap">
          <ConfirmButton
            label="진료 삭제"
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
