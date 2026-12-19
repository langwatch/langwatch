import { createLogger } from "@langwatch/observability";
import { Task } from "@langwatch/task";

const logger = createLogger("langwatch:tasks:lwql-key-map-conflict-clear");

const USAGE = "lwql-key-map-conflict-clear <organizationId> [organizationId...]";

/**
 * Clears the key-map conflict marker of each named organisation, once the foreign row is gone
 * from its server. While the row remains, the next push marks the organisation again (ADR-200).
 * @see specs/lwql/isolation.feature
 */
export class LwqlKeyMapConflictClearTask extends Task {
  readonly name = "lwql-key-map-conflict-clear";
  readonly description =
    "Clears an organisation's LangWatchQL key map conflict marker after its foreign row is deleted.";

  private constructor(
    private readonly conflicts: {
      clearLwqlKeyMapConflict(input: { organizationId: string }): Promise<void>;
    },
  ) {
    super();
  }

  static create({
    conflicts,
  }: {
    conflicts: { clearLwqlKeyMapConflict(input: { organizationId: string }): Promise<void> };
  }): LwqlKeyMapConflictClearTask {
    return new LwqlKeyMapConflictClearTask(conflicts);
  }

  async run({ args }: { args: readonly string[]; signal: AbortSignal }): Promise<void> {
    if (args.length === 0 || args.some((arg) => arg.trim() === "")) {
      throw new Error(`Usage: ${USAGE}`);
    }
    for (const organizationId of args) {
      await this.conflicts.clearLwqlKeyMapConflict({ organizationId });
      logger.info({ organizationId }, "cleared the LangWatchQL key map conflict marker");
    }
  }
}
