/** The statement Test it runs on traces picked by hand, in place of the query's matches. */
import { detectViewItem, outerClausesOf } from "./online-evaluation-batch.ts";
import type { EditorLevel } from "./online-evaluation-query-words.ts";
import { quoteLiteral } from "./online-evaluation-query-words.ts";

/** One picked trace, and the conversation it belongs to where it has one. */
export type PickedItem = Readonly<{ traceId: string; conversationId?: string | undefined }>;

const readsConversations = ({ statement, item }: { statement: string; item: EditorLevel }) =>
  (detectViewItem(statement) ?? item) === "conversation";

/** What the query is narrowed to: the picked traces, or their conversations when it reads those. */
export function pickedIdsOf({
  statement,
  item,
  picked,
}: {
  statement: string;
  item: EditorLevel;
  picked: readonly PickedItem[];
}): readonly string[] {
  const ids = readsConversations({ statement, item })
    ? picked.flatMap((one) => one.conversationId ?? [])
    : picked.map((one) => one.traceId);
  return [...new Set(ids)];
}

/** The query with its own conditions replaced by the ids, of which there is at least one. */
export function pickedStatementOf({
  statement,
  item,
  ids,
}: {
  statement: string;
  item: EditorLevel;
  ids: readonly string[];
}): string {
  const { body, where, tail } = outerClausesOf(statement);
  const head = body.slice(0, where ?? tail ?? body.length).trimEnd();
  const column = readsConversations({ statement, item }) ? "ConversationId" : "TraceId";
  const only = `${head}\nWHERE ${column} IN (${ids.map(quoteLiteral).join(", ")})`;
  // A second query after UNION holds conditions of its own, and reads the same variables.
  const rest = tail === undefined ? "" : body.slice(tail);
  return rest === "" || /^UNION\b/i.test(rest) ? only : `${only}\n${rest}`;
}
