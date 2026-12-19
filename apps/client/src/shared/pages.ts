interface CursorPage {
  next_cursor: string | null;
  items?: unknown[];
  values?: unknown[];
  revision_id?: string;
  version?: number;
}

/** Collect complete lists. A broken cursor or mixed revisions must not look like a complete result. */
export async function allPages<T extends CursorPage>(
  load: (cursor?: string) => Promise<T>,
  initial?: T,
): Promise<T> {
  const first = initial ?? (await load());
  if (!first.next_cursor) return first;
  const field = first.values ? "values" : "items";
  const rows = [...(first[field] ?? [])];
  const seen = new Set<string>();
  let cursor: string | null = first.next_cursor;
  while (cursor) {
    if (seen.has(cursor)) throw new Error("목록이 변경됐어요. 다시 불러와 주세요.");
    seen.add(cursor);
    const page = await load(cursor);
    if (
      first.revision_id &&
      (first.revision_id !== page.revision_id || first.version !== page.version)
    ) {
      throw new Error("월 기록이 변경됐어요. 다시 불러와 주세요.");
    }
    rows.push(...(page[field] ?? []));
    cursor = page.next_cursor;
  }
  return { ...first, [field]: rows, next_cursor: null };
}
