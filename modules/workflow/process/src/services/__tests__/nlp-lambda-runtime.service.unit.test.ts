/**
 * @vitest-environment node
 * @see specs/nlp-go/studio-lambda-cache.feature
 */
import { GetFunctionCommand, UpdateFunctionConfigurationCommand } from "@aws-sdk/client-lambda";
import type { PrivateEndpointScope, ModelProviderApi } from "@langwatch/model-provider-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import type { NlpLambdaArnCache } from "../../app/workflow.app.ts";
import { AwsNlpLambdaArnResolverChannel } from "../../channels/aws.nlp-lambda-arn-resolver.channel.ts";
import type { NlpLambdaArnResolver } from "../../channels/nlp-lambda.channel.ts";
import {
  buildStudioLambdaConfig,
  buildStudioLambdaEnvironment,
  studioLambdaConfigFingerprint,
  type StudioLambdaConfig,
} from "../../rules/nlp-lambda-config.rules.ts";
import {
  organizationNameSuffix,
  readOrganizationNetworks,
} from "../../rules/nlp-lambda-placement.rules.ts";
import { NlpLambdaPlacementService } from "../nlp-lambda-placement.service.ts";
import {
  NLP_LAMBDA_ARN_CACHE_TTL_SECONDS,
  NLP_LAMBDA_UNPROTECTED_ARN_CACHE_TTL_SECONDS,
  NlpLambdaRuntimeService,
} from "../nlp-lambda-runtime.service.ts";

const IMAGE = "ecr/foo:v1";
const NEXT_IMAGE = "ecr/foo:v2";
const PROJECT = "projectA";
const ARN = "arn:aws:lambda:eu-central-1:1:function:langwatch_nlp-projectA";
const FINGERPRINT = "fingerprint-a";

/** A store shared by every runtime built from it, as Redis is by every pod. */
class SharedCache implements NlpLambdaArnCache {
  readonly entries = new Map<string, { value: string; ttlSeconds: number }>();
  readonly reads: string[] = [];
  readonly deleted: string[] = [];
  failReads = false;

  async find(key: string): Promise<string | null> {
    this.reads.push(key);
    if (this.failReads) throw new Error("Redis is unavailable");
    return this.entries.get(key)?.value ?? null;
  }

  async set(input: { key: string; value: string; ttlSeconds: number }): Promise<void> {
    this.entries.set(input.key, { value: input.value, ttlSeconds: input.ttlSeconds });
  }

  async delete(key: string): Promise<void> {
    this.deleted.push(key);
    this.entries.delete(key);
  }
}

/** Answers as the AWS resolver does when it moved the function to the pod's own image. */
function awsResolver(arn: string = ARN, imageOrder?: number) {
  const resolve = vi.fn(async (input: { projectId: string; imageUri: string }) => ({
    arn,
    imageUri: input.imageUri,
    imageOrder,
  }));
  const resolver = new (class implements NlpLambdaArnResolver {
    resolve = resolve;
  })();
  return { resolver, resolve };
}

const SHARED_PLACEMENT = { functionName: `langwatch_nlp-${PROJECT}`, securityGroupIds: ["sg-1"] };

/** Every project on the plain shared function, as a deployment naming no organization. */
function sharedPlacements(): NlpLambdaPlacementService {
  return NlpLambdaPlacementService.create({
    modelProviders: createApiFixture<ModelProviderApi>({
      privateEndpointScopeForProject: () => Promise.resolve({ kind: "unbound" }),
    }),
    networks: new Map(),
    sharedSecurityGroupIds: ["sg-1"],
  });
}

function runtime(options: {
  cache: SharedCache;
  resolver: NlpLambdaArnResolver;
  imageUri?: string;
  imageOrder?: number;
  configFingerprint?: string;
  placements?: NlpLambdaPlacementService;
}) {
  return NlpLambdaRuntimeService.create({
    cache: options.cache,
    resolver: options.resolver,
    placements: options.placements ?? sharedPlacements(),
    imageUri: options.imageUri ?? IMAGE,
    imageOrder: options.imageOrder,
    configFingerprint: options.configFingerprint ?? FINGERPRINT,
  });
}

