import { parseMediaRefs, type TraceMediaRef } from "@langwatch/trace-contract";

const STORED_FILE_URL = /\/api\/files\/[\w/%-]+/g;

/** The stored-file addresses still readable in content after a viewer's protections ran. */
export function storedFileUrlsIn(content: readonly unknown[]): ReadonlySet<string> {
  return new Set(
    content.flatMap((value) => {
      const text = typeof value === "string" ? value : (JSON.stringify(value) ?? "");

      return text.match(STORED_FILE_URL) ?? [];
    }),
  );
}

/**
 * The refs a viewer who may not see tool calls keeps. A role proves nothing, since some providers
 * put a tool's result in a user or assistant message, so a ref stays only where the content this
 * viewer is shown still holds its address.
 */
export function mediaRefsShownIn({
  refs,
  shownUrls,
}: {
  refs: readonly TraceMediaRef[];
  shownUrls: ReadonlySet<string>;
}): TraceMediaRef[] {
  return refs.filter(
    (ref) => ref.role !== "tool" && ref.role !== "function" && shownUrls.has(ref.url),
  );
}

/** {@link mediaRefsShownIn} over a stored refs attribute; undefined when no ref is left. */
export function findSerializedMediaRefsShownIn({
  serialized,
  shownUrls,
}: {
  serialized: string;
  shownUrls: ReadonlySet<string>;
}): string | undefined {
  const refs = mediaRefsShownIn({ refs: parseMediaRefs(serialized), shownUrls });

  return refs.length > 0 ? JSON.stringify(refs) : undefined;
}
