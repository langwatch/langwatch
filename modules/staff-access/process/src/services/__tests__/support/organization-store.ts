import type { OrganizationIdPage, OrganizationIdPageInput } from "@langwatch/organization-contract";

/** A collation unlike JavaScript's string order: `org_4` sorts before `org_10` here. */
const collation = new Intl.Collator("en", { numeric: true });

/**
 * Organization ids sorted and paged by the store's collation, as `listAllIds` pages them:
 * `id > after` in that collation, so a cursor whose organization is gone still reads on.
 */
export function organizationStore({ count }: { count: number }) {
  const ids = Array.from({ length: count }, (_, index) => `org_${index}`).toSorted((a, b) =>
    collation.compare(a, b),
  );
  const listAllIds = async ({
    after,
    limit,
  }: OrganizationIdPageInput = {}): Promise<OrganizationIdPage> => {
    const rest = ids.filter((id) => after === undefined || collation.compare(id, after) > 0);
    const page = limit === undefined ? rest : rest.slice(0, limit);
    return { ids: page, next: page.length < rest.length ? (page.at(-1) ?? null) : null };
  };
  return { ids, listAllIds };
}

/** A cursor as handed out before the scan was bounded: the function's name and a key. */
export function cursorBeforeTheScan({ name, key }: { name: string; key: string }): string {
  return Buffer.from(JSON.stringify({ f: name, k: key })).toString("base64url");
}

type Page<Row> = { items: Row[]; truncated: boolean; nextCursor: string | null };

/** Every page of a scan, following each `nextCursor`, and the organizations each call checked. */
export async function walkPages<Row>({
  read,
  checked,
}: {
  read: (cursor: string | undefined) => Promise<Page<Row>>;
  checked: { count: number };
}): Promise<{ rows: Row[]; checksPerCall: number[] }> {
  const rows: Row[] = [];
  const checksPerCall: number[] = [];
  let cursor: string | undefined;
  for (let call = 0; call < 100; call += 1) {
    checked.count = 0;
    const page = await read(cursor);
    checksPerCall.push(checked.count);
    rows.push(...page.items);
    if (page.nextCursor === null) return { rows, checksPerCall };
    cursor = page.nextCursor;
  }
  throw new Error("the walk never reached its last page");
}