/** The studio deployment under one code-block ceiling, as the app assembles it. */
function deploymentWithCeiling(seconds: string): StudioLambdaConfig {
  return buildStudioLambdaConfig({
    fields: {
      region: "eu-central-1",
      credentials: { kind: "static", accessKeyId: "key", secretAccessKey: "secret" },
      roleArn: "arn:aws:iam::1:role/nlp",
      imageUri: IMAGE,
      cacheBucket: "langwatch-nlp-cache",
      subnetIds: ["subnet-1"],
      securityGroupIds: ["sg-1"],
    },
    langwatchEndpoint: "https://app.test",
    codeBlockTimeoutRawValue: seconds,
    stagingThresholdBytesRawValue: undefined,
    stagingTtlSecondsRawValue: undefined,
    egress: { blockLocal: false, allowedHosts: [], environment: undefined },
  });
}

/** An account holding projectA's function as `deployed` configured it; records what is sent. */
function awsAccount(deployed: StudioLambdaConfig) {
  const sent: { name: string; input: Record<string, unknown> }[] = [];
  const configuration = {
    FunctionArn: ARN,
    State: "Active",
    LastUpdateStatus: "Successful",
    MemorySize: 2048,
    Timeout: 900,
    Environment: { Variables: buildStudioLambdaEnvironment(deployed) },
    VpcConfig: { SubnetIds: deployed.subnetIds, SecurityGroupIds: deployed.securityGroupIds },
  };
  const lambda = {
    send: (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sent.push({ name: command.constructor.name, input: command.input });
      if (command instanceof GetFunctionCommand) {
        return Promise.resolve({ Configuration: configuration, Code: { ImageUri: IMAGE } });
      }

      return Promise.resolve(configuration);
    },
  } as never;
  const logs = { send: () => Promise.resolve({}) } as never;

  return {
    sent,
    resolverFor: (config: StudioLambdaConfig) =>
      AwsNlpLambdaArnResolverChannel.create({
        lambda,
        logs,
        config,
        wait: () => Promise.resolve(),
      }),
  };
}

