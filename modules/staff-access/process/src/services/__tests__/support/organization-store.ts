import type { OrganizationIdPage, OrganizationIdPageInput } from "@langwatch/organization-contract";

/**
 * Organization ids in the store's own order, which is not JavaScript's (`org_2` after `org_10`
 * here, as a collation can put it), paged the way `listAllIds` pages them.
 */
export function organizationStore({ count }: { count: number }) {
  const ids = Array.from({ length: count }, (_, index) => `org_${index}`);
  const listAllIds = async ({
    after,
    limit,
  }: OrganizationIdPageInput = {}): Promise<OrganizationIdPage> => {
    const start = after === undefined ? 0 : ids.indexOf(after) + 1;
    const page = ids.slice(start, limit === undefined ? undefined : start + limit);
    const more = start + page.length < ids.length;
    return { ids: page, next: more ? (page.at(-1) ?? null) : null };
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
