import { generate } from "@langwatch/ksuid";
import { nowInstant, type Instant } from "@langwatch/time";

import {
  ValueAlertIncidentRepository,
  type ValueAlertIncident,
  type ValueAlertResolution,
} from "../value-alert-incident.repository.ts";
import type { MemoryAutomationStore } from "./memory.automation.store.ts";

export class MemoryValueAlertIncidentRepository extends ValueAlertIncidentRepository {
  private constructor(private readonly memory: MemoryAutomationStore) {
    super();
  }

  static create(memory: MemoryAutomationStore): MemoryValueAlertIncidentRepository {
    return new MemoryValueAlertIncidentRepository(memory);
  }

  findProjectsWithValueAlerts(): Promise<string[]> {
    const projects = new Set<string>();
    for (const trigger of this.memory.triggers.values()) {
      const isValue = trigger.query != null && trigger.matchPlan?.shape === "value";
      if (isValue && trigger.active && !trigger.deleted) projects.add(trigger.projectId);
    }
    return Promise.resolve([...projects]);
  }

  findOpen(input: { projectId: string; triggerId: string }): Promise<ValueAlertIncident[]> {
    return Promise.resolve(
      this.ofTrigger(input)
        .filter((row) => row.resolvedAt === null)
        .map((row) => ({ id: row.id, groupKey: row.groupKey })),
    );
  }

  findResolvedSince(input: {
    projectId: string;
    triggerId: string;
    since: Instant;
  }): Promise<ValueAlertResolution[]> {
    return Promise.resolve(
      this.ofTrigger(input).flatMap((row) =>
        row.resolvedAt !== null && row.resolvedAt.epochMilliseconds >= input.since.epochMilliseconds
          ? [{ groupKey: row.groupKey, resolvedAt: row.resolvedAt }]
          : [],
      ),
    );
  }

  findLastResolvedId(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
  }): Promise<string | null> {
    const last = this.ofTrigger(input)
      .filter((row) => row.groupKey === input.groupKey && row.resolvedAt !== null)
      .toSorted(
        (a, b) => (b.resolvedAt?.epochMilliseconds ?? 0) - (a.resolvedAt?.epochMilliseconds ?? 0),
      )[0];
    return Promise.resolve(last?.id ?? null);
  }

  claimOpen(input: {
    projectId: string;
    triggerId: string;
    groupKey: string;
  }): Promise<ValueAlertIncident | "already-claimed"> {
    const open = this.ofTrigger(input).some(
      (row) => row.resolvedAt === null && row.groupKey === input.groupKey,
    );
    if (open) return Promise.resolve("already-claimed");
    const row = {
      id: generate("triggersent").toString(),
      ...input,
      createdAt: nowInstant(),
      resolvedAt: null,
    };
    this.memory.valueAlertIncidents.push(row);
    return Promise.resolve({ id: row.id, groupKey: row.groupKey });
  }

  deleteOpenClaim(input: { id: string; projectId: string }): Promise<void> {
    const index = this.memory.valueAlertIncidents.findIndex(
      (row) => row.id === input.id && row.projectId === input.projectId,
    );
    if (index >= 0) this.memory.valueAlertIncidents.splice(index, 1);
    return Promise.resolve();
  }

  markResolved(input: { id: string; projectId: string; now: Instant }): Promise<void> {
    for (const row of this.memory.valueAlertIncidents) {
      if (row.id === input.id && row.projectId === input.projectId) row.resolvedAt = input.now;
    }
    return Promise.resolve();
  }

  private ofTrigger(input: { projectId: string; triggerId: string }) {
    return this.memory.valueAlertIncidents.filter(
      (row) => row.projectId === input.projectId && row.triggerId === input.triggerId,
    );
  }
}
