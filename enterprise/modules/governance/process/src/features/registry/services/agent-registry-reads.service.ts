// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  AGENT_REGISTRY_ARD_ENTRY_LIMIT,
  type AgentRegistryEntry,
  type AgentRegistryEvent,
  type AgentRegistryEventPage,
  type AgentRegistryPage,
  type AgentRegistryPosture,
  type AgentRegistryStatus,
  type ArdManifest,
  type ArdSearchRequest,
  type ArdSearchResponse,
  type GovernanceReader,
  GovernanceValidationError,
} from "@langwatch/enterprise-governance-contract";
import { Temporal, type Instant } from "@langwatch/time";
import { z } from "zod";

import type {
  AgentRegistryRepository,
  RegistryEntryPosition,
} from "../../../repositories/agent-registry.repository.ts";
import type { GovernancePersonalProjectsService } from "../../../services/governance-personal-projects.service.ts";
import { ardManifestOf, ardPublisherOf, ardSearch } from "../rules/registry-ard.rules.ts";
import { withoutAgentDetails, withoutClosedDetails } from "../rules/registry-privacy.rules.ts";
import { registryTimestamp } from "../rules/registry-reconcile.rules.ts";

const entryCursorSchema = z.object({ u: z.iso.datetime({ offset: true }), i: z.string().min(1) });

function encodeCursor(position: RegistryEntryPosition): string {
  return Buffer.from(JSON.stringify({ u: position.updatedAt, i: position.id })).toString(
    "base64url",
  );
}

function decodeCursor(cursor: string): RegistryEntryPosition {
  try {
    const parsed = entryCursorSchema.parse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
    return { updatedAt: parsed.u, id: parsed.i };
  } catch {
    throw new GovernanceValidationError("The cursor is not one this listing returned.", {
      formErrors: ["cursor is invalid"],
    });
  }
}

type AgentRegistryReadsDependencies = {
  registry: AgentRegistryRepository;
  personalProjects: Pick<GovernancePersonalProjectsService, "findClosedTo" | "recordLooks">;
  publicBaseUrl: string;
  now: () => Instant;
};

/** Every answer is for one reader: agents of personal projects closed to them carry no details. */
type ReadBy = { organizationId: string; reader: GovernanceReader };

/**
 * The registry as readers see it: paged entries, versions, the change feed, the ARD manifest and
 * search. Spec: enterprise/modules/governance/specs/agent-registry.feature
 */
export class AgentRegistryReadsService {
  private constructor(private readonly deps: AgentRegistryReadsDependencies) {}

  static create(deps: AgentRegistryReadsDependencies): AgentRegistryReadsService {
    return new AgentRegistryReadsService(deps);
  }

  async listEntries({
    organizationId,
    reader,
    limit,
    cursor,
    updatedSince,
    status,
    posture,
  }: ReadBy & {
    limit: number;
    cursor?: string;
    updatedSince?: string;
    status?: AgentRegistryStatus;
    posture?: AgentRegistryPosture;
  }): Promise<AgentRegistryPage> {
    const { entries, hasMore, last } = await this.deps.registry.listEntries({
      organizationId,
      limit,
      ...(cursor ? { after: decodeCursor(cursor) } : {}),
      ...(updatedSince ? { updatedSince: Temporal.Instant.from(updatedSince) } : {}),
      ...(status ? { status } : {}),
      ...(posture ? { posture } : {}),
    });
    return {
      data: await this.entriesFor({ organizationId, reader, entries }),
      next_cursor: hasMore && last ? encodeCursor(last) : null,
    };
  }

  async getEntry({
    organizationId,
    reader,
    id,
  }: ReadBy & { id: string }): Promise<AgentRegistryEntry> {
    const entry = await this.deps.registry.getEntry({ organizationId, id });
    const [shown = entry] = await this.entriesFor({ organizationId, reader, entries: [entry] });
    return shown;
  }

  async listVersions({
    organizationId,
    reader,
    id,
    cursor,
    limit,
  }: ReadBy & {
    id: string;
    cursor?: string;
    limit: number;
  }): Promise<AgentRegistryEventPage> {
    await this.deps.registry.getEntry({ organizationId, id });
    const { events, next } = await this.deps.registry.listEventsOfEntry({
      organizationId,
      entryId: id,
      ...(cursor ? { after: BigInt(cursor) } : {}),
      limit,
    });
    return {
      data: await this.eventsFor({ organizationId, reader, events }),
      next_cursor: next === null ? null : next.toString(),
    };
  }

  async listEvents({
    organizationId,
    reader,
    cursor,
    limit,
  }: ReadBy & {
    cursor?: string;
    limit: number;
  }): Promise<AgentRegistryEventPage> {
    const { events, next } = await this.deps.registry.listEventsAfter({
      organizationId,
      ...(cursor ? { after: BigInt(cursor) } : {}),
      limit,
    });
    return {
      data: await this.eventsFor({ organizationId, reader, events }),
      next_cursor: next === null ? null : next.toString(),
    };
  }

  async ardManifest({ organizationId, reader }: ReadBy): Promise<ArdManifest> {
    const entries = await this.deps.registry.findEntries({
      organizationId,
      status: "active",
      limit: AGENT_REGISTRY_ARD_ENTRY_LIMIT,
    });
    const updatedAt =
      entries
        .map((entry) => entry.updated_at)
        .toSorted()
        .at(-1) ?? registryTimestamp(this.deps.now());
    return ardManifestOf({
      entries: await this.entriesFor({ organizationId, reader, entries }),
      publisher: ardPublisherOf(this.deps.publicBaseUrl),
      organizationId,
      updatedAt,
    });
  }

  /** Searches what the reader is shown, so a hidden detail matches nothing. */
  async ardSearch({
    organizationId,
    reader,
    request,
  }: ReadBy & {
    request: ArdSearchRequest;
  }): Promise<ArdSearchResponse> {
    return ardSearch({
      manifest: await this.ardManifest({ organizationId, reader }),
      request,
      source: `${this.deps.publicBaseUrl.replace(/\/+$/, "")}/api/governance/registry/ard.json`,
    });
  }

  private async entriesFor({
    entries,
    ...by
  }: ReadBy & { entries: AgentRegistryEntry[] }): Promise<AgentRegistryEntry[]> {
    const closed = await this.findClosedAndRecordLooks({ ...by, agents: entries });
    if (closed.size === 0) return entries;
    return entries.map((entry) =>
      entry.project_id !== null && closed.has(entry.project_id)
        ? withoutAgentDetails(entry)
        : entry,
    );
  }

  private async eventsFor({
    events,
    ...by
  }: ReadBy & { events: AgentRegistryEvent[] }): Promise<AgentRegistryEvent[]> {
    const agents = events.map(({ agent }) => agent);
    const closed = await this.findClosedAndRecordLooks({ ...by, agents });
    return withoutClosedDetails({ events, closed });
  }

  /** The projects whose agents stay without details; the rest are shown, so a look is recorded. */
  private async findClosedAndRecordLooks({
    agents,
    ...by
  }: ReadBy & { agents: readonly AgentRegistryEntry[] }): Promise<ReadonlySet<string>> {
    const { personalProjects } = this.deps;
    const projectIds = agents.flatMap(({ project_id }) => (project_id === null ? [] : project_id));
    const closed = await personalProjects.findClosedTo({ ...by, projectIds });
    await personalProjects.recordLooks({
      ...by,
      projectIds: projectIds.filter((id) => !closed.has(id)),
      permission: "project:view",
    });
    return closed;
  }
}
