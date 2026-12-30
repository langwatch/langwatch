/**
 * The function one project's studio engine runs on: created where there is
 * none, and brought up to this deployment's configuration where there is.
 *
 * @see modules/workflow/specs/studio-lambda-stream.feature
 */
import {
  CreateFunctionCommand,
  DeleteFunctionConcurrencyCommand,
  GetFunctionConcurrencyCommand,
  PutFunctionConcurrencyCommand,
  TagResourceCommand,
  UpdateFunctionCodeCommand,
  UpdateFunctionConfigurationCommand,
} from "@aws-sdk/client-lambda";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import { NLP_INTERNAL_SECRET_ENV } from "@langwatch/process/nlp-internal-secret";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  buildStudioLambdaEnvironment,
  type StudioLambdaConfig,
} from "../../rules/nlp-lambda-config.rules.ts";
import { readOrganizationNetworks } from "../../rules/nlp-lambda-placement.rules.ts";
import { NlpLambdaPlacementService } from "../../services/nlp-lambda-placement.service.ts";
import { AwsNlpLambdaArnResolverChannel } from "../aws.nlp-lambda-arn-resolver.channel.ts";

const ARN = "arn:aws:lambda:eu-central-1:123:function:langwatch_nlp-project-1";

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

const READY = {
  FunctionArn: ARN,
  State: "Active",
  LastUpdateStatus: "Successful",
  MemorySize: 2048,
  Timeout: 900,
  VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: ["sg-1"], VpcId: "vpc-1" },
};

class NotFound extends Error {
  override readonly name = "ResourceNotFoundException";
}

type Sent = { name: string; input: Record<string, unknown> };

function resolver(options: {
  /** Answers each GetFunction in turn; the last answer repeats. */
  reads: readonly unknown[];
  /** What UpdateFunctionConfiguration rejects with, when AWS refuses it. */
  rejectUpdateWith?: Error;
  /** What TagResource rejects with, when AWS refuses it. */
  rejectTagWith?: Error;
  config?: StudioLambdaConfig;
  /** Reserved concurrency per function name; a name not listed has no function. */
  reserved?: Record<string, number | undefined>;
  /** Reserved concurrency of the plain function on each read, in turn; the last repeats. */
  plainReads?: readonly (number | undefined)[];
  /** What every GetFunctionConcurrency rejects with, when AWS refuses it. */
  rejectConcurrencyReadWith?: Error;
  /** Collects each poll wait in milliseconds. */
  waits?: number[];
  /** How long each GetFunction takes on the test's clock. */
  readLatencyMs?: number;
}) {
  const sent: Sent[] = [];
  const clock = { ms: 0 };
  let read = 0;
  let plainRead = 0;
  const lambda = {
    send: (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      sent.push({ name: command.constructor.name, input: command.input });
      if (command instanceof CreateFunctionCommand) return Promise.resolve(READY);
      if (command instanceof GetFunctionConcurrencyCommand) {
        if (options.rejectConcurrencyReadWith)
          return Promise.reject(options.rejectConcurrencyReadWith);
        const name = String(command.input.FunctionName);
        if (options.plainReads && name === "langwatch_nlp-project-1") {
          const at = Math.min(plainRead, options.plainReads.length - 1);
          plainRead += 1;
          return Promise.resolve({ ReservedConcurrentExecutions: options.plainReads[at] });
        }
        if (!options.reserved || !(name in options.reserved)) return Promise.reject(new NotFound());
        return Promise.resolve({ ReservedConcurrentExecutions: options.reserved[name] });
      }
      if (command instanceof PutFunctionConcurrencyCommand) return Promise.resolve({});
      if (command instanceof DeleteFunctionConcurrencyCommand) return Promise.resolve({});
      if (command instanceof UpdateFunctionCodeCommand) return Promise.resolve(READY);
      if (command instanceof TagResourceCommand) {
        return options.rejectTagWith ? Promise.reject(options.rejectTagWith) : Promise.resolve({});
      }
      if (command instanceof UpdateFunctionConfigurationCommand) {
        return options.rejectUpdateWith
          ? Promise.reject(options.rejectUpdateWith)
          : Promise.resolve(READY);
      }

      const answer = options.reads[Math.min(read, options.reads.length - 1)];
      read += 1;
      clock.ms += options.readLatencyMs ?? 0;
      if (answer instanceof Error) return Promise.reject(answer);

      return Promise.resolve(answer);
    },
  } as never;
  const logs = { send: () => Promise.resolve({}) } as never;

  return {
    sent,
    subject: AwsNlpLambdaArnResolverChannel.create({
      lambda,
      logs,
      config: options.config ?? CONFIG,
      wait: (ms: number) => {
        options.waits?.push(ms);
        clock.ms += ms;
        return Promise.resolve();
      },
      now: () => clock.ms,
    }),
    clock,
  };
}

