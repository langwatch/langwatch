/**
 * @vitest-environment node
 * A resume that overlaps a run (ADR-209): every order of the two's AWS calls must end with no
 * function of the project stopped. Each call waits for its turn, and every schedule is replayed.
 */
import {
  CreateFunctionCommand,
  DeleteFunctionConcurrencyCommand,
  GetFunctionCommand,
  GetFunctionConcurrencyCommand,
  PutFunctionConcurrencyCommand,
} from "@aws-sdk/client-lambda";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import type { NlpLambdaFleet, NlpLambdaReservedConcurrency } from "../../app/workflow.app.ts";
import { AwsNlpLambdaArnResolverChannel } from "../../channels/aws.nlp-lambda-arn-resolver.channel.ts";
import {
  buildStudioLambdaEnvironment,
  type StudioLambdaConfig,
} from "../../rules/nlp-lambda-config.rules.ts";
import {
  organizationNameSuffix,
  readOrganizationNetworks,
} from "../../rules/nlp-lambda-placement.rules.ts";
import { NlpLambdaPlacementService } from "../nlp-lambda-placement.service.ts";
import { NlpRunnerConcurrencyService } from "../nlp-runner-concurrency.service.ts";

const ORG = "org_acme";
const ORG_GROUP = "sg-0ac0e001";
const PLAIN = "langwatch_nlp-p1";
const PE = `${PLAIN}-pe${organizationNameSuffix(ORG)}`;

const CONFIG: StudioLambdaConfig = {
  region: "eu-central-1",
  credentials: { kind: "static", accessKeyId: "key", secretAccessKey: "secret" },
  roleArn: "arn:aws:iam::123:role/nlp",
  imageUri: "registry/nlp:v9",
  cacheBucket: "langwatch-nlp-cache",
  subnetIds: ["subnet-1"],
  securityGroupIds: ["sg-1"],
  langwatchEndpoint: "https://app.test",
  codeBlockTimeoutSeconds: 600,
  stagingThresholdBytes: 5_000_000,
  stagingTtlSeconds: 600,
  blockLocalHttpCalls: false,
  allowedProxyHosts: [],
  deploymentEnvironment: undefined,
};

class NotFound extends Error {
  override readonly name = "ResourceNotFoundException";
}

/** Holds each gated call until the schedule lets it go; one choice per step. */
class Schedule {
  private readonly waiting: { actor: string; go: () => void }[] = [];
  readonly branching: number[] = [];
  private step = 0;

  constructor(private readonly choices: readonly number[]) {}

  turn(actor: string): Promise<void> {
    return new Promise((go) => this.waiting.push({ actor, go }));
  }

  /** Lets one waiting call go; false once nothing waits. */
  next(): boolean {
    if (this.waiting.length === 0) return false;
    this.waiting.sort((a, b) => a.actor.localeCompare(b.actor));
    this.branching.push(this.waiting.length);
    const at = Math.min(this.choices[this.step] ?? 0, this.waiting.length - 1);
    this.step += 1;
    const [chosen] = this.waiting.splice(at, 1);
    chosen?.go();
    return true;
  }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type World = { reserved: Map<string, number | undefined> };

function lambdaFor(world: World, schedule: Schedule, placementGroups: readonly string[]) {
  const configuration = (name: string) => ({
    FunctionName: name,
    FunctionArn: `arn:aws:lambda:eu-central-1:123:function:${name}`,
    State: "Active",
    LastUpdateStatus: "Successful",
    MemorySize: 2048,
    Timeout: 900,
    Environment: { Variables: buildStudioLambdaEnvironment(CONFIG) },
    VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: [...placementGroups] },
  });
  const gated = new Set([
    "CreateFunctionCommand",
    "GetFunctionConcurrencyCommand",
    "PutFunctionConcurrencyCommand",
    "DeleteFunctionConcurrencyCommand",
  ]);

  return {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      if (gated.has(command.constructor.name)) await schedule.turn("run");
      const name = String(command.input.FunctionName);
      if (command instanceof GetFunctionCommand) {
        if (!world.reserved.has(name)) throw new NotFound();
        return { Configuration: configuration(name), Code: { ImageUri: CONFIG.imageUri } };
      }
      if (command instanceof CreateFunctionCommand) {
        world.reserved.set(name, undefined);
        return configuration(name);
      }
      if (command instanceof GetFunctionConcurrencyCommand) {
        if (!world.reserved.has(name)) throw new NotFound();
        return { ReservedConcurrentExecutions: world.reserved.get(name) };
      }
      if (command instanceof PutFunctionConcurrencyCommand) world.reserved.set(name, 0);
      if (command instanceof DeleteFunctionConcurrencyCommand) world.reserved.set(name, undefined);
      return {};
    },
  } as never;
}

