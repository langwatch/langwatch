/**
 * Stops and resumes projects' workflow runners (ADR-209): a stop reserves concurrency 0, a resume
 * clears only that 0, so a reservation set on purpose survives. Every function a project may run
 * on is covered; one it lacks is skipped, and no fleet answers `configured: false`.
 */
import type { NlpLambdaFleet } from "../app/workflow.app.ts";
import { nlpLambdaFunctionName } from "../rules/nlp-lambda-config.rules.ts";
import type { NlpLambdaPlacementService } from "./nlp-lambda-placement.service.ts";

export class NlpRunnerConcurrencyService {
  static create({
    fleet,
    placements,
  }: {
    fleet: NlpLambdaFleet | undefined;
    placements?: NlpLambdaPlacementService | undefined;
  }): NlpRunnerConcurrencyService {
    return new NlpRunnerConcurrencyService(fleet, placements);
  }

  private constructor(
    private readonly fleet: NlpLambdaFleet | undefined,
    private readonly placements: NlpLambdaPlacementService | undefined,
  ) {}

  private functionNames(projectId: string): string[] {
    return this.placements?.candidateNames({ projectId }) ?? [nlpLambdaFunctionName({ projectId })];
  }

  /** The projects with a function not reserved at 0. */
  async running({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<{ projectIds: string[]; configured: boolean }> {
    const fleet = this.fleet;
    if (!fleet) return { projectIds: [], configured: false };

    const running: string[] = [];
    for (const projectId of projectIds) {
      for (const functionName of this.functionNames(projectId)) {
        const current = await fleet.getReservedConcurrency({ functionName });
        if (current.kind === "absent" || (current.kind === "reserved" && current.reserved === 0)) {
          continue;
        }
        running.push(projectId);
        break;
      }
    }
    return { projectIds: running, configured: true };
  }

  /** Answers how many functions this call stopped; one already at 0 is not counted. */
  async stop({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<{ stopped: number; configured: boolean }> {
    const fleet = this.fleet;
    if (!fleet) return { stopped: 0, configured: false };

    let stopped = 0;
    for (const projectId of projectIds) {
      for (const functionName of this.functionNames(projectId)) {
        const current = await fleet.getReservedConcurrency({ functionName });
        if (current.kind === "absent" || (current.kind === "reserved" && current.reserved === 0)) {
          continue;
        }
        if (await fleet.setReservedConcurrency({ functionName, reserved: 0 })) stopped += 1;
      }
    }
    return { stopped, configured: true };
  }

  /** Answers how many functions this call cleared from 0. */
  async resume({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<{ resumed: number; configured: boolean }> {
    const fleet = this.fleet;
    if (!fleet) return { resumed: 0, configured: false };

    let resumed = 0;
    for (const projectId of projectIds) {
      for (const functionName of this.functionNames(projectId)) {
        const current = await fleet.getReservedConcurrency({ functionName });
        if (current.kind !== "reserved" || current.reserved !== 0) continue;
        if (await fleet.clearReservedConcurrency({ functionName })) resumed += 1;
      }
    }
    return { resumed, configured: true };
  }
}
