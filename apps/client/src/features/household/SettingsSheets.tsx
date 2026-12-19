import { useToast } from "../../shared/ToastProvider";
import { useState, useEffect, type FormEvent } from "react";
import { useWriteMutation } from "../../shared/useWriteMutation";
import { apiCall, apiClient, errorMessageKo } from "../../platform/api";
import { BottomSheet } from "../../shared/BottomSheet";
import { type components } from "@sallimbook/api-client";
import { Trash2 } from "lucide-react";

export function ChangePasswordSheet({
  open,
  onClose,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { toast } = useToast();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  useEffect(() => {
    if (!open) {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    }
  }, [open]);

  const mutation = useWriteMutation({
    mutationFn: () => {
      if (newPassword.length < 15) {
        throw new Error("새 비밀번호는 15자 이상으로 입력해 주세요.");
      }
      if (newPassword !== confirmPassword) {
        throw new Error("새 비밀번호 확인이 일치하지 않아요.");
      }
      return apiCall(() =>
        apiClient.POST("/api/v1/auth/password", {
          body: {
            current_password: currentPassword,
            new_password: newPassword,
          },
        }),
      );
    },
    onSuccess: () => {
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast("비밀번호를 변경했어요. 다른 기기는 자동으로 로그아웃돼요.");
      onChanged();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet open={open} onClose={onClose} title="비밀번호 변경">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="pw-cur" className="text-xs font-semibold text-[var(--text-secondary)]">
            현재 비밀번호 *
          </label>
          <input
            id="pw-cur"
            type="password"
            required
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="pw-new" className="text-xs font-semibold text-[var(--text-secondary)]">
            새 비밀번호 (15자 이상) *
          </label>
          <input
            id="pw-new"
            type="password"
            required
            minLength={15}
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="pw-cf" className="text-xs font-semibold text-[var(--text-secondary)]">
            새 비밀번호 확인 *
          </label>
          <input
            id="pw-cf"
            type="password"
            required
            minLength={15}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
            {mutation.isPending ? "변경 중..." : "비밀번호 변경"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

export function RevokeOtherDevicesSheet({
  open,
  onClose,
  onRevoked,
}: {
  open: boolean;
  onClose: () => void;
  onRevoked: () => void;
}) {
  const { toast } = useToast();
  const [password, setPassword] = useState("");

  useEffect(() => {
    if (!open) setPassword("");
  }, [open]);

  const mutation = useWriteMutation({
    mutationFn: () =>
      apiCall(() =>
        apiClient.POST("/api/v1/devices/revoke-others", {
          body: { password },
        }),
      ),
    onSuccess: (res) => {
      setPassword("");
      toast(`다른 기기 ${res.revoked_devices}대의 로그인을 해제했어요.`);
      onRevoked();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="다른 기기 모두 로그아웃"
      subtitle="현재 기기를 제외한 모든 기기의 세션을 종료해요."
    >
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          mutation.mutate();
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="rod-pw" className="text-xs font-semibold text-[var(--text-secondary)]">
            계정 비밀번호 확인 *
          </label>
          <input
            id="rod-pw"
            type="password"
            required
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="sb-btn-secondary">
            취소
          </button>
          <button type="submit" disabled={mutation.disabled} className="sb-btn-danger">
            {mutation.isPending ? "해제 중..." : "모두 로그아웃"}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

export function EditPersonSheet({
  person,
  onClose,
  onSaved,
}: {
  person: components["schemas"]["PersonResponse"] | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [relation, setRelation] = useState<"child" | "parent" | "other">("child");
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    if (!person) return;
    setName(person.display_name);
    setRelation(
      person.relation === "parent" || person.relation === "other" ? person.relation : "child",
    );
    setConfirmRemove(false);
  }, [person]);

  const mutation = useWriteMutation({
    mutationFn: (active: boolean) => {
      if (!person) throw new Error("missing person");
      return apiCall(() =>
        apiClient.PATCH("/api/v1/household/people/{person_id}", {
          params: {
            path: { person_id: person.id },
            header: { "If-Match": `"${person.version}"` },
          },
          body: active ? { display_name: name.trim(), relation } : { active: false },
        }),
      );
    },
    onSuccess: (_res, active) => {
      toast(active ? "가족 구성원 정보를 수정했어요." : "가족 구성원을 비활성화했어요.");
      onSaved();
    },
    onError: (err) => toast({ message: errorMessageKo(err), tone: "error" }),
  });

  if (!person) return null;

  return (
    <BottomSheet open={Boolean(person)} onClose={onClose} title="가족 구성원 수정">
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          mutation.mutate(true);
        }}
        className="space-y-4"
      >
        <div className="space-y-1">
          <label htmlFor="efp-name" className="text-xs font-semibold text-[var(--text-secondary)]">
            이름 (표시명) *
          </label>
          <input
            id="efp-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="sb-input"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="efp-rel" className="text-xs font-semibold text-[var(--text-secondary)]">
            관계
          </label>
          <select
            id="efp-rel"
            value={relation}
            onChange={(e) => setRelation(e.target.value as "child" | "parent" | "other")}
            className="sb-input"
          >
            <option value="child">자녀 (기본 합계 포함)</option>
            <option value="parent">부모님 (기본 별도 관리)</option>
            <option value="other">기타 가족</option>
          </select>
        </div>
        <div className="flex items-center justify-between gap-2 pt-2">
          {confirmRemove ? (
            <button
              type="button"
              disabled={mutation.disabled}
              onClick={() => mutation.mutate(false)}
              className="sb-btn-danger !min-h-9 !px-3 text-xs"
            >
              비활성화 확인
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmRemove(true)}
              className="sb-btn-ghost !min-h-9 !px-2.5 text-xs text-[var(--danger)]"
            >
              <Trash2 className="h-3.5 w-3.5" /> 비활성화
            </button>
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="sb-btn-secondary">
              취소
            </button>
            <button type="submit" disabled={mutation.disabled} className="sb-btn-primary">
              {mutation.isPending ? "저장 중..." : "저장"}
            </button>
          </div>
        </div>
      </form>
    </BottomSheet>
  );
}
