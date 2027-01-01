/**
 * The Postgres advisory lock of one evaluator's guardrails. Evaluator holds it while it asks the
 * gateway about a write and makes it, the gateway while it checks an evaluator and saves a
 * guardrail on it, so neither decides on what the other is about to change.
 */
export const evaluatorGuardrailsLockKey = ({
  projectId,
  evaluatorId,
}: {
  projectId: string;
  evaluatorId: string;
}): string => `evaluator-guardrails:${projectId}:${evaluatorId}`;

/**
 * The same for every evaluator of a project: shared by those writes, which take it before an
 * evaluator's own, and held alone by a workflow's publish, which changes each that follows it.
 */
export const projectGuardrailsLockKey = ({ projectId }: { projectId: string }): string =>
  `evaluator-guardrails:${projectId}`;
