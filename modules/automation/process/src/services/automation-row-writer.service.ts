/** Writes the drawer's row: an update, a create, or the re-use of a soft-deleted graph alert. */
import {
  DEFAULT_TRACE_DEBOUNCE_MS,
  type AutomationApiUpsertInput,
  type AutomationAuthor,
  type Trigger,
} from "@langwatch/automation-contract";
import { generate as ksuid } from "@langwatch/ksuid";
import { nowInstant, toDate } from "@langwatch/time";

import {
  resolveCadenceForCreate,
  resolveCadenceForUpdate,
} from "../rules/automation-authoring.rules.ts";
import { TRIGGER_KSUID_RESOURCE, type AutomationRowDraft } from "../rules/automation-row.rules.ts";
import type { AutomationService } from "./automation.service.ts";

export class AutomationRowWriterService {
  static create(collaborators: {
    automation: Pick<AutomationService, "update" | "create" | "findByCustomGraphId">;
  }): AutomationRowWriterService {
    return new AutomationRowWriterService(collaborators);
  }

  private constructor(
    private readonly collaborators: Readonly<{
      automation: Pick<AutomationService, "update" | "create" | "findByCustomGraphId">;
    }>,
  ) {}

  /** The create, the update, and the one re-use a soft-deleted graph alert needs. */
  async write(args: {
    input: AutomationApiUpsertInput;
    author: AutomationAuthor;
    data: AutomationRowDraft;
    isGraphAlert: boolean;
    /** A value alert sends at once, as a graph alert does. */
    pinsImmediate?: boolean;
  }): Promise<Trigger> {
    const { input, author, data, isGraphAlert } = args;
    const pinned = isGraphAlert || args.pinsImmediate === true;

    if (input.triggerId) {
      const cadence = resolveCadenceForUpdate(input.action, input.notificationCadence, pinned);

      return this.collaborators.automation.update({
        id: input.triggerId,
        projectId: input.projectId,
        ...data,
        savedById: author.id,
        ...(cadence !== "unchanged" ? { notificationCadence: cadence.cadence } : {}),
        ...(input.traceDebounceMs !== undefined ? { traceDebounceMs: input.traceDebounceMs } : {}),
      });
    }

    // A graph alert owns its custom graph's unique `customGraphId` slot, and a
    // delete is a soft delete that keeps the row and the slot. A fresh create
    // for a graph that ever had an alert would violate the unique index, with
    // no path to recover since the soft-deleted row is hidden.
    const existingForGraph =
      isGraphAlert && input.customGraphId
        ? await this.collaborators.automation.findByCustomGraphId({
            projectId: input.projectId,
            customGraphId: input.customGraphId,
          })
        : null;

    if (existingForGraph) {
      return this.collaborators.automation.update({
        id: existingForGraph.id,
        projectId: input.projectId,
        ...data,
        savedById: author.id,
        deleted: false,
        active: true,
        lastRunAt: toDate(nowInstant()),
        notificationCadence: resolveCadenceForCreate(
          input.action,
          input.notificationCadence,
          isGraphAlert,
        ),
        traceDebounceMs: input.traceDebounceMs ?? DEFAULT_TRACE_DEBOUNCE_MS,
      });
    }

    return this.collaborators.automation.create({
      id: ksuid(TRIGGER_KSUID_RESOURCE).toString(),
      projectId: input.projectId,
      lastRunAt: toDate(nowInstant()),
      notificationCadence: resolveCadenceForCreate(input.action, input.notificationCadence, pinned),
      traceDebounceMs: input.traceDebounceMs ?? DEFAULT_TRACE_DEBOUNCE_MS,
      ...data,
      actorId: author.id,
    });
  }
}
