/**
 * @vitest-environment node
 * Suspension (ADR-209) stops the per-project workflow runners of the suspended person's own
 * projects at reserved concurrency 0, and unsuspend clears only the stop it made.
 */
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type {
  NlpLambdaFleet,
  NlpLambdaFunction,
  NlpLambdaReservedConcurrency,
} from "../../app/workflow.app.ts";
import {
  organizationNameSuffix,
  readOrganizationNetworks,
} from "../../rules/nlp-lambda-placement.rules.ts";
import { NlpLambdaPlacementService } from "../nlp-lambda-placement.service.ts";
import { NlpRunnerConcurrencyService } from "../nlp-runner-concurrency.service.ts";

/** An account's functions, each with its reservation (undefined = none). */
class FakeFleet implements NlpLambdaFleet {
  readonly reserved: Map<string, number | undefined>;
  writes = 0;

  constructor(functions: Record<string, number | undefined>) {
    this.reserved = new Map(Object.entries(functions));
  }

  async getReservedConcurrency({
    functionName,
  }: {
    functionName: string;
  }): Promise<NlpLambdaReservedConcurrency> {
    if (!this.reserved.has(functionName)) return { kind: "absent" };
    const reserved = this.reserved.get(functionName);
    return reserved === undefined ? { kind: "unreserved" } : { kind: "reserved", reserved };
  }

  async setReservedConcurrency({
    functionName,
    reserved,
  }: {
    functionName: string;
    reserved: 0;
  }): Promise<boolean> {
    if (!this.reserved.has(functionName)) return false;
    this.writes += 1;
    this.reserved.set(functionName, reserved);
    return true;
  }

  async clearReservedConcurrency({ functionName }: { functionName: string }): Promise<boolean> {
    if (!this.reserved.has(functionName)) return false;
    this.writes += 1;
    this.reserved.set(functionName, undefined);
    return true;
  }

  async listFunctions(): Promise<readonly NlpLambdaFunction[]> {
    return [...this.reserved.keys()].map((name) => ({ name }));
  }
  async findLastActivityAt(): Promise<null> {
    return null;
  }
  async functionExists({ functionName }: { functionName: string }): Promise<boolean> {
    return this.reserved.has(functionName);
  }
  async deleteFunction(): Promise<void> {}
  async listLogGroups(): Promise<readonly string[]> {
    return [];
  }
  async deleteLogGroup(): Promise<void> {}
}

const fleetOf = () =>
  new FakeFleet({
    "langwatch_nlp-p1": undefined,
    "langwatch_nlp-p2": 25,
    "langwatch_nlp-other": undefined,
  });

describe("NlpRunnerConcurrencyService", () => {
  describe("given the suspended projects' runners, one without a function, and another project's", () => {
    describe("when the runners are stopped", () => {
      /** @scenario "A suspension stops each existing runner of the named projects" */
      it("sets each existing runner to 0, skips the absent one and leaves the other project", async () => {
        const fleet = fleetOf();
        const runners = NlpRunnerConcurrencyService.create({ fleet });

        const answer = await runners.stop({ projectIds: ["p1", "p2", "p-without-function"] });

        expect(answer).toEqual({ stopped: 2, configured: true });
        expect(fleet.reserved.get("langwatch_nlp-p1")).toBe(0);
        expect(fleet.reserved.get("langwatch_nlp-p2")).toBe(0);
        expect(fleet.reserved.get("langwatch_nlp-other")).toBeUndefined();
      });
    });

    describe("when they are stopped a second time", () => {
      /** @scenario "A suspension stops each existing runner of the named projects" */
      it("answers 0 and writes nothing", async () => {
        const fleet = fleetOf();
        const runners = NlpRunnerConcurrencyService.create({ fleet });
        await runners.stop({ projectIds: ["p1", "p2"] });
        const writes = fleet.writes;

        const again = await runners.stop({ projectIds: ["p1", "p2"] });

        expect(again).toEqual({ stopped: 0, configured: true });
        expect(fleet.writes).toBe(writes);
      });
    });

    describe("when stopped runners are resumed, twice", () => {
      /** @scenario "An unsuspend clears only the stops a suspension made" */
      it("clears each stop once, and the rerun answers 0", async () => {
        const fleet = fleetOf();
        const runners = NlpRunnerConcurrencyService.create({ fleet });
        await runners.stop({ projectIds: ["p1", "p2"] });

        const resumed = await runners.resume({ projectIds: ["p1", "p2", "p-without-function"] });
        const again = await runners.resume({ projectIds: ["p1", "p2"] });

        expect(resumed).toEqual({ resumed: 2, configured: true });
        expect(again).toEqual({ resumed: 0, configured: true });
        expect(fleet.reserved.get("langwatch_nlp-p1")).toBeUndefined();
        expect(fleet.reserved.get("langwatch_nlp-p2")).toBeUndefined();
      });
    });
  });

  describe("given a runner reserved at a non-zero value nobody stopped", () => {
    /** @scenario "An unsuspend clears only the stops a suspension made" */
    it("is not touched by a resume", async () => {
      const fleet = fleetOf();
      const runners = NlpRunnerConcurrencyService.create({ fleet });

      const answer = await runners.resume({ projectIds: ["p2"] });

      expect(answer).toEqual({ resumed: 0, configured: true });
      expect(fleet.reserved.get("langwatch_nlp-p2")).toBe(25);
    });
  });

  describe("given a running runner, one stopped at 0 before and a project without a runner", () => {
    /** @scenario "A suspension learns which runners are running before it stops them" */
    it("names only the running one", async () => {
      const fleet = new FakeFleet({ "langwatch_nlp-p1": undefined, "langwatch_nlp-p2": 0 });
      const runners = NlpRunnerConcurrencyService.create({ fleet });

      const answer = await runners.running({ projectIds: ["p1", "p2", "p-without-function"] });

      expect(answer).toEqual({ projectIds: ["p1"], configured: true });
      expect(fleet.writes).toBe(0);
    });
  });

  describe("given a deployment with no runner fleet", () => {
    /** @scenario "A deployment without a runner fleet answers not configured" */
    it("answers not configured, without error, for both stop and resume", async () => {
      const runners = NlpRunnerConcurrencyService.create({ fleet: undefined });

      await expect(runners.stop({ projectIds: ["p1"] })).resolves.toEqual({
        stopped: 0,
        configured: false,
      });
      await expect(runners.resume({ projectIds: ["p1"] })).resolves.toEqual({
        resumed: 0,
        configured: false,
      });
      await expect(runners.running({ projectIds: ["p1"] })).resolves.toEqual({
        projectIds: [],
        configured: false,
      });
    });
  });
});