describe("the per-project NLP Lambda runtime", () => {
  describe("when a project resolves for the first time", () => {
    /** @scenario "A successful resolution is shared for ten minutes" */
    it("shares the ARN and the image it was resolved under, for ten minutes", async () => {
      const cache = new SharedCache();
      const { resolver } = awsResolver();

      const arn = await runtime({ cache, resolver }).resolveArn(PROJECT);

      expect(arn).toBe(ARN);
      const stored = cache.entries.get("lambda_arn:projectA");
      expect(stored?.ttlSeconds).toBe(NLP_LAMBDA_ARN_CACHE_TTL_SECONDS);
      expect(JSON.parse(stored!.value)).toEqual({
        arn: ARN,
        imageUri: IMAGE,
        configFingerprint: FINGERPRINT,
      });
    });

    /** @scenario "A successful resolution is shared for ten minutes" */
    it("answers later calls without going back to AWS", async () => {
      const cache = new SharedCache();
      const { resolver, resolve } = awsResolver();
      const engine = runtime({ cache, resolver });

      await engine.resolveArn(PROJECT);
      await engine.resolveArn(PROJECT);
      await engine.resolveArn(PROJECT);

      expect(resolve).toHaveBeenCalledTimes(1);
    });

    /** @scenario "A resolved function is shared across every pod through Redis" */
    /** @scenario "A successful resolution is shared for ten minutes" */
    it("warms every other pod, so a fresh runtime resolves nothing", async () => {
      const cache = new SharedCache();
      const first = awsResolver();
      const second = awsResolver();

      await runtime({ cache, resolver: first.resolver }).resolveArn(PROJECT);
      const arn = await runtime({ cache, resolver: second.resolver }).resolveArn(PROJECT);

      expect(arn).toBe(ARN);
      expect(second.resolve).not.toHaveBeenCalled();
    });
  });

  describe("when the same project is asked for again under an unchanged image", () => {
    /** @scenario "An unchanged desired configuration keeps serving from cache, no spurious invalidation" */
    it("returns the cached ARN without resolving again or dropping the entry", async () => {
      const cache = new SharedCache();
      const { resolver, resolve } = awsResolver();
      await runtime({ cache, resolver }).resolveArn(PROJECT);
      const before = cache.entries.get("lambda_arn:projectA")?.value;

      const again = await runtime({ cache, resolver }).resolveArn(PROJECT);

      expect(again).toBe(ARN);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(cache.deleted).toEqual([]);
      expect(cache.entries.get("lambda_arn:projectA")?.value).toBe(before);
    });
  });

  describe("when two projects resolve", () => {
    /** @scenario "Different projects do not share cache slots" */
    it("files each under its own key and never answers one with the other's", async () => {
      const cache = new SharedCache();
      const resolve = vi.fn(async (input: { projectId: string; imageUri: string }) => ({
        arn: `arn:aws:lambda:eu-central-1:1:function:langwatch_nlp-${input.projectId}`,
        imageUri: input.imageUri,
      }));
      const resolver = new (class implements NlpLambdaArnResolver {
        resolve = resolve;
      })();
      const engine = runtime({ cache, resolver });

      const arnA = await engine.resolveArn("projectA");
      const arnB = await engine.resolveArn("projectB");
      const arnAAgain = await engine.resolveArn("projectA");

      expect(arnA).not.toBe(arnB);
      expect(arnAAgain).toBe(arnA);
      expect([...cache.entries.keys()].toSorted()).toEqual([
        "lambda_arn:projectA",
        "lambda_arn:projectB",
      ]);
      expect(JSON.parse(cache.entries.get("lambda_arn:projectA")!.value).arn).toBe(arnA);
      expect(JSON.parse(cache.entries.get("lambda_arn:projectB")!.value).arn).toBe(arnB);
      expect(resolve).toHaveBeenCalledTimes(2);
    });
  });

  describe("when a burst of callers miss together on one pod", () => {
    /** @scenario "A concurrent local miss has one AWS resolution" */
    it("collapses them onto one resolution and answers all of them with it", async () => {
      const cache = new SharedCache();
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const resolve = vi.fn(async () => {
        await gate;
        return { arn: ARN, imageUri: IMAGE };
      });
      const resolver = new (class implements NlpLambdaArnResolver {
        resolve = resolve;
      })();
      const engine = runtime({ cache, resolver });

      const callers = Array.from({ length: 25 }, () => engine.resolveArn(PROJECT));
      release!();
      const answers = await Promise.all(callers);

      expect(new Set(answers)).toEqual(new Set([ARN]));
      expect(resolve).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the shared cache cannot be trusted", () => {
    /** @scenario "Cache failures and malformed entries fall back to AWS" */
    it("resolves from AWS when the cache read fails", async () => {
      const cache = new SharedCache();
      cache.failReads = true;
      const { resolver, resolve } = awsResolver();

      const arn = await runtime({ cache, resolver }).resolveArn(PROJECT);

      expect(arn).toBe(ARN);
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    /** @scenario "Cache failures and malformed entries fall back to AWS" */
    it("resolves from AWS when the stored entry is malformed", async () => {
      const cache = new SharedCache();
      await cache.set({ key: "lambda_arn:projectA", value: "{not json", ttlSeconds: 600 });
      const { resolver, resolve } = awsResolver();

      const arn = await runtime({ cache, resolver }).resolveArn(PROJECT);

      expect(arn).toBe(ARN);
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    /** @scenario "Cache failures and malformed entries fall back to AWS" */
    it("shares nothing when the AWS resolution itself fails", async () => {
      const cache = new SharedCache();
      const resolve = vi.fn(async () => {
        throw new Error("Rate Exceeded.");
      });
      const resolver = new (class implements NlpLambdaArnResolver {
        resolve = resolve as never;
      })();
      const engine = runtime({ cache, resolver });

      await expect(engine.resolveArn(PROJECT)).rejects.toThrow("Rate Exceeded.");

      expect(cache.entries.size).toBe(0);
      // A refusal that stuck would be pinned cluster-wide for the whole window;
      // the next caller must be free to try again.
      await expect(engine.resolveArn(PROJECT)).rejects.toThrow("Rate Exceeded.");
      expect(resolve).toHaveBeenCalledTimes(2);
    });
  });

  describe("when the deployment image changes", () => {
    /** @scenario "An image change deletes a stale cached ARN before refresh" */
    it("drops the stale entry and shares the refreshed one under the new image", async () => {
      const cache = new SharedCache();
      await runtime({ cache, resolver: awsResolver().resolver }).resolveArn(PROJECT);
      const refreshedArn = `${ARN}-v2`;
      const { resolver, resolve } = awsResolver(refreshedArn);

      const arn = await runtime({ cache, resolver, imageUri: NEXT_IMAGE }).resolveArn(PROJECT);

      expect(cache.deleted).toEqual(["lambda_arn:projectA"]);
      expect(arn).toBe(refreshedArn);
      expect(resolve).toHaveBeenCalledWith({
        projectId: PROJECT,
        imageUri: NEXT_IMAGE,
        placement: expect.objectContaining(SHARED_PLACEMENT),
      });
      expect(JSON.parse(cache.entries.get("lambda_arn:projectA")!.value)).toEqual({
        arn: refreshedArn,
        imageUri: NEXT_IMAGE,
        configFingerprint: FINGERPRINT,
      });
    });
  });

  describe("when a rollout changes only the function's configuration", () => {
    /** @scenario "A config-only rollout (timeout change, no new image) invalidates the cache and reconciles" */
    it("drops the entry and reconciles the raised ceiling at once, under the same image", async () => {
      const cache = new SharedCache();
      const before = deploymentWithCeiling("120");
      const after = deploymentWithCeiling("300");
      const account = awsAccount(before);
      await NlpLambdaRuntimeService.create({
        cache,
        resolver: account.resolverFor(before),
        placements: sharedPlacements(),
        imageUri: IMAGE,
        configFingerprint: studioLambdaConfigFingerprint(before),
      }).resolveArn(PROJECT);
      account.sent.length = 0;

      const arn = await NlpLambdaRuntimeService.create({
        cache,
        resolver: account.resolverFor(after),
        placements: sharedPlacements(),
        imageUri: IMAGE,
        configFingerprint: studioLambdaConfigFingerprint(after),
      }).resolveArn(PROJECT);

      expect(arn).toBe(ARN);
      expect(studioLambdaConfigFingerprint(after)).not.toBe(studioLambdaConfigFingerprint(before));
      expect(cache.deleted).toEqual(["lambda_arn:projectA"]);
      const update = account.sent.find(
        (call) => call.name === UpdateFunctionConfigurationCommand.name,
      );
      expect(update?.input).toMatchObject({
        Environment: { Variables: { NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS: "300" } },
      });
      expect(JSON.parse(cache.entries.get("lambda_arn:projectA")!.value)).toMatchObject({
        imageUri: IMAGE,
        configFingerprint: studioLambdaConfigFingerprint(after),
      });
    });

    /** @scenario "A config-only rollout (timeout change, no new image) invalidates the cache and reconciles" */
    it("reads an entry written before the fingerprint existed as a miss", async () => {
      const cache = new SharedCache();
      await cache.set({
        key: "lambda_arn:projectA",
        value: JSON.stringify({ arn: ARN, imageUri: IMAGE }),
        ttlSeconds: 600,
      });
      const { resolver, resolve } = awsResolver();

      await runtime({ cache, resolver }).resolveArn(PROJECT);

      expect(resolve).toHaveBeenCalledTimes(1);
      expect(JSON.parse(cache.entries.get("lambda_arn:projectA")!.value)).toMatchObject({
        configFingerprint: FINGERPRINT,
      });
    });
  });

  describe("when the configuration is unchanged", () => {
    /** @scenario "An unchanged desired configuration keeps serving from cache, no spurious invalidation" */
    it("derives the same fingerprint, so the cached ARN keeps serving", async () => {
      const cache = new SharedCache();
      const deployment = deploymentWithCeiling("120");
      const account = awsAccount(deployment);
      const engine = () =>
        NlpLambdaRuntimeService.create({
          cache,
          resolver: account.resolverFor(deployment),
          placements: sharedPlacements(),
          imageUri: IMAGE,
          configFingerprint: studioLambdaConfigFingerprint(deploymentWithCeiling("120")),
        });
      await engine().resolveArn(PROJECT);
      account.sent.length = 0;

      const arn = await engine().resolveArn(PROJECT);

      expect(arn).toBe(ARN);
      expect(account.sent).toEqual([]);
      expect(cache.deleted).toEqual([]);
    });
  });

  describe("when pods of two releases share the cache during a rollout", () => {
    /** @scenario "A cached ARN from a newer release keeps serving an older pod" */
    it("serves an older pod the newer release's entry without resolving or dropping it", async () => {
      const cache = new SharedCache();
      await runtime({
        cache,
        resolver: awsResolver(ARN, 200).resolver,
        imageUri: NEXT_IMAGE,
        imageOrder: 200,
      }).resolveArn(PROJECT);
      const older = awsResolver(ARN, 100);

      const arn = await runtime({
        cache,
        resolver: older.resolver,
        imageUri: IMAGE,
        imageOrder: 100,
      }).resolveArn(PROJECT);

      expect(arn).toBe(ARN);
      expect(older.resolve).not.toHaveBeenCalled();
      expect(cache.deleted).toEqual([]);
      expect(JSON.parse(cache.entries.get("lambda_arn:projectA")!.value)).toMatchObject({
        imageUri: NEXT_IMAGE,
        imageOrder: 200,
      });
    });

    /** @scenario "An image change deletes a stale cached ARN before refresh" */
    it("has a newer pod drop an older release's entry and resolve again", async () => {
      const cache = new SharedCache();
      await runtime({
        cache,
        resolver: awsResolver(ARN, 100).resolver,
        imageUri: IMAGE,
        imageOrder: 100,
      }).resolveArn(PROJECT);
      const newer = awsResolver(ARN, 200);

      await runtime({
        cache,
        resolver: newer.resolver,
        imageUri: NEXT_IMAGE,
        imageOrder: 200,
      }).resolveArn(PROJECT);

      expect(newer.resolve).toHaveBeenCalledTimes(1);
      expect(cache.deleted).toEqual(["lambda_arn:projectA"]);
    });

    /** @scenario "A pod that leaves a newer function alone files it under the newer image" */
    it("files an older pod's resolution under the image the function carries", async () => {
      const cache = new SharedCache();
      const leftAlone = vi.fn(async () => ({ arn: ARN, imageUri: NEXT_IMAGE, imageOrder: 200 }));
      const older = new (class implements NlpLambdaArnResolver {
        resolve = leftAlone;
      })();
      await runtime({ cache, resolver: older, imageUri: IMAGE, imageOrder: 100 }).resolveArn(
        PROJECT,
      );
      const newer = awsResolver(ARN, 200);

      const arn = await runtime({
        cache,
        resolver: newer.resolver,
        imageUri: NEXT_IMAGE,
        imageOrder: 200,
      }).resolveArn(PROJECT);

      expect(arn).toBe(ARN);
      expect(JSON.parse(cache.entries.get("lambda_arn:projectA")!.value)).toMatchObject({
        imageUri: NEXT_IMAGE,
        imageOrder: 200,
      });
      expect(newer.resolve).not.toHaveBeenCalled();
      expect(cache.deleted).toEqual([]);
    });

    /** @scenario "A function left unmoved for want of an order is served briefly from cache" */
    it("files an unprotected resolution under the pod's own image for a short window", async () => {
      const cache = new SharedCache();
      const unmoved = vi.fn(async () => ({
        arn: ARN,
        imageUri: NEXT_IMAGE,
        imageOrder: 200,
        unprotected: true,
      }));
      const resolver = new (class implements NlpLambdaArnResolver {
        resolve = unmoved;
      })();
      const engine = runtime({ cache, resolver, imageUri: NEXT_IMAGE, imageOrder: 200 });

      await engine.resolveArn(PROJECT);
      const again = await runtime({
        cache,
        resolver,
        imageUri: NEXT_IMAGE,
        imageOrder: 200,
      }).resolveArn(PROJECT);

      expect(again).toBe(ARN);
      expect(unmoved).toHaveBeenCalledTimes(1);
      expect(cache.deleted).toEqual([]);
      expect(cache.entries.get("lambda_arn:projectA")?.ttlSeconds).toBe(
        NLP_LAMBDA_UNPROTECTED_ARN_CACHE_TTL_SECONDS,
      );
    });
  });
});

describe("given a project that moves between organizations", () => {
  /** @scenario "A moved project runs on a different function" */
  it("resolves the function of its current organization, never the cached one of the old", async () => {
    const cache = new SharedCache();
    const scope: { current: PrivateEndpointScope } = {
      current: { kind: "bound", organizationId: "org_acme" },
    };
    const placements = NlpLambdaPlacementService.create({
      modelProviders: createApiFixture<ModelProviderApi>({
        privateEndpointScopeForProject: () => Promise.resolve(scope.current),
      }),
      networks: readOrganizationNetworks({ org_acme: ["sg-0ac0e001"] }).networks,
      sharedSecurityGroupIds: ["sg-shared"],
    });
    const peName = `langwatch_nlp-${PROJECT}-pe${organizationNameSuffix("org_acme")}`;
    const resolve = vi.fn(
      async (input: {
        projectId: string;
        imageUri: string;
        placement?: { functionName: string };
      }) => ({
        arn: `arn:aws:lambda:eu-central-1:1:function:${input.placement?.functionName ?? "?"}`,
        imageUri: input.imageUri,
      }),
    );
    const subject = runtime({ cache, resolver: { resolve }, placements });

    expect(await subject.resolveArn(PROJECT)).toBe(
      `arn:aws:lambda:eu-central-1:1:function:${peName}`,
    );
    scope.current = { kind: "unbound" };

    expect(await subject.resolveArn(PROJECT)).toBe(
      `arn:aws:lambda:eu-central-1:1:function:langwatch_nlp-${PROJECT}`,
    );
    expect(resolve.mock.calls.map(([input]) => input.placement)).toEqual([
      expect.objectContaining({
        functionName: peName,
        securityGroupIds: ["sg-shared", "sg-0ac0e001"],
      }),
      expect.objectContaining({
        functionName: `langwatch_nlp-${PROJECT}`,
        securityGroupIds: ["sg-shared"],
      }),
    ]);
    expect([...cache.entries.keys()].toSorted()).toEqual(
      [
        `lambda_arn:${PROJECT}`,
        `lambda_arn:${PROJECT}-pe${organizationNameSuffix("org_acme")}`,
      ].toSorted(),
    );
  });
});

describe("given a project whose private endpoint scope cannot be read", () => {
  /** @scenario "A run whose private endpoint scope cannot be read fails" */
  it("fails the run and creates or moves no function", async () => {
    const placements = NlpLambdaPlacementService.create({
      modelProviders: createApiFixture<ModelProviderApi>({
        privateEndpointScopeForProject: () => Promise.reject(new Error("scope read failed")),
      }),
      networks: readOrganizationNetworks({ org_acme: ["sg-0ac0e001"] }).networks,
      sharedSecurityGroupIds: ["sg-shared"],
    });
    const resolve = vi.fn();
    const subject = runtime({ cache: new SharedCache(), resolver: { resolve }, placements });

    await expect(subject.resolveArn(PROJECT)).rejects.toThrow("scope read failed");
    expect(resolve).not.toHaveBeenCalled();
  });
});
