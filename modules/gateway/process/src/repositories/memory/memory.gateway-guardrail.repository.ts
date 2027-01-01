import {
  type ArchiveGatewayGuardrailInput,
  type GatewayAttachedGuardrail,
  type GatewayGuardrailBundleEntry,
  GatewayGuardrailChangedError,
  type GatewayGuardrailDirection,
  type GatewayGuardrailDirectionCount,
  type GatewayGuardrailResource,
  type GatewayVirtualKeyRecord,
  parseVirtualKeyConfig,
} from "@langwatch/gateway-contract";
import { fromDate, type Instant, nowInstant, toDate } from "@langwatch/time";

import { guardrailReadsRequest } from "../../rules/gateway-guardrail-variables.rules.ts";
import { editedAt } from "../../rules/gateway-guardrails-version.rules.ts";
import {
  GatewayGuardrailRepository,
  type GatewayGuardrailCheckRow,
  type GatewayGuardrailCreateRow,
  type GatewayGuardrailUpdateRow,
} from "../gateway-guardrail.repository.ts";
import { MemoryGatewayRowNotFoundError, type MemoryGatewayStore } from "./memory.gateway.store.ts";

/** A project's guardrail catalogue over the shared rows, with evaluator slugs from the seed. */
export class MemoryGatewayGuardrailRepository extends GatewayGuardrailRepository {
  static create(store: MemoryGatewayStore): MemoryGatewayGuardrailRepository {
    return new MemoryGatewayGuardrailRepository(store);
  }

  private constructor(private readonly store: MemoryGatewayStore) {
    super();
  }

  async findAll(projectId: string): Promise<GatewayGuardrailResource[]> {
    return this.#live(projectId);
  }

