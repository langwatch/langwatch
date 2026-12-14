/** A narrowed list is read this many experiments at a time. */
export const NARROWED_PAGE_SIZE = 100;

/** A search or filter looks through at most this many experiments. */
export const NARROWED_MAX_EXPERIMENTS = 1_000;

/**
 * The pages after the first of a narrowed list, read one after the other and never together, up to
 * the limit. A cancelled read asks for no further page.
 */
export async function loadRemainingPages<Row>({
  total,
  fetchPage,
  signal,
}: {
  total: number;
  fetchPage: (offset: number) => Promise<Row[]>;
  signal?: AbortSignal;
}): Promise<Row[]> {
  const rows: Row[] = [];
  const end = Math.min(total, NARROWED_MAX_EXPERIMENTS);
  for (let offset = NARROWED_PAGE_SIZE; offset < end; offset += NARROWED_PAGE_SIZE) {
    signal?.throwIfAborted();
    const page = await fetchPage(offset);
    rows.push(...page);
    // A short page is the last one: the list ended (or shrank) since the first read.
    if (page.length < NARROWED_PAGE_SIZE) break;
  }
  signal?.throwIfAborted();
  return rows;
}
