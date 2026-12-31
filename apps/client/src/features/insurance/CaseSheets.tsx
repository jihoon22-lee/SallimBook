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
import { todaySeoul } from "../../shared/format";
import { OwnerSelect, useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { SheetLoading } from "../../shared/Skeleton";
import { useToast } from "../../shared/ToastProvider";
import { Choice, ConfirmButton, Field, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { useAuth } from "../auth/AuthProvider";
import { ChangedNotice } from "./parts";
import { caseOptions, refreshInsurance, useOpened } from "./queries";

type Case = components["schemas"]["CaseResponse"];

interface Draft {
  title: string;
  patientId: string;
  startOn: string;
  note: string;
}

export function CreateCaseSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (caseId: string) => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { member } = useAuth();
  const { data: people } = useHouseholdPeople();
  const [draft, setDraft] = useState<Draft>(() => ({
    title: "",
    patientId: "",
    startOn: todaySeoul(),
    note: "",
  }));
  const patientId =
    draft.patientId || member?.member_id || people?.find((person) => person.active)?.id || "";

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/insurance/cases", {
          params: { header: { "Idempotency-Key": newIdempotencyKey() } },
          body: {
            title: draft.title.trim(),
            patient_member_id: patientId,
            start_on: draft.startOn,
            treatment_state: "ongoing",
            financial_state: "open",
            diagnosis_note: draft.note.trim() || null,
          },
        }),
      ),
    onSuccess: (created) => {
      toast("사건을 만들었어요.");
      onCreated(created.id);
      void refreshInsurance(qc);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="보험 사건 추가"
      subtitle="병원에 간 일 하나를 사건으로 묶어 영수증부터 보험금까지 이어서 적어요."
      footer={
        <SheetFooter
          formId="case-create"
          submitLabel="사건 만들기"
          pendingLabel="만드는 중..."
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="case-create"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <CaseFields prefix="ic" draft={{ ...draft, patientId }} onChange={setDraft} />
      </form>
    </BottomSheet>
  );
}

/** Loads the case itself: lists leave out the diagnosis note, and saving must not wipe it. */
export function EditCaseSheet({
  caseId,
  onClose,
  onRemoved,
}: {
  caseId: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const { opened, query, changed } = useOpened(caseOptions(caseId));
  if (opened)
    return <CaseEditor opened={opened} changed={changed} onClose={onClose} onRemoved={onRemoved} />;
  return (
    <BottomSheet open onClose={onClose} title="보험 사건 수정">
      <SheetLoading query={query} />
    </BottomSheet>
  );
}

function CaseEditor({
  opened,
  changed,
  onClose,
  onRemoved,
}: {
  opened: Case;
  changed: boolean;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft>(() => ({
    title: opened.title,
    patientId: opened.patient_member_id,
    startOn: opened.start_on,
    note: opened.diagnosis_note ?? "",
  }));
  const [treatment, setTreatment] = useState(opened.treatment_state ?? "ongoing");
  const [endOn, setEndOn] = useState(opened.end_on ?? "");
  const [settlement, setSettlement] = useState(opened.financial_state ?? "open");
  const params = {
    path: { case_id: opened.id },
    header: { "If-Match": `"${opened.version}"` },
  };

  const save = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/insurance/cases/{case_id}", {
          params,
          body: {
            title: draft.title.trim(),
            patient_member_id: draft.patientId,
            start_on: draft.startOn,
            end_on: treatment === "ended" ? endOn : null,
            treatment_state: treatment,
            financial_state: settlement,
            diagnosis_note: draft.note.trim() || null,
            reason: "보험 사건 수정",
          },
        }),
      ),
    onSuccess: async () => {
      await refreshInsurance(qc);
      toast("사건을 저장했어요.");
      onClose();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  const remove = useWriteMutation({
    mutationFn: () =>
      apiCall(() => apiClient.DELETE("/api/v1/insurance/cases/{case_id}", { params })),
    onSuccess: () => {
      toast("사건을 삭제했어요.");
      onRemoved();
      void refreshInsurance(qc);
    },
    onError: (err) =>
      toast({
        message:
          toApiError(err).code === "INSURANCE_CASE_IN_USE"
            ? "기록이 있는 사건은 삭제할 수 없어요. 정산을 끝남으로 바꾸면 끝난 사건으로 옮겨져요."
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
      title="보험 사건 수정"
      footer={
        <SheetFooter
          formId="case-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={busy}
        />
      }
    >
      <form
        id="case-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {outdated && <ChangedNotice what="사건이" />}
        <CaseFields prefix="eic" draft={draft} onChange={setDraft} />
        <Field label="치료">
          <Choice
            label="치료"
            options={[
              { value: "ongoing", label: "치료 중" },
              { value: "ended", label: "치료 끝남" },
            ]}
            value={treatment}
            onChange={(next) => {
              setTreatment(next);
              setEndOn(next === "ended" ? endOn || todaySeoul() : "");
            }}
          />
        </Field>
        {treatment === "ended" && (
          <Field label="치료가 끝난 날" htmlFor="eic-end">
            <input
              id="eic-end"
              type="date"
              required
              min={draft.startOn}
              value={endOn}
              onChange={(e) => setEndOn(e.target.value)}
              className="sb-input"
            />
          </Field>
        )}
        <Field
          label="보험금 정산"
          hint={settlement === "settled" && "목록에서 끝난 사건으로 옮겨져요."}
        >
          <Choice
            label="보험금 정산"
            options={[
              { value: "open", label: "진행 중" },
              { value: "settled", label: "끝남" },
            ]}
            value={settlement}
            onChange={setSettlement}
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

function CaseFields({
  prefix,
  draft,
  onChange,
}: {
  prefix: string;
  draft: Draft;
  onChange: (next: Draft) => void;
}) {
  const { data: people } = useHouseholdPeople();
  const set = (patch: Partial<Draft>) => onChange({ ...draft, ...patch });
  return (
    <>
      <Field label="사건 이름" htmlFor={`${prefix}-title`}>
        <input
          id={`${prefix}-title`}
          required
          value={draft.title}
          onChange={(e) => set({ title: e.target.value })}
          placeholder="발목 염좌 통원"
          className="sb-input"
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="진료받는 사람" htmlFor={`${prefix}-who`}>
          <OwnerSelect
            id={`${prefix}-who`}
            people={people}
            value={draft.patientId}
            onChange={(patientId) => set({ patientId })}
            allowJoint={false}
          />
        </Field>
        <Field label="시작일" htmlFor={`${prefix}-${prefix === "ic" ? "date" : "start"}`}>
          <input
            id={`${prefix}-${prefix === "ic" ? "date" : "start"}`}
            type="date"
            required
            value={draft.startOn}
            onChange={(e) => set({ startOn: e.target.value })}
            className="sb-input"
          />
        </Field>
      </div>
      <Field label="진단과 메모" htmlFor={`${prefix}-note`} optional>
        <input
          id={`${prefix}-note`}
          value={draft.note}
          onChange={(e) => set({ note: e.target.value })}
          placeholder="정형외과 물리치료 3회"
          className="sb-input"
        />
      </Field>
    </>
  );
}