describe("given a project that also runs on its organization's private endpoint function", () => {
  const peName = `langwatch_nlp-p1-pe${organizationNameSuffix("org_acme")}`;
  const placements = NlpLambdaPlacementService.create({
    modelProviders: createApiFixture<ModelProviderApi>({
      privateEndpointScopeForProject: () => Promise.resolve({ kind: "unbound" }),
    }),
    networks: readOrganizationNetworks({ org_acme: ["sg-0ac0e001"] }).networks,
    sharedSecurityGroupIds: ["sg-1"],
  });

  /** @scenario "Stopping a project's runners covers every function it may run on" */
  it("stops both of its functions and resumes both", async () => {
    const fleet = new FakeFleet({ "langwatch_nlp-p1": undefined, [peName]: undefined });
    const runners = NlpRunnerConcurrencyService.create({ fleet, placements });

    await expect(runners.running({ projectIds: ["p1"] })).resolves.toEqual({
      projectIds: ["p1"],
      configured: true,
    });
    await expect(runners.stop({ projectIds: ["p1"] })).resolves.toEqual({
      stopped: 2,
      configured: true,
    });
    expect(fleet.reserved.get("langwatch_nlp-p1")).toBe(0);
    expect(fleet.reserved.get(peName)).toBe(0);
    await expect(runners.running({ projectIds: ["p1"] })).resolves.toEqual({
      projectIds: [],
      configured: true,
    });

    await runners.resume({ projectIds: ["p1"] });
    expect(fleet.reserved.get(peName)).toBeUndefined();
  });

  /** @scenario "Resuming a project clears a function whose organization left the map" */
  it("resumes a private endpoint function whose organization left the map while it was stopped", async () => {
    const fleet = new FakeFleet({
      "langwatch_nlp-p1": 0,
      [peName]: 0,
      "langwatch_nlp-p10-pe0000000000": 0,
    });
    const unnamed = NlpLambdaPlacementService.create({
      modelProviders: createApiFixture<ModelProviderApi>({}),
      networks: readOrganizationNetworks({}).networks,
      sharedSecurityGroupIds: ["sg-1"],
    });
    const runners = NlpRunnerConcurrencyService.create({ fleet, placements: unnamed });

    await expect(runners.resume({ projectIds: ["p1"] })).resolves.toEqual({
      resumed: 2,
      configured: true,
    });
    expect(fleet.reserved.get(peName)).toBeUndefined();
    expect(fleet.reserved.get("langwatch_nlp-p10-pe0000000000")).toBe(0);
  });

  it("counts a project running when only its private endpoint function runs", async () => {
    const fleet = new FakeFleet({ [peName]: undefined });
    const runners = NlpRunnerConcurrencyService.create({ fleet, placements });

    await expect(runners.running({ projectIds: ["p1"] })).resolves.toEqual({
      projectIds: ["p1"],
      configured: true,
    });
  });
});
