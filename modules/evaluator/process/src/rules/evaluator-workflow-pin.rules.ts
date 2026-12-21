/** The commit message this release writes when a person pins a workflow version (ADR-269). */
const PIN_MESSAGE_PREFIX = "Stays on workflow version ";

/**
 * The message #10755 wrote for both "Pin version N" and "Use version N". Only the first is a
 * choice to pin; "Use version N" moved a pin and kept it chosen or automatic (ADR-269).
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

/**
 * Walks the versions oldest first. A pin is chosen when a version wrote it as a choice (see
 * `choosesPin`), and stays chosen while later versions keep the same workflow and pin, or move
 * it within that workflow with #10755's "Use version N".
 */
export function workflowPinChoicesOf(input: {
  row: PinnedRow;
  versions: readonly PinnedVersion[];
}): WorkflowPinChoices {
  const ordered = input.versions.toSorted((left, right) => left.version - right.version);
  const automaticVersionIds: string[] = [];
  let chosen = false;
  let previous: PinnedVersion | undefined;
  for (const version of ordered) {
    if (!version.workflowVersionId) chosen = false;
    else if (choosesPin({ version, previous })) chosen = true;
    else if (!samePin(previous, version) && !movesPinWithOldMessage({ version, previous }))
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
 * A pin message, or #10755's one where its predecessor held no pin or the same one: "Use version
 * N" always moved the pin, so the same pin means #10755's step filled the predecessor afterwards.
 */
function choosesPin(input: {
  version: PinnedVersion;
  previous: PinnedVersion | undefined;
}): boolean {
  const message = input.version.commitMessage ?? "";
  if (message.startsWith(PIN_MESSAGE_PREFIX)) return true;
  return (
    message.startsWith(OLD_PIN_MESSAGE_PREFIX) &&
    input.previous !== undefined &&
    ((input.previous.workflowVersionId ?? null) === null || samePin(input.previous, input.version))
  );
}

/** #10755's "Use version N": moves a pin within its workflow, keeping whether it was chosen. */
function movesPinWithOldMessage(input: {
  version: PinnedVersion;
  previous: PinnedVersion | undefined;
}): boolean {
  return (
    (input.version.commitMessage ?? "").startsWith(OLD_PIN_MESSAGE_PREFIX) &&
    input.previous !== undefined &&
    (input.previous.workflowVersionId ?? null) !== null &&
    input.previous.workflowId === input.version.workflowId
  );
}

function samePin(left: PinnedRow | undefined, right: PinnedRow): boolean {
  return (
    left !== undefined &&
    (left.workflowVersionId ?? null) !== null &&
    left.workflowId === right.workflowId &&
    (left.workflowVersionId ?? null) === (right.workflowVersionId ?? null)
  );
}
