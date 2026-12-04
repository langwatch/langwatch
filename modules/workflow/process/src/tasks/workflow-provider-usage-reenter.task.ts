import { ValidationError } from "@langwatch/handled-error";
import { Task } from "@langwatch/task";

import { workflowProviderUsageEntrySchema } from "../eventing/workflow-provider-spend.events.ts";
import type { WorkflowProviderUsageHandOff } from "../services/workflow-provider-spend.service.ts";

const USAGE = "workflow-provider-usage-reenter '<log line JSON>' ['<log line JSON>' ...]";

/**
 * Re-enters usage logged as not written to the ledger, one log line per argument, under the
 * request id it names; the ledger keys the row by it, so a usage that landed is not counted twice.
 * Runbook: dev/docs/runbooks/workflow-provider-spend-reentry.md
 */
export class WorkflowProviderUsageReenterTask extends Task {
  readonly name = "workflow-provider-usage-reenter";
  readonly description =
    "Re-enters workflow provider usage logged as not written to the spend ledger.";

  private constructor(private readonly handOff: WorkflowProviderUsageHandOff) {
    super();
  }

  static create({
    handOff,
  }: {
    handOff: WorkflowProviderUsageHandOff;
  }): WorkflowProviderUsageReenterTask {
    return new WorkflowProviderUsageReenterTask(handOff);
  }

  async run({ args }: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    if (args.length === 0) throw new ValidationError(`Usage: ${USAGE}`);
    const entries = args.map((line, position) => entryOfLogLine({ line, position }));
    for (const entry of entries) await this.handOff.requestWrite({ entry });
  }
}

/** Every line is checked before any is handed over, so a typo re-enters nothing. */
function entryOfLogLine({ line, position }: { line: string; position: number }) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    throw new ValidationError(`Argument ${position + 1} is not JSON. Usage: ${USAGE}`);
  }
  const entry = workflowProviderUsageEntrySchema.safeParse(parsed);
  if (!entry.success) {
    throw new ValidationError(
      `Argument ${position + 1} is not a workflow provider usage entry. Usage: ${USAGE}`,
      { meta: { issues: entry.error.issues.map((issue) => issue.path.join(".")) } },
    );
  }
  return entry.data;
}
