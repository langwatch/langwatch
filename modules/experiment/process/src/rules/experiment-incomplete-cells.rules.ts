/**
 * Whether a cell is an incomplete copy of a stored one: a placeholder where a text was, its costs
 * left out, or both.
 * Spec: modules/experiment/specs/experiment-board-save.feature
 */
import type { TargetRowMetadata } from "@langwatch/experiment-contract";

/** What stands in for a text that was left out. */
const PLACEHOLDER_TEXT = "[REDACTED]";

/** A cell as it was sent, beside a stored one. */
type ComparedCell = Readonly<{ sent: unknown; stored: unknown }>;
type Metadata = TargetRowMetadata | null | undefined;

/** What a copy of a verdict may lack: its costs, its raw answer and what explains it. */
const LEFT_OUT_OF_VERDICTS: ReadonlySet<string> = new Set([
  "cost",
  "total_cost",
  "response_cost",
  "usage",
  "_hidden_params",
  "raw_response",
  "reason",
  "domainError",
]);
const NOTHING: ReadonlySet<string> = new Set();

export const isPresent = (value: unknown): boolean => value !== null && value !== undefined;

const isFields = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/** A field left out says the same as an empty one. */
function isCopy({
  sent,
  stored,
  mayLack,
}: ComparedCell & Readonly<{ mayLack: ReadonlySet<string> }>): boolean {
  if (sent === stored) return true;
  if (!isPresent(stored)) return !isPresent(sent);
  if (sent === PLACEHOLDER_TEXT) return true;
  if (!isFields(sent) || !isFields(stored)) return false;
  if (Array.isArray(sent) !== Array.isArray(stored)) return false;

  for (const name of Object.keys(stored)) {
    if (mayLack.has(name) && !isPresent(sent[name])) continue;
    if (!isCopy({ sent: sent[name], stored: stored[name], mayLack })) return false;
  }
  return Object.keys(sent).every((name) => Object.hasOwn(stored, name) || !isPresent(sent[name]));
}

/** A page words a coded error itself, so that error's own message never tells two apart. */
function isVerdictCopy({ sent, stored }: ComparedCell): boolean {
  if (isCopy({ sent, stored, mayLack: LEFT_OUT_OF_VERDICTS })) return true;
  if (!isFields(sent) || !isFields(stored)) return false;

  const hasNoTrace = Array.isArray(sent.traceback) && sent.traceback.length === 0;
  const comparable = {
    ...sent,
    ...(isPresent(stored.domainError) ? { details: stored.details } : {}),
    ...(hasNoTrace ? { traceback: stored.traceback } : {}),
  };
  return isCopy({ sent: comparable, stored, mayLack: LEFT_OUT_OF_VERDICTS });
}

export const isCellCopy = ({
  isVerdict,
  ...cell
}: ComparedCell & Readonly<{ isVerdict: boolean }>): boolean =>
  isVerdict ? isVerdictCopy(cell) : isCopy({ ...cell, mayLack: NOTHING });

/** Metadata of the same run of a cell. Metadata that was cleared is no copy. */
export function isMetadataCopy({ sent, stored }: { sent: Metadata; stored: Metadata }): boolean {
  if (!sent) return !stored;
  const held: TargetRowMetadata = stored ?? {};
  return (
    sent.traceId === held.traceId &&
    sent.duration === held.duration &&
    (sent.cost ?? held.cost) === held.cost &&
    (!sent.domainError ||
      isCopy({ sent: sent.domainError, stored: held.domainError, mayLack: NOTHING }))
  );
}

/** Whether the stored value has a cost that the one sent lacks. */
export const isCostLeftOut = ({ sent, stored }: ComparedCell): boolean =>
  isFields(sent) && isFields(stored) && isPresent(stored.cost) && !isPresent(sent.cost);

/** Whether a value holds placeholders where its text was, so it is no result of its own. */
export function holdsPlaceholder({
  value,
  isVerdict,
}: {
  value: unknown;
  isVerdict: boolean;
}): boolean {
  if (value === PLACEHOLDER_TEXT) return true;
  if (!isFields(value)) return false;
  if (isVerdict && value.details === PLACEHOLDER_TEXT) return true;
  const held = Object.values(value).filter(isPresent);
  return held.length > 0 && held.every((field) => field === PLACEHOLDER_TEXT);
}
