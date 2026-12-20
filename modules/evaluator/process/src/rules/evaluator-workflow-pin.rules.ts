/**
 * The commit message of the evaluator version a person's pin writes. Releases since #10755 write
 * it, so it is how a pin someone chose is told from one written for them (ADR-267).
 */
const PIN_MESSAGE_PREFIX = "Runs workflow version ";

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
 * Walks the versions oldest first. A pin is chosen when a version wrote it with the pin message,
 * and stays chosen while later versions keep the same workflow and pin; any other pin was not.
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
    else if (version.commitMessage?.startsWith(PIN_MESSAGE_PREFIX)) chosen = true;
    else if (!samePin(previous, version)) chosen = false;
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

function samePin(left: PinnedRow | undefined, right: PinnedRow): boolean {
  return (
    left !== undefined &&
    (left.workflowVersionId ?? null) !== null &&
    left.workflowId === right.workflowId &&
    (left.workflowVersionId ?? null) === (right.workflowVersionId ?? null)
  );
}
