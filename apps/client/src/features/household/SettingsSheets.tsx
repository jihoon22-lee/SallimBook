import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { components } from "@sallimbook/api-client";
import { apiCall, apiClient, errorMessageKo, newIdempotencyKey } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { invalidateFinancial } from "../../shared/invalidations";
import { PEOPLE_QUERY_KEY, type HouseholdPerson } from "../../shared/OwnerFilterBar";
import { useToast } from "../../shared/ToastProvider";
import { Choice, ConfirmButton, Field, Row, Rows, SheetFooter } from "../../shared/ui";
import { useWriteMutation } from "../../shared/useWriteMutation";

type Relation = components["schemas"]["PersonCreate"]["relation"];

const MIN_PASSWORD = 15;

function PasswordField({
  id,
  label,
  current = false,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  /** The password in use now, not a new one. */
  current?: boolean;
  value: string;
  onChange: (next: string) => void;
  error?: string | false;
}) {
  return (
    <Field
      label={label}
      htmlFor={id}
      hint={
        error && (
          <span role="alert" className="text-[var(--danger)]">
            {error}
          </span>
        )
      }
    >
      <input
        id={id}
        type="password"
        required
        minLength={current ? undefined : MIN_PASSWORD}
        autoComplete={current ? "current-password" : "new-password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="sb-input"
      />
    </Field>
  );
}

export function ChangePasswordSheet({
  onClose,
  onChanged,
}: {
  onClose: () => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/auth/password", {
          body: { current_password: current, new_password: next },
        }),
      ),
    onSuccess: () => {
      onChanged();
      toast("비밀번호를 변경했어요. 다른 기기는 자동으로 로그아웃돼요.");
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="비밀번호 변경"
      footer={
        <SheetFooter
          formId="password"
          submitLabel="비밀번호 변경"
          pendingLabel="변경 중..."
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="password"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(true);
          if (next === again) mutation.mutate();
        }}
      >
        <PasswordField
          id="pw-cur"
          label="지금 비밀번호"
          current
          value={current}
          onChange={setCurrent}
        />
        <PasswordField
          id="pw-new"
          label={`새 비밀번호, ${MIN_PASSWORD}자 이상`}
          value={next}
          onChange={setNext}
        />
        <PasswordField
          id="pw-cf"
          label="새 비밀번호 확인"
          value={again}
          onChange={setAgain}
          error={submitted && next !== again && "새 비밀번호 확인이 일치하지 않아요."}
        />
      </form>
    </BottomSheet>
  );
}

export function RevokeOtherDevicesSheet({
  onClose,
  onRevoked,
}: {
  onClose: () => void;
  onRevoked: () => void;
}) {
  const { toast } = useToast();
  const [password, setPassword] = useState("");
  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() => apiClient.POST("/api/v1/devices/revoke-others", { body: { password } })),
    onSuccess: (res) => {
      onRevoked();
      toast(`다른 기기 ${res.revoked_devices}대에서 로그아웃했어요.`);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
  return (
    <BottomSheet
      open
      onClose={onClose}
      title="다른 기기 모두 로그아웃"
      subtitle="이 기기는 로그인한 채로 남아요."
      footer={
        <SheetFooter
          formId="revoke-others"
          submitLabel="모두 로그아웃"
          pendingLabel="로그아웃 중..."
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="revoke-others"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <PasswordField
          id="rod-pw"
          label="내 비밀번호"
          current
          value={password}
          onChange={setPassword}
        />
      </form>
    </BottomSheet>
  );
}

const RELATIONS: Array<{ value: Relation; label: string }> = [
  { value: "child", label: "자녀" },
  { value: "parent", label: "부모님" },
  { value: "other", label: "다른 가족" },
];

function PersonFields({
  prefix,
  name,
  onName,
  relation,
  onRelation,
}: {
  prefix: "fp" | "efp";
  name: string;
  onName: (next: string) => void;
  relation: Relation;
  onRelation: (next: Relation) => void;
}) {
  // The relation decides once, when something is added. What is already there keeps its place.
  const items = prefix === "efp" ? "앞으로 추가하는 이 가족 명의는" : "이 가족 명의는";
  return (
    <>
      <Field label="부르는 이름" htmlFor={`${prefix}-name`}>
        <input
          id={`${prefix}-name`}
          required
          maxLength={80}
          value={name}
          onChange={(e) => onName(e.target.value)}
          placeholder="첫째, 친정어머니"
          className="sb-input"
        />
      </Field>
      <Field
        label="관계"
        hint={
          relation === "parent"
            ? `${items} 우리 집 합계에서 빼고 따로 보여 드려요. 항목마다 바꿀 수 있어요.`
            : `${items} 우리 집 합계에 들어가요. 항목마다 바꿀 수 있어요.`
        }
      >
        <Choice label="관계" value={relation} onChange={onRelation} options={RELATIONS} />
      </Field>
    </>
  );
}

export function AddPersonSheet({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [relation, setRelation] = useState<Relation>("child");
  const [key] = useState(newIdempotencyKey);

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/household/people", {
          params: { header: { "Idempotency-Key": key } },
          body: { display_name: name.trim(), relation },
        }),
      ),
    onSuccess: async () => {
      onClose();
      toast(`${name.trim()} 추가했어요. 이제 명의로 고를 수 있어요.`);
      await invalidateFinancial(qc, [PEOPLE_QUERY_KEY]);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="가족 추가"
      footer={
        <SheetFooter
          formId="person-add"
          submitLabel="저장"
          pending={mutation.isPending}
          disabled={mutation.disabled}
        />
      }
    >
      <form
        id="person-add"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          mutation.mutate();
        }}
      >
        <PersonFields
          prefix="fp"
          name={name}
          onName={setName}
          relation={relation}
          onRelation={setRelation}
        />
      </form>
    </BottomSheet>
  );
}