function fleetFor(world: World, schedule: Schedule): NlpLambdaFleet {
  const unused = () => Promise.reject(new Error("not used by a resume"));
  return {
    listFunctions: async () => {
      await schedule.turn("resume");
      return [...world.reserved.keys()].map((name) => ({ name }));
    },
    findLastActivityAt: unused,
    functionExists: unused,
    deleteFunction: unused,
    listLogGroups: unused,
    deleteLogGroup: unused,
    getReservedConcurrency: async ({ functionName }): Promise<NlpLambdaReservedConcurrency> => {
      await schedule.turn("resume");
      if (!world.reserved.has(functionName)) return { kind: "absent" };
      const reserved = world.reserved.get(functionName);
      return reserved === undefined ? { kind: "unreserved" } : { kind: "reserved", reserved };
    },
    setReservedConcurrency: unused,
    clearReservedConcurrency: async ({ functionName }) => {
      await schedule.turn("resume");
      if (!world.reserved.has(functionName)) return false;
      world.reserved.set(functionName, undefined);
      return true;
    },
  };
}

/** Runs one schedule; answers what stays stopped and how the steps branched. */
async function runOnce(input: {
  choices: readonly number[];
  initially: Record<string, number | undefined>;
  runsOn: { functionName: string; securityGroupIds: readonly string[] };
}): Promise<{ stillStopped: string[]; branching: number[] }> {
  const world: World = { reserved: new Map(Object.entries(input.initially)) };
  const schedule = new Schedule(input.choices);
  const { networks } = readOrganizationNetworks({ [ORG]: [ORG_GROUP] });
  const placements = NlpLambdaPlacementService.create({
    modelProviders: createApiFixture<ModelProviderApi>({}),
    networks,
    sharedSecurityGroupIds: ["sg-1"],
  });
  const siblings = [PLAIN, PE].filter((name) => name !== input.runsOn.functionName);
  const resolver = AwsNlpLambdaArnResolverChannel.create({
    lambda: lambdaFor(world, schedule, input.runsOn.securityGroupIds),
    logs: { send: () => Promise.resolve({}) } as never,
    config: CONFIG,
    wait: () => Promise.resolve(),
  });
  const runners = NlpRunnerConcurrencyService.create({
    fleet: fleetFor(world, schedule),
    placements,
  });

  let done = 0;
  const run = resolver
    .resolve({ projectId: "p1", placement: { ...input.runsOn, siblingFunctionNames: siblings } })
    .finally(() => (done += 1));
  const resume = runners.resume({ projectIds: ["p1"] }).finally(() => (done += 1));
  while (done < 2) {
    await settle();
    if (!schedule.next()) await settle();
  }
  await Promise.all([run, resume]);

  const stillStopped = [...world.reserved].filter(([, r]) => r === 0).map(([name]) => name);
  return { stillStopped, branching: schedule.branching };
}

/** Every schedule, depth first: the next one moves the last step that had another choice. */
async function everySchedule(
  input: Omit<Parameters<typeof runOnce>[0], "choices">,
): Promise<{ schedules: number; bad: string[][] }> {
  let choices: number[] = [];
  let schedules = 0;
  const bad: string[][] = [];
  for (;;) {
    const { stillStopped, branching } = await runOnce({ ...input, choices });
    schedules += 1;
    if (stillStopped.length > 0) bad.push(stillStopped);
    const taken = branching.map((_, step) => choices[step] ?? 0);
    let step = taken.length - 1;
    while (step >= 0 && taken[step]! + 1 >= branching[step]!) step -= 1;
    if (step < 0) return { schedules, bad };
    choices = [...taken.slice(0, step), taken[step]! + 1];
  }
}

const SHARED = { functionName: PLAIN, securityGroupIds: ["sg-1"] };
const ORGANIZATION = { functionName: PE, securityGroupIds: ["sg-1", ORG_GROUP] };

describe("given a resume that overlaps a run of a stopped project", () => {
  /** @scenario "A resume that overlaps a run leaves nothing stopped" */
  it("leaves nothing stopped when the organization's function is resolved", async () => {
    const result = await everySchedule({
      initially: { [PLAIN]: 0, [PE]: 0 },
      runsOn: ORGANIZATION,
    });

    expect(result.schedules).toBeGreaterThan(1);
    expect(result.bad).toEqual([]);
  });

  it("leaves nothing stopped when the organization's function is created", async () => {
    const result = await everySchedule({ initially: { [PLAIN]: 0 }, runsOn: ORGANIZATION });

    expect(result.schedules).toBeGreaterThan(1);
    expect(result.bad).toEqual([]);
  });

  it("leaves nothing stopped when the plain function is created", async () => {
    const result = await everySchedule({ initially: { [PE]: 0 }, runsOn: SHARED });

    expect(result.schedules).toBeGreaterThan(1);
    expect(result.bad).toEqual([]);
  });

  it("leaves nothing stopped when the plain function is resolved", async () => {
    const result = await everySchedule({ initially: { [PLAIN]: 0, [PE]: 0 }, runsOn: SHARED });

    expect(result.bad).toEqual([]);
  });
});
