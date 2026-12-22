/** The commit message this release writes when a person pins a workflow version (ADR-269). */
const PIN_MESSAGE_PREFIX = "Stays on workflow version ";

/**
 * The message #10755 wrote for both "Pin version N" and "Use version N". Its history cannot tell
 * them apart (its step filled empty pins at any time), so both count as chosen (ADR-269).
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
  /** Whether the row holds a pin nobody chose: the latest version wrote it, for someone. */
  automaticRow: boolean;
};

/**
 * Walks the versions oldest first. A pin is chosen when a version wrote it from the editor (see
 * `choosesPin`), and stays chosen while later versions keep the same workflow and pin. A row pin
 * no version records (written outside the evaluator's writes) proves nothing, so it is kept.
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
    else if (choosesPin(version)) chosen = true;
    else if (!samePin(previous, version)) chosen = false;
    if (version.workflowVersionId && !chosen) automaticVersionIds.push(version.id);
    previous = version;
  }
  const automaticRow =
    previous !== undefined &&
    automaticVersionIds.includes(previous.id) &&
    samePin(previous, input.row);
  return { automaticVersionIds, automaticRow };
}

/** A version written from the editor, with either release's message. */
function choosesPin(version: PinnedVersion): boolean {
  const message = version.commitMessage ?? "";
  return message.startsWith(PIN_MESSAGE_PREFIX) || message.startsWith(OLD_PIN_MESSAGE_PREFIX);
}

function samePin(left: PinnedRow | undefined, right: PinnedRow): boolean {
  return (
    left !== undefined &&
    (left.workflowVersionId ?? null) !== null &&
    left.workflowId === right.workflowId &&
    (left.workflowVersionId ?? null) === (right.workflowVersionId ?? null)
  );
}