  async findBundleEntries(projectId: string): Promise<GatewayGuardrailBundleEntry[]> {
    return this.#live(projectId).map((row) => ({
      id: row.id,
      name: row.name,
      evaluatorId: row.evaluatorId,
      evaluatorSlug:
        this.store.evaluators.find((entry) => entry.id === row.evaluatorId)?.slug ?? null,
      direction: wireDirectionOf(row.direction),
      failureMode: row.failureMode === "FAIL_OPEN" ? "fail_open" : "fail_closed",
      readsRequest: guardrailReadsRequest(row),
    }));
  }

  async findAttached(input: {
    evaluatorIds: readonly string[];
    now: Instant;
  }): Promise<GatewayAttachedGuardrail[]> {
    const attached = new Set(
      [...this.store.virtualKeys.values()]
        .filter((key) => servesAt({ key, now: input.now }))
        .flatMap(({ config, traceProjectId }) =>
          parseVirtualKeyConfig(config).guardrailAttachments.flatMap(({ guardrailIds }) =>
            guardrailIds.map((id) => `${traceProjectId} ${id}`),
          ),
        ),
    );
    return [...this.store.guardrails.values()]
      .filter(
        (row) =>
          attached.has(`${row.projectId} ${row.id}`) &&
          row.archivedAt === null &&
          input.evaluatorIds.includes(row.evaluatorId),
      )
      .map(({ projectId, evaluatorId, evaluatorLabel, usesMonitor }) => ({
        projectId,
        evaluatorId,
        evaluatorLabel,
        usesMonitor,
      }));
  }

  async findDirectionCounts({ now }: { now: Instant }): Promise<GatewayGuardrailDirectionCount[]> {
    const counts = new Map<string, GatewayGuardrailDirectionCount>();
    for (const key of this.store.virtualKeys.values()) {
      if (key.status === "REVOKED") continue;
      const { config, organizationId, traceProjectId } = key;
      const attachments = parseVirtualKeyConfig(config).guardrailAttachments;
      const attached = [...this.store.guardrails.values()].filter(
        ({ id, projectId, archivedAt }) =>
          projectId === traceProjectId &&
          archivedAt === null &&
          attachments.some(({ guardrailIds }) => guardrailIds.includes(id)),
      );
      if (attached.length === 0) continue;
      const differs = attached.some(
        ({ id, direction }) =>
          !attachments.some(
            (stored) =>
              stored.direction === wireDirectionOf(direction) && stored.guardrailIds.includes(id),
          ),
      );
      const active = servesAt({ key, now });
      const count = counts.get(organizationId);
      counts.set(organizationId, {
        organizationId,
        keysWithGuardrail: (count?.keysWithGuardrail ?? 0) + (active ? 1 : 0),
        keysThatDiffer: (count?.keysThatDiffer ?? 0) + (active && differs ? 1 : 0),
        inactiveKeysThatDiffer: (count?.inactiveKeysThatDiffer ?? 0) + (!active && differs ? 1 : 0),
      });
    }
    return [...counts.values()].toSorted((left, right) =>
      byCodePoint(left.organizationId, right.organizationId),
    );
  }

  async findById(input: {
    id: string;
    projectId: string;
  }): Promise<GatewayGuardrailResource | null> {
    const row = this.store.guardrails.get(input.id);
    return row?.projectId === input.projectId && row.archivedAt === null ? { ...row } : null;
  }

  async create(input: GatewayGuardrailCreateRow): Promise<GatewayGuardrailResource> {
    const now = toDate(nowInstant());
    const row: GatewayGuardrailResource = {
      id: this.store.newId("gatewayguardrail"),
      projectId: input.projectId,
      name: input.name,
      description: input.description ?? null,
      evaluatorId: input.evaluatorId,
      evaluatorLabel: input.evaluatorLabel,
      variables: input.variables,
      usesMonitor: input.usesMonitor,
      direction: input.direction,
      failureMode: input.failureMode ?? "FAIL_CLOSED",
      createdById: input.actorUserId,
      updatedById: input.actorUserId,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.store.guardrails.set(row.id, row);

    return { ...row };
  }

  async update(input: GatewayGuardrailUpdateRow): Promise<GatewayGuardrailResource> {
    const live = this.#live(input.projectId).find(({ id }) => id === input.id);
    if (live?.updatedAt.getTime() !== input.readAt.epochMilliseconds) {
      throw new GatewayGuardrailChangedError();
    }
    return this.#replace(input, {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.evaluatorId === undefined ? {} : { evaluatorId: input.evaluatorId }),
      ...(input.evaluatorLabel === undefined ? {} : { evaluatorLabel: input.evaluatorLabel }),
      ...(input.variables === undefined ? {} : { variables: input.variables }),
      ...(input.direction === undefined ? {} : { direction: input.direction }),
      ...(input.failureMode === undefined ? {} : { failureMode: input.failureMode }),
      updatedById: input.actorUserId,
    });
  }

  async archive(input: ArchiveGatewayGuardrailInput): Promise<void> {
    this.#replace(input, { archivedAt: toDate(nowInstant()), updatedById: input.actorUserId });
  }

  async findRunnableForCheck(input: {
    projectId: string;
    ids: string[];
    direction: GatewayGuardrailDirection;
  }): Promise<GatewayGuardrailCheckRow[]> {
    const ids = new Set(input.ids);
    return [...this.store.guardrails.values()]
      .filter(
        (row) =>
          ids.has(row.id) &&
          row.projectId === input.projectId &&
          row.archivedAt === null &&
          row.direction === input.direction,
      )
      .map((row) => ({
        id: row.id,
        name: row.name,
        evaluatorId: row.evaluatorId,
        evaluatorLabel: row.evaluatorLabel,
        variables: row.variables,
        usesMonitor: row.usesMonitor,
        failureMode: row.failureMode,
      }));
  }

  /** Live rows, by direction then name, as the catalogue is listed. */
  #live(projectId: string): GatewayGuardrailResource[] {
    return [...this.store.guardrails.values()]
      .filter((row) => row.projectId === projectId && row.archivedAt === null)
      .toSorted(
        (left, right) =>
          DIRECTION_ORDER.indexOf(left.direction) - DIRECTION_ORDER.indexOf(right.direction) ||
          byCodePoint(left.name, right.name),
      )
      .map((row) => ({ ...row }));
  }

  #replace(
    target: { id: string; projectId: string },
    changes: Partial<GatewayGuardrailResource>,
  ): GatewayGuardrailResource {
    const row = this.store.guardrails.get(target.id);
    if (row?.projectId !== target.projectId) {
      throw new MemoryGatewayRowNotFoundError("guardrail", target.id);
    }
    const updatedAt = toDate(editedAt({ readAt: fromDate(row.updatedAt) }));
    const next = { ...row, ...changes, updatedAt };
    this.store.guardrails.set(row.id, next);

    return { ...next };
  }
}

/** Whether a key serves calls at `now`: active and not expired. */
function servesAt({
  key: { status, expiresAt },
  now,
}: {
  key: Pick<GatewayVirtualKeyRecord, "status" | "expiresAt">;
  now: Instant;
}): boolean {
  return status === "ACTIVE" && (!expiresAt || expiresAt.epochMilliseconds > now.epochMilliseconds);
}

/** The enum's declared order, which is how Postgres sorts it. */
const DIRECTION_ORDER: readonly GatewayGuardrailDirection[] = ["PRE", "POST", "STREAM_CHUNK"];

function wireDirectionOf(direction: GatewayGuardrailDirection): "pre" | "post" | "stream_chunk" {
  if (direction === "PRE") return "pre";
  return direction === "POST" ? "post" : "stream_chunk";
}

/** Code-point order; the live read uses the column collation, which may differ off ASCII. */
function byCodePoint(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