describe("given a project whose studio engine needs a function", () => {
  describe("when the account holds none for it", () => {
    /** @scenario "A project without a function gets one created" */
    it("creates it from the deployment's image, network and environment", async () => {
      const { sent, subject } = resolver({
        reads: [new NotFound(), { Configuration: READY }],
      });

      const arn = await subject.resolve({ projectId: "project-1" });

      expect(arn.arn).toBe(ARN);
      const created = sent.find((call) => call.name === "CreateFunctionCommand");
      if (!created) throw new Error("expected CreateFunctionCommand");
      expect(created.input).toMatchObject({
        FunctionName: "langwatch_nlp-project-1",
        Role: CONFIG.roleArn,
        Code: { ImageUri: CONFIG.imageUri },
        MemorySize: 2048,
        Timeout: 900,
        VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: ["sg-1"] },
      });
      expect(
        (created.input.Environment as { Variables: Record<string, string> }).Variables,
      ).toMatchObject({
        LANGWATCH_ENDPOINT: "https://app.test",
        AWS_LWA_INVOKE_MODE: "RESPONSE_STREAM",
        CACHE_BUCKET: "langwatch-nlp-cache",
      });
    });
  });

  describe("when the deployment refuses local destinations", () => {
    /** @scenario "A per-project studio function refuses local destinations as the shared engine does" */
    it("creates it with the outbound address fence on", async () => {
      const { sent, subject } = resolver({
        reads: [new NotFound(), { Configuration: READY }],
        config: { ...CONFIG, blockLocalHttpCalls: true, allowedProxyHosts: ["llm.corp.test"] },
      });

      await subject.resolve({ projectId: "project-1" });

      const created = sent.find((call) => call.name === "CreateFunctionCommand");
      if (!created) throw new Error("expected CreateFunctionCommand");
      expect(
        (created.input.Environment as { Variables: Record<string, string> }).Variables,
      ).toMatchObject({ BLOCK_LOCAL_HTTP_CALLS: "true", ALLOWED_PROXY_HOSTS: "llm.corp.test" });
    });

    /** @scenario "A per-project studio function refuses to start without the fence" */
    it("creates a hosted one with the ENVIRONMENT the NLP service's boot check reads", async () => {
      const { sent, subject } = resolver({
        reads: [new NotFound(), { Configuration: READY }],
        config: { ...CONFIG, blockLocalHttpCalls: true, deploymentEnvironment: "production" },
      });

      await subject.resolve({ projectId: "project-1" });

      const created = sent.find((call) => call.name === "CreateFunctionCommand");
      if (!created) throw new Error("expected CreateFunctionCommand");
      expect(
        (created.input.Environment as { Variables: Record<string, string> }).Variables,
      ).toMatchObject({ ENVIRONMENT: "production", BLOCK_LOCAL_HTTP_CALLS: "true" });
    });
  });

  describe("when the account holds one born with a different configuration", () => {
    /** @scenario "An existing function is brought up to the deployment's configuration" */
    it("reconciles its environment without clobbering what it did not set", async () => {
      const { sent, subject } = resolver({
        reads: [
          { Configuration: { ...READY, Environment: { Variables: { SET_BY_HAND: "keep" } } } },
          {
            Code: { ImageUri: CONFIG.imageUri },
            Configuration: { ...READY, Environment: { Variables: { SET_BY_HAND: "keep" } } },
          },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      const reconciled = sent.find((call) => call.name === "UpdateFunctionConfigurationCommand");
      if (!reconciled) throw new Error("expected UpdateFunctionConfigurationCommand");
      expect(
        (reconciled.input.Environment as { Variables: Record<string, string> }).Variables,
      ).toMatchObject({
        SET_BY_HAND: "keep",
        STUDIO_RUNTIME: "async",
        NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS: "600",
      });
      expect(sent.some((call) => call.name === "CreateFunctionCommand")).toBe(false);
    });
  });

  describe("when the function's configuration has drifted from the deployment's", () => {
    const desired = buildStudioLambdaEnvironment(CONFIG);
    const deployed = (overrides: Record<string, unknown>) => ({
      ...READY,
      Environment: { Variables: desired },
      ...overrides,
    });
    const updates = (sent: Sent[]) =>
      sent.filter((call) => call.name === "UpdateFunctionConfigurationCommand");

    /** @scenario "A pre-existing Lambda carrying a stale env var is reconciled without clobbering unmanaged vars" */
    it("issues one update that fixes the stale variable and keeps the unmanaged one", async () => {
      const stale = deployed({
        Environment: {
          Variables: { ...desired, CACHE_BUCKET: "old-bucket", UNMANAGED: "keep-me" },
        },
      });
      const { sent, subject } = resolver({
        reads: [
          { Configuration: stale },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: stale },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      expect(updates(sent)).toHaveLength(1);
      const variables = (
        updates(sent)[0]!.input.Environment as { Variables: Record<string, string> }
      ).Variables;
      expect(variables).toEqual({ ...desired, UNMANAGED: "keep-me" });
      expect(variables.CACHE_BUCKET).toBe("langwatch-nlp-cache");
    });

    it("drops a fence setting the deployment no longer names", async () => {
      const fenced = deployed({
        Environment: {
          Variables: {
            ...desired,
            BLOCK_LOCAL_HTTP_CALLS: "true",
            ALLOWED_PROXY_HOSTS: "old.corp.test",
            ENVIRONMENT: "production",
            UNMANAGED: "keep-me",
          },
        },
      });
      const { sent, subject } = resolver({
        reads: [
          { Configuration: fenced },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: fenced },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      expect(updates(sent)).toHaveLength(1);
      expect(
        (updates(sent)[0]!.input.Environment as { Variables: Record<string, string> }).Variables,
      ).toEqual({ ...desired, UNMANAGED: "keep-me" });
    });

    it("drops a verify key the deployment no longer names, so old envelopes stop verifying", async () => {
      const keyed = deployed({
        Environment: {
          Variables: {
            ...desired,
            LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY: "retired-key",
            UNMANAGED: "keep-me",
          },
        },
      });
      const { sent, subject } = resolver({
        reads: [
          { Configuration: keyed },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: keyed },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      expect(updates(sent)).toHaveLength(1);
      expect(
        (updates(sent)[0]!.input.Environment as { Variables: Record<string, string> }).Variables,
      ).toEqual({ ...desired, UNMANAGED: "keep-me" });
    });

    it("drops the engine hop's shared secret a function carries out of band", async () => {
      const carrying = deployed({
        Environment: {
          Variables: { ...desired, [NLP_INTERNAL_SECRET_ENV]: "set-by-hand", UNMANAGED: "keep-me" },
        },
      });
      const { sent, subject } = resolver({
        reads: [
          { Configuration: carrying },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: carrying },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      expect(updates(sent)).toHaveLength(1);
      expect(
        (updates(sent)[0]!.input.Environment as { Variables: Record<string, string> }).Variables,
      ).toEqual({ ...desired, UNMANAGED: "keep-me" });
    });

    /** @scenario "A function never carries the NLP service's test-only staged-payload origin" */
    it("drops the NLP service's test-only staged-payload origin a function carries", async () => {
      const carrying = deployed({
        Environment: {
          Variables: {
            ...desired,
            NLPGO_TEST_ONLY_STAGED_PAYLOAD_ORIGIN: "http://127.0.0.1:9000",
            UNMANAGED: "keep-me",
          },
        },
      });
      const { sent, subject } = resolver({
        reads: [
          { Configuration: carrying },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: carrying },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      expect(updates(sent)).toHaveLength(1);
      expect(
        (updates(sent)[0]!.input.Environment as { Variables: Record<string, string> }).Variables,
      ).toEqual({ ...desired, UNMANAGED: "keep-me" });
    });

    it("writes the drift against the revision it read", async () => {
      const carrying = deployed({
        RevisionId: "rev-3",
        Environment: { Variables: { ...desired, [NLP_INTERNAL_SECRET_ENV]: "set-by-hand" } },
      });
      const { sent, subject } = resolver({
        reads: [
          { Configuration: carrying },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: carrying },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      expect(updates(sent)[0]!.input).toMatchObject({ RevisionId: "rev-3" });
    });

    it("leaves the function as it is when its revision moved since the read", async () => {
      class Moved extends Error {
        override readonly name = "PreconditionFailedException";
      }
      const carrying = deployed({
        RevisionId: "rev-3",
        Environment: { Variables: { ...desired, [NLP_INTERNAL_SECRET_ENV]: "set-by-hand" } },
      });
      const { subject } = resolver({
        reads: [
          { Configuration: carrying },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: carrying },
        ],
        rejectUpdateWith: new Moved("the revision moved"),
      });

      await expect(subject.resolve({ projectId: "project-1" })).resolves.toMatchObject({
        arn: ARN,
        unprotected: true,
      });
    });

    /** @scenario "A Lambda still on the old 1024 MB default is raised to 2048" */
    it("raises a 1024 MB function to 2048", async () => {
      const small = deployed({ MemorySize: 1024 });
      const { sent, subject } = resolver({
        reads: [
          { Configuration: small },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: small },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      expect(updates(sent)).toHaveLength(1);
      expect(updates(sent)[0]!.input).toMatchObject({ MemorySize: 2048 });
    });

    /** @scenario "No drift means no AWS write at all — the common path" */
    it("writes nothing when the environment and memory already match", async () => {
      const current = deployed({});
      const { sent, subject } = resolver({
        reads: [
          { Configuration: current },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: current },
          { Configuration: READY },
        ],
      });

      const arn = await subject.resolve({ projectId: "project-1" });

      expect(arn.arn).toBe(ARN);
      expect(updates(sent)).toHaveLength(0);
      expect(sent.some((call) => call.name === "CreateFunctionCommand")).toBe(false);
      expect(sent.some((call) => call.name === "UpdateFunctionCodeCommand")).toBe(false);
    });

    /** @scenario "The code update lands and is polled to completion before the config update is sent" */
    it("waits for the image update to finish before it sends the configuration", async () => {
      const drifted = deployed({ MemorySize: 1024 });
      const { sent, subject } = resolver({
        reads: [
          { Configuration: drifted },
          { Code: { ImageUri: "registry/nlp:v8" }, Configuration: drifted },
          { Configuration: { ...READY, LastUpdateStatus: "InProgress" } },
          { Configuration: READY },
        ],
      });

      await subject.resolve({ projectId: "project-1" });

      const names = sent.map((call) => call.name);
      const code = names.indexOf("UpdateFunctionCodeCommand");
      const config = names.indexOf("UpdateFunctionConfigurationCommand");
      expect(code).toBeGreaterThanOrEqual(0);
      expect(sent[code]!.input).toMatchObject({ ImageUri: CONFIG.imageUri });
      expect(config).toBeGreaterThan(code);
      expect(names.slice(code + 1, config)).toEqual(["GetFunctionCommand", "GetFunctionCommand"]);
    });

    const drift = () => {
      const drifted = deployed({ MemorySize: 1024 });
      return [
        { Configuration: drifted },
        { Code: { ImageUri: CONFIG.imageUri }, Configuration: drifted },
        { Configuration: READY },
      ];
    };

    /** @scenario "A concurrent update makes AWS reject the reconcile but resolution still succeeds" */
    it("still answers with the ARN when AWS says an update is in progress", async () => {
      const { sent, subject } = resolver({
        reads: drift(),
        rejectUpdateWith: new Error("An update is in progress for resource"),
      });

      const arn = await subject.resolve({ projectId: "project-1" });

      expect(arn.arn).toBe(ARN);
      expect(updates(sent)).toHaveLength(1);
    });

    /** @scenario "A function AWS will not reconcile mid-update is resolved again soon" */
    it("marks the resolution unprotected while the shared secret could not be dropped", async () => {
      const carrying = deployed({
        Environment: { Variables: { ...desired, [NLP_INTERNAL_SECRET_ENV]: "set-by-hand" } },
      });
      const { subject } = resolver({
        reads: [
          { Configuration: carrying },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: carrying },
        ],
        rejectUpdateWith: new Error("An update is in progress for resource"),
      });

      await expect(subject.resolve({ projectId: "project-1" })).resolves.toMatchObject({
        arn: ARN,
        unprotected: true,
      });
    });

    /** @scenario "AWS errors are matched by exception name, not message text" */
    it("recognises a ResourceConflictException by its name whatever its message says", async () => {
      class Conflict extends Error {
        override readonly name = "ResourceConflictException";
      }
      const { subject } = resolver({
        reads: drift(),
        rejectUpdateWith: new Conflict("the message is not the point"),
      });

      await expect(subject.resolve({ projectId: "project-1" })).resolves.toMatchObject({
        arn: ARN,
      });
    });

    /** @scenario "AWS errors are matched by exception name, not message text" */
    it("falls back to the message when the error carries no recognised name", async () => {
      const { subject } = resolver({
        reads: drift(),
        rejectUpdateWith: new Error("An update is in progress"),
      });

      await expect(subject.resolve({ projectId: "project-1" })).resolves.toMatchObject({
        arn: ARN,
      });
    });

    /** @scenario "AWS errors are matched by exception name, not message text" */
    it("rethrows an unrelated error", async () => {
      const { subject } = resolver({
        reads: drift(),
        rejectUpdateWith: new Error("Access denied"),
      });

      await expect(subject.resolve({ projectId: "project-1" })).rejects.toThrow("Access denied");
    });
  });
});

describe("given pods of two releases serving the same project during a rollout", () => {
  const ORDERED: StudioLambdaConfig = { ...CONFIG, imageOrder: 1_700_000_200 };
  const desired = buildStudioLambdaEnvironment(ORDERED);
  const onImage = (input: {
    image: string;
    tags?: Record<string, string>;
    tagsError?: { ErrorCode: string; Message: string };
    memory?: number;
  }) => {
    const configuration = {
      ...READY,
      MemorySize: input.memory ?? 2048,
      Environment: { Variables: desired },
    };

    return [
      { Configuration: configuration },
      {
        Code: { ImageUri: input.image },
        Configuration: configuration,
        Tags: input.tags,
        TagsError: input.tagsError,
      },
      { Configuration: READY },
    ];
  };
  const names = (sent: Sent[]) => sent.map((call) => call.name);
  const writes = (sent: Sent[]) => names(sent).filter((name) => name !== "GetFunctionCommand");

  describe("when the function was moved by a newer release", () => {
    /** @scenario "A pod on an older release leaves a function a newer release moved" */
    it("answers with the ARN and writes nothing to the function", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: onImage({
          image: "registry/nlp:v10",
          tags: { ImageOrder: "1700000300" },
          memory: 1024,
        }),
      });

      const resolution = await subject.resolve({ projectId: "project-1" });

      expect(resolution).toEqual({
        arn: ARN,
        imageUri: "registry/nlp:v10",
        imageOrder: 1700000300,
      });
      expect(writes(sent)).toEqual([]);
    });
  });

  describe("when Lambda cannot return the function's tags", () => {
    /** @scenario "A pod that cannot read the function's order leaves it alone" */
    it("writes nothing and marks the resolution unprotected", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: onImage({
          image: "registry/nlp:v10",
          tagsError: { ErrorCode: "AccessDeniedException", Message: "lambda:ListTags" },
        }),
      });

      const resolution = await subject.resolve({ projectId: "project-1" });

      expect(resolution).toEqual({
        arn: ARN,
        imageUri: CONFIG.imageUri,
        imageOrder: 1700000200,
        unprotected: true,
      });
      expect(writes(sent)).toEqual([]);
    });
  });

  describe("when Lambda cannot return the tags of a function carrying the shared secret", () => {
    const carrying = (revision: string) => {
      const configuration = {
        ...READY,
        RevisionId: revision,
        Environment: {
          Variables: { ...desired, [NLP_INTERNAL_SECRET_ENV]: "set-by-hand", UNMANAGED: "keep-me" },
        },
      };
      return [
        { Configuration: configuration },
        {
          Code: { ImageUri: "registry/nlp:v10" },
          Configuration: configuration,
          TagsError: { ErrorCode: "AccessDeniedException", Message: "lambda:ListTags" },
        },
      ];
    };

    /** @scenario "A function whose order cannot be read still loses the shared secret" */
    it("drops only the secret, against the revision it read", async () => {
      const { sent, subject } = resolver({ config: ORDERED, reads: carrying("rev-1") });

      const resolution = await subject.resolve({ projectId: "project-1" });

      expect(resolution).toMatchObject({ arn: ARN, unprotected: true });
      expect(writes(sent)).toEqual(["UpdateFunctionConfigurationCommand"]);
      expect(
        sent.find((call) => call.name === "UpdateFunctionConfigurationCommand")!.input,
      ).toEqual({
        FunctionName: "langwatch_nlp-project-1",
        RevisionId: "rev-1",
        Environment: { Variables: { ...desired, UNMANAGED: "keep-me" } },
      });
    });

    /** @scenario "A function whose order cannot be read still loses the shared secret" */
    it("still answers when AWS refuses the removal", async () => {
      class Moved extends Error {
        override readonly name = "PreconditionFailedException";
      }
      const { subject } = resolver({
        config: ORDERED,
        reads: carrying("rev-1"),
        rejectUpdateWith: new Moved("the revision moved"),
      });

      await expect(subject.resolve({ projectId: "project-1" })).resolves.toMatchObject({
        arn: ARN,
        unprotected: true,
      });
    });
  });

  describe("when Lambda refuses to record the pod's order", () => {
    /** @scenario "A pod that cannot record its order does not move the image" */
    it("leaves the image and configuration as they are", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: onImage({ image: "registry/nlp:v8", memory: 1024 }),
        rejectTagWith: new Error("not authorized to perform lambda:TagResource"),
      });

      const resolution = await subject.resolve({ projectId: "project-1" });

      expect(resolution).toMatchObject({ arn: ARN, imageUri: CONFIG.imageUri, unprotected: true });
      expect(writes(sent)).toEqual(["TagResourceCommand"]);
    });

    /** @scenario "A pod that cannot record its order does not move the image" */
    it("still removes the shared secret alone, against the revision it read", async () => {
      const configuration = {
        ...READY,
        RevisionId: "rev-7",
        Environment: {
          Variables: { ...desired, [NLP_INTERNAL_SECRET_ENV]: "set-by-hand", UNMANAGED: "keep-me" },
        },
      };
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: [
          { Configuration: configuration },
          { Code: { ImageUri: "registry/nlp:v8" }, Configuration: configuration },
        ],
        rejectTagWith: new Error("not authorized to perform lambda:TagResource"),
      });

      const resolution = await subject.resolve({ projectId: "project-1" });

      expect(resolution).toMatchObject({ arn: ARN, unprotected: true });
      expect(writes(sent)).toEqual(["TagResourceCommand", "UpdateFunctionConfigurationCommand"]);
      expect(
        sent.find((call) => call.name === "UpdateFunctionConfigurationCommand")!.input,
      ).toEqual({
        FunctionName: "langwatch_nlp-project-1",
        RevisionId: "rev-7",
        Environment: { Variables: { ...desired, UNMANAGED: "keep-me" } },
      });
    });
  });

  describe("when the function runs an older release's image", () => {
    /** @scenario "A pod on a newer release upgrades an older or untagged function" */
    it("tags its own order before it moves the image", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: onImage({ image: "registry/nlp:v8", tags: { ImageOrder: "1700000100" } }),
      });

      await subject.resolve({ projectId: "project-1" });

      expect(writes(sent)).toEqual(["TagResourceCommand", "UpdateFunctionCodeCommand"]);
      const tagged = sent.find((call) => call.name === "TagResourceCommand");
      expect(tagged?.input).toEqual({ Resource: ARN, Tags: { ImageOrder: "1700000200" } });
      const updated = sent.find((call) => call.name === "UpdateFunctionCodeCommand");
      expect(updated?.input).toMatchObject({ ImageUri: CONFIG.imageUri });
    });

    /** @scenario "A pod on a newer release upgrades an older or untagged function" */
    it("treats a function with no recorded order as older", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: onImage({ image: "registry/nlp:v8" }),
      });

      await subject.resolve({ projectId: "project-1" });

      expect(writes(sent)).toEqual(["TagResourceCommand", "UpdateFunctionCodeCommand"]);
    });
  });

  describe("when the function carries this pod's own order on another image", () => {
    /** @scenario "A pod on the same release converges the function as before" */
    it("moves the image without retagging", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: onImage({ image: "registry/nlp:v8", tags: { ImageOrder: "1700000200" } }),
      });

      await subject.resolve({ projectId: "project-1" });

      expect(writes(sent)).toEqual(["UpdateFunctionCodeCommand"]);
    });
  });

  describe("when the fleet names no image order", () => {
    /** @scenario "A fleet that names no image order converges as before" */
    it("moves the image whatever the function records, and tags nothing", async () => {
      const { sent, subject } = resolver({
        reads: onImage({ image: "registry/nlp:v10", tags: { ImageOrder: "1700000300" } }),
      });

      await subject.resolve({ projectId: "project-1" });

      expect(writes(sent)).toEqual(["UpdateFunctionCodeCommand"]);
    });
  });

  describe("when the project has no function yet", () => {
    /** @scenario "A newly created function records the pod's image order" */
    it("creates it tagged with the pod's order", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: [new NotFound(), { Configuration: READY }],
      });

      await subject.resolve({ projectId: "project-1" });

      const created = sent.find((call) => call.name === "CreateFunctionCommand");
      expect(created?.input.Tags).toEqual({
        Project: "langwatch",
        Type: "optimization-studio",
        ImageOrder: "1700000200",
      });
    });
  });
});

