/** A narrowed list is read this many experiments at a time. */
export const NARROWED_PAGE_SIZE = 100;

/** A search or filter looks through at most this many experiments. */
export const NARROWED_MAX_EXPERIMENTS = 1_000;

/** What a read of the later pages got: every page before a failing one is kept. */
export type RemainingPages<Row> = { rows: Row[]; failed: boolean };

/**
 * The pages after the first of a narrowed list, read one after the other and never together, up to
 * the limit. A failing page ends the read with the rows before it. A cancelled read throws.
 */
export async function loadRemainingPages<Row>({
  total,
  fetchPage,
  signal,
}: {
  total: number;
  fetchPage: (offset: number) => Promise<Row[]>;
  signal?: AbortSignal;
}): Promise<RemainingPages<Row>> {
  const rows: Row[] = [];
  const end = Math.min(total, NARROWED_MAX_EXPERIMENTS);
  for (let offset = NARROWED_PAGE_SIZE; offset < end; offset += NARROWED_PAGE_SIZE) {
    signal?.throwIfAborted();
    let page: Row[];
    try {
      page = await fetchPage(offset);
    } catch {
      signal?.throwIfAborted();
      return { rows, failed: true };
    }
    rows.push(...page);
    // A short page is the last one: the list ended (or shrank) since the first read.
    if (page.length < NARROWED_PAGE_SIZE) break;
  }
  signal?.throwIfAborted();
  return { rows, failed: false };
}