function usePersonChange(onSaved: () => void) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useWriteMutation({
    mutationFn: ({
      person,
      change,
    }: {
      person: HouseholdPerson;
      change: components["schemas"]["PersonPatch"];
      saved: string;
    }) =>
      apiCall(() =>
        apiClient.PATCH("/api/v1/household/people/{person_id}", {
          params: {
            path: { person_id: person.id },
            header: { "If-Match": `"${person.version}"` },
          },
          body: change,
        }),
      ),
    onSuccess: async (person, { saved }) => {
      // The next change starts from the version just saved, without waiting for the refresh.
      qc.setQueryData<HouseholdPerson[]>(PEOPLE_QUERY_KEY, (people) =>
        people?.map((each) => (each.id === person.id ? person : each)),
      );
      onSaved();
      toast(saved);
      await invalidateFinancial(qc, [PEOPLE_QUERY_KEY]);
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });
}

export function EditPersonSheet({
  person: opened,
  onClose,
}: {
  person: HouseholdPerson;
  onClose: () => void;
}) {
  const [person] = useState(opened);
  const [name, setName] = useState(person.display_name);
  const [relation, setRelation] = useState<Relation>(
    person.relation === "parent" || person.relation === "other" ? person.relation : "child",
  );
  const save = usePersonChange(onClose);
  const remove = usePersonChange(onClose);
  const disabled = save.disabled || remove.disabled;

  return (
    <BottomSheet
      open
      onClose={onClose}
      title="가족 수정"
      footer={
        <SheetFooter
          formId="person-edit"
          submitLabel="저장"
          pending={save.isPending}
          disabled={disabled}
        />
      }
    >
      <form
        id="person-edit"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({
            person,
            change: { display_name: name.trim(), relation },
            saved: "가족 정보를 저장했어요.",
          });
        }}
      >
        <PersonFields
          prefix="efp"
          name={name}
          onName={setName}
          relation={relation}
          onRelation={setRelation}
        />
      </form>
      <div className="mt-3 border-t border-[var(--border)] pt-2">
        <div className="-ml-2.5">
          <ConfirmButton
            label="목록에서 빼기"
            confirmLabel="정말 빼기"
            tone="neutral"
            pending={remove.isPending}
            disabled={disabled}
            onConfirm={() =>
              remove.mutate({
                person,
                change: { active: false },
                saved: `${person.display_name} 목록에서 뺐어요. 기록은 그대로 남아 있어요.`,
              })
            }
          />
        </div>
        <p className="text-xs text-[var(--text-muted)]">
          새 기록에서 고를 수 없게 돼요. 지금까지의 기록은 남고, 언제든 다시 넣을 수 있어요.
        </p>
      </div>
    </BottomSheet>
  );
}

/** People taken off the list, with a way back. */
export function RemovedPeopleSheet({
  people,
  onClose,
}: {
  people: HouseholdPerson[];
  onClose: () => void;
}) {
  const restore = usePersonChange(onClose);
  return (
    <BottomSheet open onClose={onClose} title="목록에서 뺀 가족">
      <Rows label="목록에서 뺀 가족">
        {people.map((person) => (
          <Row
            key={person.id}
            title={person.display_name}
            end={
              <button
                type="button"
                className="sb-btn-secondary shrink-0"
                aria-label={`${person.display_name} 다시 넣기`}
                disabled={restore.disabled}
                onClick={() =>
                  restore.mutate({
                    person,
                    change: { active: true },
                    saved: `${person.display_name} 다시 넣었어요.`,
                  })
                }
              >
                다시 넣기
              </button>
            }
          />
        ))}
      </Rows>
    </BottomSheet>
  );
}