describe("given a placement in an organization's private endpoint network", () => {
  const PLACEMENT = {
    functionName: "langwatch_nlp-project-1-pe0123456789",
    securityGroupIds: ["sg-1", "sg-0ac0e001"],
  };
  const ORDERED: StudioLambdaConfig = { ...CONFIG, imageOrder: 1_700_000_200 };
  const deployedIn = (securityGroupIds: readonly string[], tags?: Record<string, string>) => {
    const configuration = {
      ...READY,
      Environment: { Variables: buildStudioLambdaEnvironment(ORDERED) },
      VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: securityGroupIds, VpcId: "vpc-1" },
    };

    return [
      { Configuration: configuration },
      {
        Code: { ImageUri: ORDERED.imageUri },
        Configuration: configuration,
        Tags: tags ?? { ImageOrder: "1700000200" },
      },
      { Configuration: READY },
    ];
  };
  const networkUpdates = (sent: Sent[]) =>
    sent.filter(
      (call) => call.name === "UpdateFunctionConfigurationCommand" && call.input.VpcConfig,
    );

  describe("when the account holds no function for it", () => {
    /** @scenario "A function is created and reconciled with its placed network" */
    it("creates the placement's function in the placement's network", async () => {
      const { sent, subject } = resolver({ reads: [new NotFound(), { Configuration: READY }] });

      await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      const created = sent.find((call) => call.name === "CreateFunctionCommand");
      expect(created?.input).toMatchObject({
        FunctionName: PLACEMENT.functionName,
        VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: PLACEMENT.securityGroupIds },
      });
    });
  });

  describe("when the project's plain function is stopped and its organization's is created", () => {
    /** @scenario "A private endpoint function of a stopped project is stopped too" */
    it("creates the organization's function stopped too", async () => {
      const { sent, subject } = resolver({
        reads: [new NotFound(), { Configuration: READY }],
        reserved: { "langwatch_nlp-project-1": 0 },
      });

      await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      const stop = sent.find((call) => call.name === "PutFunctionConcurrencyCommand");
      expect(stop?.input).toEqual({
        FunctionName: PLACEMENT.functionName,
        ReservedConcurrentExecutions: 0,
      });
    });

    it("stops an organization's function that already exists", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: deployedIn(PLACEMENT.securityGroupIds),
        reserved: { "langwatch_nlp-project-1": 0, [PLACEMENT.functionName]: undefined },
      });

      await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      expect(sent.find((call) => call.name === "PutFunctionConcurrencyCommand")?.input).toEqual({
        FunctionName: PLACEMENT.functionName,
        ReservedConcurrentExecutions: 0,
      });
    });

    it("undoes its stop when a resume cleared the plain function meanwhile", async () => {
      const { sent, subject } = resolver({
        reads: [new NotFound(), { Configuration: READY }],
        plainReads: [0, undefined],
      });

      await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      const names = sent.map((call) => call.name);
      expect(names.indexOf("DeleteFunctionConcurrencyCommand")).toBeGreaterThan(
        names.indexOf("PutFunctionConcurrencyCommand"),
      );
      expect(sent.find((call) => call.name === "DeleteFunctionConcurrencyCommand")?.input).toEqual({
        FunctionName: PLACEMENT.functionName,
      });
    });

    it("creates it unreserved when the plain function runs or does not exist", async () => {
      for (const reserved of [{ "langwatch_nlp-project-1": undefined }, {}]) {
        const { sent, subject } = resolver({
          reads: [new NotFound(), { Configuration: READY }],
          reserved,
        });

        await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

        expect(sent.some((call) => call.name === "PutFunctionConcurrencyCommand")).toBe(false);
      }
    });
  });

  describe("when its function sits in another network", () => {
    /** @scenario "A function is created and reconciled with its placed network" */
    it("moves it to the placement's network and waits for it before answering", async () => {
      const { sent, subject } = resolver({ config: ORDERED, reads: deployedIn(["sg-1"]) });

      await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      expect(networkUpdates(sent).map((call) => call.input)).toEqual([
        expect.objectContaining({
          FunctionName: PLACEMENT.functionName,
          VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: PLACEMENT.securityGroupIds },
        }),
      ]);
      const updateAt = sent.findIndex((call) => call.name === "UpdateFunctionConfigurationCommand");
      expect(sent.slice(updateAt + 1).some((call) => call.name === "GetFunctionCommand")).toBe(
        true,
      );
    });

    it("moves it even when a newer release owns the function", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: deployedIn(["sg-1"], { ImageOrder: "1700000300" }),
      });

      await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      expect(networkUpdates(sent)).toHaveLength(1);
    });

    it("compares the network as a set, so an order change writes nothing", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: deployedIn(["sg-0ac0e001", "sg-1"]),
      });

      await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      expect(networkUpdates(sent)).toEqual([]);
    });
  });

  describe("when its function sits in another network and runs an older image", () => {
    /** @scenario "A moved function gets its image in the same run" */
    it("moves the network, then the image, in one resolution", async () => {
      const older = { ...ORDERED, imageUri: "registry/nlp:v8" };
      const moved = {
        ...READY,
        Environment: { Variables: buildStudioLambdaEnvironment(ORDERED) },
        VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: PLACEMENT.securityGroupIds },
      };
      const [first, before] = deployedIn(["sg-1"]);
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: [
          first,
          { ...before, Code: { ImageUri: older.imageUri } },
          { Configuration: moved },
          {
            Code: { ImageUri: older.imageUri },
            Configuration: moved,
            Tags: { ImageOrder: "1700000200" },
          },
          { Configuration: moved },
        ],
      });

      await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      const names = sent.map((call) => call.name);
      const networkAt = sent.findIndex(
        (call) => call.name === "UpdateFunctionConfigurationCommand" && call.input.VpcConfig,
      );
      expect(networkAt).toBeGreaterThanOrEqual(0);
      expect(names.indexOf("UpdateFunctionCodeCommand")).toBeGreaterThan(networkAt);
    });
  });

  describe("when another pod's move lands first", () => {
    /** @scenario "Another pod's network move is accepted once it has landed" */
    it("answers once the function is in the placement's network", async () => {
      const landed = {
        ...READY,
        VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: ["sg-1"], VpcId: "vpc-1" },
      };
      const { subject } = resolver({
        config: ORDERED,
        reads: [...deployedIn(["sg-1", "sg-0ac0e001"]).slice(0, 2), { Configuration: landed }],
        rejectUpdateWith: Object.assign(new Error("An update is in progress"), {
          name: "ResourceConflictException",
        }),
      });

      await expect(subject.resolve({ projectId: "project-1" })).resolves.toMatchObject({
        arn: ARN,
      });
    });

    it("still refuses when the function keeps an organization's network", async () => {
      const [first, details] = deployedIn(["sg-1", "sg-0ac0e001"]);
      const stillWide = (details as { Configuration: unknown }).Configuration;
      const plain = {
        functionName: "langwatch_nlp-project-1",
        securityGroupIds: ["sg-1"],
        foreignSecurityGroupIds: ["sg-0ac0e001"],
      };
      for (const name of ["ResourceConflictException", "PreconditionFailedException"]) {
        const { subject } = resolver({
          config: ORDERED,
          reads: [first, details, { Configuration: stillWide }],
          rejectUpdateWith: Object.assign(new Error("An update is in progress"), { name }),
        });

        await expect(subject.resolve({ projectId: "project-1", placement: plain })).rejects.toThrow(
          /network/,
        );
      }
    });

    it("accepts a landed move after a revision conflict", async () => {
      const landed = {
        ...READY,
        VpcConfig: { SubnetIds: ["subnet-1"], SecurityGroupIds: ["sg-1"], VpcId: "vpc-1" },
      };
      const { subject } = resolver({
        config: ORDERED,
        reads: [...deployedIn(["sg-1", "sg-0ac0e001"]).slice(0, 2), { Configuration: landed }],
        rejectUpdateWith: Object.assign(new Error("revision"), {
          name: "PreconditionFailedException",
        }),
      });

      await expect(subject.resolve({ projectId: "project-1" })).resolves.toMatchObject({
        arn: ARN,
      });
    });
  });

  describe("when a plain function carries a network its name does not give it", () => {
    const denied = () => Object.assign(new Error("denied"), { name: "AccessDeniedException" });
    const plain = {
      functionName: "langwatch_nlp-project-1",
      securityGroupIds: ["sg-1"],
      foreignSecurityGroupIds: ["sg-0ac0e001"],
    };

    it("refuses to answer when the move is refused and the group is an organization's", async () => {
      const { subject } = resolver({
        config: ORDERED,
        reads: deployedIn(["sg-1", "sg-0ac0e001"]),
        rejectUpdateWith: denied(),
      });

      await expect(subject.resolve({ projectId: "project-1", placement: plain })).rejects.toThrow(
        /network/,
      );
    });

    /** @scenario "A refused move of a group no organization is given leaves the run working" */
    it("answers and still moves the image when the group is no organization's", async () => {
      const stale = deployedIn(["sg-1", "sg-0old0001"]).map((read) =>
        "Code" in read ? { ...read, Code: { ImageUri: "registry/nlp:v8" } } : read,
      );
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: stale,
        rejectUpdateWith: denied(),
      });

      const resolution = await subject.resolve({ projectId: "project-1", placement: plain });

      expect(resolution.unprotected).toBe(true);
      expect(sent.some((call) => call.name === "UpdateFunctionCodeCommand")).toBe(true);
    });

    it("answers without a map, as before placement", async () => {
      const { subject } = resolver({
        config: ORDERED,
        reads: deployedIn(["sg-1", "sg-0ac0e001"]),
        rejectUpdateWith: denied(),
      });

      await expect(subject.resolve({ projectId: "project-1" })).resolves.toMatchObject({
        arn: ARN,
      });
    });
  });

  describe("when the project's only function is its organization's and it is stopped", () => {
    /** @scenario "A plain function created after a stop on the private endpoint function is stopped too" */
    it("creates the plain function stopped too", async () => {
      const { sent, subject } = resolver({
        reads: [new NotFound(), { Configuration: READY }],
        reserved: { [PLACEMENT.functionName]: 0 },
      });

      await subject.resolve({
        projectId: "project-1",
        placement: {
          functionName: "langwatch_nlp-project-1",
          securityGroupIds: ["sg-1"],
          siblingFunctionNames: [PLACEMENT.functionName],
        },
      });

      expect(sent.find((call) => call.name === "PutFunctionConcurrencyCommand")?.input).toEqual({
        FunctionName: "langwatch_nlp-project-1",
        ReservedConcurrentExecutions: 0,
      });
    });
  });

  describe("given a project of an organization the map does not name", () => {
    // Placed by the real service: the map names three organizations, none of them the project's.
    const outsidePlacement = () =>
      NlpLambdaPlacementService.create({
        modelProviders: createApiFixture<ModelProviderApi>({
          privateEndpointScopeForProject: () =>
            Promise.resolve({ kind: "unbound", organizationId: "org_unlisted" }),
        }),
        networks: readOrganizationNetworks({
          org_acme: ["sg-0ac0e001"],
          org_acme_two: ["sg-0bbbe002"],
          org_acme_three: ["sg-0ccce003"],
        }).networks,
        sharedSecurityGroupIds: ["sg-1"],
      }).placeFor({ projectId: "project-1" });
    const concurrencyReads = (sent: Sent[]) =>
      sent.filter((call) => call.name === "GetFunctionConcurrencyCommand").length;
    const throttled = () =>
      Object.assign(new Error("Rate exceeded"), { name: "TooManyRequestsException" });

    /** @scenario "A project outside the map makes no extra AWS call" */
    it("reads no stop when its plain function exists or is created", async () => {
      for (const reads of [deployedIn(["sg-1"]), [new NotFound(), { Configuration: READY }]]) {
        const { sent, subject } = resolver({ config: ORDERED, reads });

        await subject.resolve({ projectId: "project-1", placement: await outsidePlacement() });

        expect(concurrencyReads(sent)).toBe(0);
      }
    });

    /** @scenario "A refused or throttled stop read never fails a project outside the map" */
    it("still answers when AWS throttles every stop read", async () => {
      const { subject } = resolver({
        reads: [new NotFound(), { Configuration: READY }],
        rejectConcurrencyReadWith: throttled(),
      });

      await expect(
        subject.resolve({ projectId: "project-1", placement: await outsidePlacement() }),
      ).resolves.toMatchObject({ arn: ARN });
    });
  });

  describe("given a project of a named organization on its plain function", () => {
    const listed = {
      functionName: "langwatch_nlp-project-1",
      securityGroupIds: ["sg-1"],
      siblingFunctionNames: [PLACEMENT.functionName],
    };

    it("stops it on the next resolution, after a run that failed to carry the stop", async () => {
      const { sent, subject } = resolver({
        config: ORDERED,
        reads: deployedIn(["sg-1"]),
        reserved: { [PLACEMENT.functionName]: 0, "langwatch_nlp-project-1": undefined },
      });

      await subject.resolve({ projectId: "project-1", placement: listed });

      expect(sent.find((call) => call.name === "PutFunctionConcurrencyCommand")?.input).toEqual({
        FunctionName: "langwatch_nlp-project-1",
        ReservedConcurrentExecutions: 0,
      });
    });

    it("fails its run when its own organization's stop cannot be read", async () => {
      const { subject } = resolver({
        reads: [new NotFound(), { Configuration: READY }],
        rejectConcurrencyReadWith: Object.assign(new Error("Rate exceeded"), {
          name: "TooManyRequestsException",
        }),
      });

      await expect(subject.resolve({ projectId: "project-1", placement: listed })).rejects.toThrow(
        /Rate exceeded/,
      );
    });
  });

  describe("when a new function's network is not ready in time", () => {
    const pendingFor = (polls: number) => [
      new NotFound(),
      ...Array.from({ length: polls }, () => ({ Configuration: { ...READY, State: "Pending" } })),
      { Configuration: READY },
    ];

    it("answers once it is ready within the window", async () => {
      const { subject } = resolver({ reads: pendingFor(20) });

      await expect(
        subject.resolve({ projectId: "project-1", placement: PLACEMENT }),
      ).resolves.toMatchObject({ arn: ARN });
    });

    /** @scenario "The first function in an organization's network answers try again while it starts" */
    it("answers that the runner is still starting, before the run begins", async () => {
      const { clock, subject } = resolver({ reads: pendingFor(200) });

      await expect(
        subject.resolve({ projectId: "project-1", placement: PLACEMENT }),
      ).rejects.toMatchObject({ code: "workflow_runner_starting", httpStatus: 503 });
      expect(clock.ms).toBeLessThan(20_000);
    });

    /** @scenario "The first function in an organization's network answers try again while it starts" */
    it("answers within 20 seconds when every read of the function is slow", async () => {
      const { clock, subject } = resolver({ reads: pendingFor(200), readLatencyMs: 200 });

      await expect(
        subject.resolve({ projectId: "project-1", placement: PLACEMENT }),
      ).rejects.toMatchObject({ code: "workflow_runner_starting" });
      expect(clock.ms).toBeGreaterThanOrEqual(15_000);
      expect(clock.ms).toBeLessThan(20_000);
    });

    it("answers the same to a pod that finds it still starting", async () => {
      const starting = {
        ...READY,
        VpcConfig: { ...READY.VpcConfig, SecurityGroupIds: PLACEMENT.securityGroupIds },
      };
      const { subject } = resolver({
        reads: [
          { Configuration: { ...starting, State: "Pending" } },
          { Code: { ImageUri: CONFIG.imageUri }, Configuration: { ...starting, State: "Pending" } },
          ...Array.from({ length: 200 }, () => ({
            Configuration: { ...starting, State: "Pending" },
          })),
        ],
      });

      await expect(
        subject.resolve({ projectId: "project-1", placement: PLACEMENT }),
      ).rejects.toMatchObject({ code: "workflow_runner_starting" });
    });

    it("keeps the usual window and error in the deployment's own network", async () => {
      const { subject } = resolver({ reads: pendingFor(200) });

      await expect(subject.resolve({ projectId: "project-1" })).rejects.toThrow(/poll window/);
    });

    it("waits the short window right after moving a function into the network", async () => {
      const { clock, subject } = resolver({
        config: ORDERED,
        reads: [
          ...deployedIn(["sg-1"]).slice(0, 2),
          ...Array.from({ length: 200 }, () => ({
            Configuration: { ...READY, LastUpdateStatus: "InProgress" },
          })),
        ],
      });

      await expect(
        subject.resolve({ projectId: "project-1", placement: PLACEMENT }),
      ).rejects.toMatchObject({ code: "workflow_runner_starting" });
      expect(clock.ms).toBeLessThan(20_000);
    });
  });

  describe("when a run comes back while its function's network move is still landing", () => {
    /** @scenario "An organization's function that already ran waits as long as a plain one" */
    it("answers that the runner is still starting after the usual wait", async () => {
      const landing = {
        Code: { ImageUri: ORDERED.imageUri },
        Configuration: {
          ...READY,
          Environment: { Variables: buildStudioLambdaEnvironment(ORDERED) },
          VpcConfig: { ...READY.VpcConfig, SecurityGroupIds: PLACEMENT.securityGroupIds },
          LastUpdateStatus: "InProgress",
        },
        Tags: { ImageOrder: "1700000200" },
      };
      const { subject } = resolver({ config: ORDERED, reads: [landing] });

      await expect(
        subject.resolve({ projectId: "project-1", placement: PLACEMENT }),
      ).rejects.toMatchObject({ code: "workflow_runner_starting" });
    });
  });

  describe("when an organization's function that already ran takes a configuration update", () => {
    /** @scenario "An organization's function that already ran waits as long as a plain one" */
    it("waits the usual window, as a plain function does", async () => {
      const updating = {
        Configuration: {
          ...READY,
          Environment: { Variables: buildStudioLambdaEnvironment(ORDERED) },
          VpcConfig: { ...READY.VpcConfig, SecurityGroupIds: PLACEMENT.securityGroupIds },
          LastUpdateStatus: "InProgress",
        },
      };
      const { clock, subject } = resolver({
        config: { ...ORDERED, codeBlockTimeoutSeconds: 300 },
        reads: [
          deployedIn(PLACEMENT.securityGroupIds)[0],
          deployedIn(PLACEMENT.securityGroupIds)[1],
          ...Array.from({ length: 40 }, () => updating),
          { Configuration: READY },
        ],
      });

      await expect(
        subject.resolve({ projectId: "project-1", placement: PLACEMENT }),
      ).resolves.toMatchObject({ arn: ARN });
      expect(clock.ms).toBeGreaterThan(15_000);
    });
  });

  describe("when a function lacks its placement's network and the move is refused", () => {
    it("answers unprotected, so the next run tries again", async () => {
      const { subject } = resolver({
        config: ORDERED,
        reads: deployedIn(["sg-1"]),
        rejectUpdateWith: Object.assign(new Error("denied"), { name: "AccessDeniedException" }),
      });

      const resolution = await subject.resolve({ projectId: "project-1", placement: PLACEMENT });

      expect(resolution.unprotected).toBe(true);
    });
  });
});
