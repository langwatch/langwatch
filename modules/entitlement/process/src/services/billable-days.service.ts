/**
 * What the meter counted per project, kind of event and UTC day of arrival. A day is kept for 13
 * months, whatever the project's own retention, so it shows what was sent on a day since deleted.
 * Spec: modules/entitlement/specs/entitlement-meter-counts.feature
 */
import type { BillableDayCount } from "@langwatch/entitlement-contract";

import type { BillableEventsMeterRepository } from "../repositories/billable-events-meter.repository.ts";
import { categoryOfBillableEventType, NOT_BILLED } from "../rules/billable-event.rules.ts";

export class BillableDaysService {
  static create(sources: {
    meter: Pick<BillableEventsMeterRepository, "countDaysByProject">;
  }): BillableDaysService {
    return new BillableDaysService(sources.meter);
  }

  private constructor(
    private readonly meter: Pick<BillableEventsMeterRepository, "countDaysByProject">,
  ) {}

  async countDays(input: {
    organizationId: string;
    projectIds: readonly string[];
    fromDay: string;
  }): Promise<BillableDayCount[]> {
    const days = new Map<string, BillableDayCount>();
    for (const { projectId, eventType, day, count } of await this.meter.countDaysByProject(input)) {
      const category = categoryOfBillableEventType(eventType);
      if (category === NOT_BILLED) continue;
      const key = [projectId, category, day].join("/");
      const before = days.get(key)?.count ?? 0;
      days.set(key, { projectId, category, day, count: before + count });
    }
    return [...days.values()];
  }
}
