import type { AgentApi } from "@langwatch/agent-contract";
import { createLogger } from "@langwatch/observability";
import type { SuiteTarget } from "@langwatch/suite-contract";

import { agentDeclaresTeardown } from "../rules/suite-run-teardown.rules.ts";

const logger = createLogger("langwatch:suite-run:teardown");

/** Which of a batch's targets declare a teardown hook, by reference id. */
export type SuiteRunTeardownResolver = (params: {
  projectId: string;
  targets: readonly SuiteTarget[];
}) => Promise<ReadonlySet<string>>;

/**
 * Reads, when a suite run capping its runs in flight is planned, which targets tear their test data
 * down after a run, so the run holds its slot until then. An agent that cannot be read counts as
 * declaring none.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
export class SuiteRunTeardownService {
  static create(agents: Pick<AgentApi, "getById">): SuiteRunTeardownService {
    return new SuiteRunTeardownService(agents);
  }

  private constructor(private readonly agents: Pick<AgentApi, "getById">) {}

  readonly resolve: SuiteRunTeardownResolver = async ({ projectId, targets }) => {
    const ids = [
      ...new Set(
        targets
          .filter((target) => target.type === "connected" || target.type === "connector")
          .map((target) => target.referenceId),
      ),
    ];
    const read = await Promise.allSettled(ids.map((id) => this.agents.getById({ id, projectId })));
    const declared = new Set<string>();
    ids.forEach((id, index) => {
      const outcome = read[index];
      if (outcome?.status === "fulfilled") {
        if (agentDeclaresTeardown(outcome.value)) declared.add(id);
        return;
      }
      logger.warn(
        { projectId, agentId: id, error: outcome?.reason },
        "Could not read whether a target declares a teardown; its runs will not wait for one",
      );
    });
    return declared;
  };
}
