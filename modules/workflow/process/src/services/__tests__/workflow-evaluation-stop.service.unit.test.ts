/**
 * The stop store is best effort: a store that never answers neither holds back a Stop nor
 * stalls the evaluation stream that polls it.
 * @see specs/nlp-go/studio-evaluation-run.feature
 */
import { parseStudioWorkflow, type StudioClientEvent } from "@langwatch/workflow-contract";
import { describe, expect, it } from "vitest";

import { WorkflowEvaluationStopRepository } from "../../repositories/workflow-evaluation-stop.repository.ts";
import { WorkflowEvaluationStopService } from "../workflow-evaluation-stop.service.ts";

/** A store whose every call stays pending, as Redis does while it is unreachable. */
class UnansweringStops extends WorkflowEvaluationStopRepository {
  requestStop(): Promise<void> {
    return new Promise<void>(() => undefined);
  }

  isStopped(): Promise<boolean> {
    return new Promise<boolean>(() => undefined);
  }
}

const workflow = parseStudioWorkflow({
  workflow_id: "wf-1",
  spec_version: "1.4",
  name: "slow rows",
  icon: "x",
  description: "x",
  version: "1.0",
  nodes: [],
  edges: [],
  state: {},
});

const service = () => WorkflowEvaluationStopService.create({ stops: new UnansweringStops() });

describe("given a stop store that never answers", () => {
  it("still lets the Stop through to the engine", async () => {
    const event: StudioClientEvent = {
      type: "stop_evaluation_execution",
      payload: { run_id: "run_1", workflow },
    };

    await expect(service().armed({ projectId: "project_1", event })).resolves.toMatchObject({
      event,
    });
  });

  it("answers the evaluation's stop check as not stopped", async () => {
    const armed = await service().armed({
      projectId: "project_1",
      event: {
        type: "execute_evaluation",
        payload: { run_id: "run_1", workflow, workflow_version_id: "v1", evaluate_on: "full" },
      },
    });

    await expect(armed.isAborted?.()).resolves.toBe(false);
  });
});
