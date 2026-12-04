/**
 * Stops and resumes projects' workflow runners (ADR-209): a stop reserves concurrency 0, a resume
 * clears only that 0, so a reservation someone set on purpose survives. A project with no function
 * is skipped, and a deployment with no fleet answers `configured: false`.
 */
import type { NlpLambdaFleet } from "../app/workflow.app.ts";
import { nlpLambdaFunctionName } from "../rules/nlp-lambda-config.rules.ts";

export class NlpRunnerConcurrencyService {
  static create({ fleet }: { fleet: NlpLambdaFleet | undefined }): NlpRunnerConcurrencyService {
    return new NlpRunnerConcurrencyService(fleet);
  }

  private constructor(private readonly fleet: NlpLambdaFleet | undefined) {}

  /** The projects whose runner has a function not reserved at 0. */
  async running({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<{ projectIds: string[]; configured: boolean }> {
    const fleet = this.fleet;
    if (!fleet) return { projectIds: [], configured: false };

    const running: string[] = [];
    for (const projectId of projectIds) {
      const functionName = nlpLambdaFunctionName({ projectId });
      const current = await fleet.getReservedConcurrency({ functionName });
      if (current.kind === "absent" || (current.kind === "reserved" && current.reserved === 0)) {
        continue;
      }
      running.push(projectId);
    }
    return { projectIds: running, configured: true };
  }

  /** Answers how many runners this call stopped; one already at 0 is not counted. */
  async stop({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<{ stopped: number; configured: boolean }> {
    const fleet = this.fleet;
    if (!fleet) return { stopped: 0, configured: false };

    let stopped = 0;
    for (const projectId of projectIds) {
      const functionName = nlpLambdaFunctionName({ projectId });
      const current = await fleet.getReservedConcurrency({ functionName });
      if (current.kind === "absent" || (current.kind === "reserved" && current.reserved === 0)) {
        continue;
      }
      if (await fleet.setReservedConcurrency({ functionName, reserved: 0 })) stopped += 1;
    }
    return { stopped, configured: true };
  }

  /** Answers how many runners this call cleared from 0. */
  async resume({
    projectIds,
  }: {
    projectIds: readonly string[];
  }): Promise<{ resumed: number; configured: boolean }> {
    const fleet = this.fleet;
    if (!fleet) return { resumed: 0, configured: false };

    let resumed = 0;
    for (const projectId of projectIds) {
      const functionName = nlpLambdaFunctionName({ projectId });
      const current = await fleet.getReservedConcurrency({ functionName });
      if (current.kind !== "reserved" || current.reserved !== 0) continue;
      if (await fleet.clearReservedConcurrency({ functionName })) resumed += 1;
    }
    return { resumed, configured: true };
  }
}
