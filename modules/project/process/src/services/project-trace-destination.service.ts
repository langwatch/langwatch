import {
  traceDestinationInputSchema,
  traceDestinationProjectIdSchema,
  traceDestinationProjectIdsSchema,
  type TraceDestinationDecision,
  type TraceDestinationInput,
  type TraceDestinationProject,
} from "@langwatch/project-contract";

import type { ProjectRepository } from "../repositories/project.repository.ts";

/** Which live project a trace lands in: the one named, the only one in scope, or governance. */
export class ProjectTraceDestinationService {
  private constructor(private readonly repository: ProjectRepository) {}

  static create({ repository }: { repository: ProjectRepository }): ProjectTraceDestinationService {
    return new ProjectTraceDestinationService(repository);
  }

  async resolveTraceDestination(input: TraceDestinationInput): Promise<TraceDestinationDecision> {
    const parsed = traceDestinationInputSchema.parse(input);
    if (parsed.traceProjectId) {
      const project = await this.repository.findLiveTraceDestination({
        organizationId: parsed.organizationId,
        projectId: parsed.traceProjectId,
      });
      return project ? { outcome: "resolved", project } : { outcome: "unknown" };
    }

    if (parsed.projectScopeIds.length === 1) {
      const project = await this.repository.findLiveTraceDestination({
        organizationId: parsed.organizationId,
        projectId: parsed.projectScopeIds[0]!,
      });
      if (project) {
        return { outcome: "resolved", project };
      }
    }

    const governance = await this.repository.findOldestGovernanceTraceDestination(
      parsed.organizationId,
    );
    if (!governance) {
      return { outcome: "no_destination" };
    }

    const alternatives = await this.repository.countLiveNonGovernanceProjects(
      parsed.organizationId,
    );
    return alternatives > 0
      ? { outcome: "ambiguous", projectScopeCount: parsed.projectScopeIds.length }
      : { outcome: "resolved", project: governance };
  }

  findTraceDestination(projectId: string): Promise<TraceDestinationProject | null> {
    return this.repository.findTraceDestination(traceDestinationProjectIdSchema.parse(projectId));
  }

  listTraceDestinations(projectIds: string[]): Promise<TraceDestinationProject[]> {
    const parsed = traceDestinationProjectIdsSchema.parse(projectIds);

    return this.repository.findTraceDestinations([...new Set(parsed)]);
  }
}
