/**
 * The memory twin of the Simulations reads once traces of a run were archived or deleted.
 * @see modules/trace/specs/trace-removal.feature
 */
import { createTenantId } from "@langwatch/eventing";
import { describe, expect, it } from "vitest";

import { simulationRunState as runState } from "../../../__tests__/support/simulation-run-state.fixture.ts";
import type { SimulationRunStateData } from "../../../eventing/simulation-run-state.projection.ts";
import { MemoryResultAtomsRepository } from "../memory.result-atoms.repository.ts";
import { MemorySimulationRunProcessingRepository } from "../memory.simulation-run-processing.repository.ts";
import { MemorySimulationRepository } from "../memory.simulation.repository.ts";

const PROJECT = "project-1";

const said = (traceId: string) => ({
  Id: `m-${traceId}`,
  Role: "user",
  Content: `said in ${traceId || "no trace"}`,
  TraceId: traceId,
  Rest: "",
});

async function given(runs: SimulationRunStateData[]) {
  const processing = MemorySimulationRunProcessingRepository.create();
  const store = processing.runStateStore();
  for (const state of runs) {
    await store.store(state, {
      tenantId: createTenantId(PROJECT),
      aggregateId: state.ScenarioRunId,
    });
  }
  const { runs: fold } = processing;
  return {
    simulations: MemorySimulationRepository.create({ runs: fold }),
    atoms: MemoryResultAtomsRepository.create({ runs: fold }),
    mark: (traceId: string, state: "archived" | "restored" | "deleted", atMs?: number) =>
      fold.recordTraceRemoval({ tenantId: PROJECT, traceId, state, atMs }),
  };
}

const readRun = (simulations: MemorySimulationRepository, scenarioRunId = "run") =>
  simulations.findScenarioRunData({ projectId: PROJECT, scenarioRunId });

describe("given a run whose traces are removed one by one", () => {
  const run = runState({
    ScenarioRunId: "run",
    TraceIds: ["first", "second"],
    Messages: [said(""), said("first"), said("second")],
    Reasoning: "quotes the first turn",
  });

  it("drops the removed turns, then the run, and brings an archived trace back", async () => {
    const { simulations, atoms, mark } = await given([run]);
    const listAtoms = () =>
      atoms.listAtoms({ filter: { projectId: PROJECT, startDate: 0, endDate: 10_000 }, limit: 10 });

    mark("first", "archived");
    const partly = await readRun(simulations);
    expect(partly?.messages.map((message) => message.content)).toEqual(["said in second"]);
    expect(partly?.results?.reasoning ?? "").toBe("");
    await expect(
      simulations.hasRemovedTrace({ projectId: PROJECT, scenarioRunId: "run" }),
    ).resolves.toBe(true);
    expect(JSON.stringify(await listAtoms())).toContain('"run"');

    mark("second", "archived");
    await expect(readRun(simulations)).resolves.toBeNull();
    expect(JSON.stringify(await listAtoms())).not.toContain('"run"');
    await expect(simulations.countUsage({ projectIds: [PROJECT] })).resolves.toBe(1);

    mark("first", "restored");
    mark("second", "restored");
    const restored = await readRun(simulations);
    expect(restored?.messages).toHaveLength(3);
    expect(restored?.results?.reasoning).toBe("quotes the first turn");
  });

  it("keeps a deleted trace removed whatever comes later", async () => {
    const { simulations, mark } = await given([
      runState({ ScenarioRunId: "run", TraceIds: ["first"] }),
    ]);

    mark("first", "deleted");
    mark("first", "restored");

    await expect(readRun(simulations)).resolves.toBeNull();
  });

  it("moves the freshness probe, so an open page reads again", async () => {
    const { simulations, mark } = await given([run]);

    mark("first", "archived", 9_000);

    await expect(simulations.findLastUpdatedAt({ projectId: PROJECT, startDate: 0 })).resolves.toBe(
      9_000,
    );
  });
});

describe("given a run that names no trace", () => {
  it("stays as it is", async () => {
    const { simulations, mark } = await given([
      runState({ ScenarioRunId: "run", Messages: [said("")] }),
    ]);

    mark("elsewhere", "archived");

    const shown = await readRun(simulations);
    expect(shown?.messages).toHaveLength(1);
    expect(shown?.results?.reasoning).toBe("all criteria met");
  });
});
