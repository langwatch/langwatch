/** The commit message this release writes when a person pins a workflow version (ADR-269). */
const PIN_MESSAGE_PREFIX = "Stays on workflow version ";

/**
 * The message #10755 wrote for both "Pin version N" and "Use version N". Only a move the history
 * proves was "Use version N" keeps the pin chosen or automatic; any other is a choice (ADR-269).
 */
const OLD_PIN_MESSAGE_PREFIX = "Runs workflow version ";

/** The commit message of the evaluator version that pins a workflow version. */
export function workflowPinCommitMessage(version: string): string {
  return `${PIN_MESSAGE_PREFIX}${version}`;
}

/** The commit message of the evaluator version that unpins one. */
export const FOLLOW_LATEST_COMMIT_MESSAGE = "Follows the latest workflow version";

type PinnedVersion = {
  id: string;
  version: number;
  workflowId: string | null;
  workflowVersionId: string | null;
  commitMessage: string | null;
};

type PinnedRow = { workflowId: string | null; workflowVersionId?: string | null };

/** Which evaluator versions hold a pin a person chose, and whether the evaluator row does. */
export type WorkflowPinChoices = {
  /** Versions holding a pin nobody chose: written at create, on a workflow change or at upgrade. */
  automaticVersionIds: string[];
  /** Whether the row holds a pin nobody chose. */
  automaticRow: boolean;
};

/** The number people read for a workflow version, by its id; absent when it is not known. */
export type WorkflowPinNumbers = ReadonlyMap<string, number>;

/**
 * Walks the versions oldest first. A pin is chosen when a version wrote it as a choice (see
 * `choosesPin`), and stays chosen while later versions keep the same workflow and pin, or move
 * it with a proven #10755 "Use version N" (see `provenUseMove`).
 */
export function workflowPinChoicesOf(input: {
  row: PinnedRow;
  versions: readonly PinnedVersion[];
  pinNumbers?: WorkflowPinNumbers;
}): WorkflowPinChoices {
  const ordered = input.versions.toSorted((left, right) => left.version - right.version);
  const pinNumbers = input.pinNumbers ?? new Map<string, number>();
  const automaticVersionIds: string[] = [];
  let chosen = false;
  let previous: PinnedVersion | undefined;
  for (const version of ordered) {
    if (!version.workflowVersionId) chosen = false;
    else if (choosesPin({ version, previous, pinNumbers })) chosen = true;
    else if (!samePin(previous, version) && !provenUseMove({ version, previous, pinNumbers }))
      chosen = false;
    if (version.workflowVersionId && !chosen) automaticVersionIds.push(version.id);
    previous = version;
  }
  const rowPin = input.row.workflowVersionId ?? null;
  const latestChosen =
    previous !== undefined &&
    !automaticVersionIds.includes(previous.id) &&
    samePin(previous, input.row);
  return { automaticVersionIds, automaticRow: rowPin !== null && !latestChosen };
}

/**
 * The predecessor pins whose numbers tell a #10755 "Use version N" apart from its "Pin version
 * N": one per version with #10755's message that follows a pin on the same workflow.
 */
export function workflowPinsToNumber(input: {
  versions: readonly PinnedVersion[];
}): { workflowId: string; workflowVersionId: string }[] {
  const ordered = input.versions.toSorted((left, right) => left.version - right.version);
  return ordered.flatMap((version, index) => {
    const previous = ordered[index - 1];
    if (!(version.commitMessage ?? "").startsWith(OLD_PIN_MESSAGE_PREFIX)) return [];
    if (!previous?.workflowVersionId || !previous.workflowId) return [];
    if (previous.workflowId !== version.workflowId) return [];
    return [{ workflowId: previous.workflowId, workflowVersionId: previous.workflowVersionId }];
  });
}

/** A pin message, or #10755's one on any version the history does not prove a Use move. */
function choosesPin(input: {
  version: PinnedVersion;
  previous: PinnedVersion | undefined;
  pinNumbers: WorkflowPinNumbers;
}): boolean {
  const message = input.version.commitMessage ?? "";
  if (message.startsWith(PIN_MESSAGE_PREFIX)) return true;
  return message.startsWith(OLD_PIN_MESSAGE_PREFIX) && !provenUseMove(input);
}

/**
 * #10755's "Use version N" moved a pin within its workflow to a newer published version. Only a
 * predecessor pin on that workflow known to be older than N proves it; anything else may be
 * "Pin version N" whose predecessor #10755's step pinned later, so it stays a choice.
 */
function provenUseMove(input: {
  version: PinnedVersion;
  previous: PinnedVersion | undefined;
  pinNumbers: WorkflowPinNumbers;
}): boolean {
  const message = input.version.commitMessage ?? "";
  if (!message.startsWith(OLD_PIN_MESSAGE_PREFIX)) return false;
  const target = Number(message.slice(OLD_PIN_MESSAGE_PREFIX.length).trim());
  const previousPin = input.previous?.workflowVersionId ?? null;
  if (!previousPin || input.previous?.workflowId !== input.version.workflowId) return false;
  const from = input.pinNumbers.get(previousPin);
  return Number.isFinite(target) && from !== undefined && from < target;
}

function samePin(left: PinnedRow | undefined, right: PinnedRow): boolean {
  return (
    left !== undefined &&
    (left.workflowVersionId ?? null) !== null &&
    left.workflowId === right.workflowId &&
    (left.workflowVersionId ?? null) === (right.workflowVersionId ?? null)
  );
}
