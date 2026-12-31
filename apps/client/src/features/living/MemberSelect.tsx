import { useHouseholdPeople } from "../../shared/OwnerFilterBar";
import { Field } from "../../shared/ui";

/** Income belongs to someone who signs in, so only the two of you are listed. */
export function useEarners(preferred: string) {
  const { data: people } = useHouseholdPeople();
  const earners = (people ?? []).flatMap((p) =>
    p.active && p.member_id ? [{ id: p.member_id, name: p.display_name }] : [],
  );
  return {
    earners,
    resolve: (chosen: string) => chosen || preferred || earners[0]?.id || "",
  };
}

export function MemberSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (memberId: string) => void;
}) {
  const { earners } = useEarners("");
  return (
    <Field label="누구 수입인가요?" htmlFor={id}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="sb-input">
        {earners.map((earner) => (
          <option key={earner.id} value={earner.id}>
            {earner.name}
          </option>
        ))}
      </select>
    </Field>
  );
}
