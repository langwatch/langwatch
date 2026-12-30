/**
 * The studio's Lambda deployment, assembled from its already-parsed fields,
 * and the code-block ceiling every per-project function is created with.
 *
 * @see modules/workflow/specs/studio-lambda-stream.feature
 * @see specs/nlp-go/studio-lambda-cache.feature
 */
import { createHash } from "node:crypto";

import { NLP_INTERNAL_SECRET_ENV } from "@langwatch/process/nlp-internal-secret";
import { describe, expect, it } from "vitest";

import {
  LAMBDA_INVOCATION_TIMEOUT_SECONDS,
  NLP_LAMBDA_MEMORY_SIZE_MB,
  NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_DEFAULT_SECONDS,
  buildStudioLambdaConfig,
  buildStudioLambdaEnvironment,
  clampCodeBlockTimeoutSeconds,
  studioLambdaEgress,
  studioLambdaConfigFingerprint,
  studioLambdaRolloutStanding,
  withoutRemovedEnvironment,
  type StudioLambdaEgress,
  type StudioLambdaFleetFields,
} from "../nlp-lambda-config.rules.ts";

const FIELDS: StudioLambdaFleetFields = {
  region: "eu-central-1",
  credentials: { kind: "static", accessKeyId: "key", secretAccessKey: "secret" },
  roleArn: "arn:aws:iam::123:role/nlp",
  imageUri: "123.dkr.ecr.eu-central-1.amazonaws.com/nlp:v9",
  cacheBucket: "langwatch-nlp-cache",
  subnetIds: ["subnet-1"],
  securityGroupIds: ["sg-1"],
};

describe("given a deployment that fronts the studio engine with a Lambda fleet", () => {
  describe("when the fleet is fully described", () => {
    /** @scenario "A complete Lambda fleet configuration composes the Lambda path" */
    it("assembles the account, the image and the network from the parsed fields", () => {
      const config = buildStudioLambdaConfig({
        fields: FIELDS,
        langwatchEndpoint: "https://app.langwatch.test",
        codeBlockTimeoutRawValue: undefined,
        stagingThresholdBytesRawValue: undefined,
        stagingTtlSecondsRawValue: undefined,
        egress: { blockLocal: false, allowedHosts: [], environment: undefined },
      });

      expect(config).toMatchObject({
        region: "eu-central-1",
        roleArn: "arn:aws:iam::123:role/nlp",
        imageUri: "123.dkr.ecr.eu-central-1.amazonaws.com/nlp:v9",
        cacheBucket: "langwatch-nlp-cache",
        subnetIds: ["subnet-1"],
        securityGroupIds: ["sg-1"],
        langwatchEndpoint: "https://app.langwatch.test",
      });
    });

    /** @scenario "Every per-project function carries the same environment" */
    it("gives creation and reconciliation one environment to agree on", () => {
      const config = buildStudioLambdaConfig({
        fields: FIELDS,
        langwatchEndpoint: "https://app.langwatch.test",
        codeBlockTimeoutRawValue: undefined,
        stagingThresholdBytesRawValue: undefined,
        stagingTtlSecondsRawValue: undefined,
        egress: { blockLocal: false, allowedHosts: [], environment: undefined },
      });

      expect(buildStudioLambdaEnvironment(config)).toEqual({
        LANGWATCH_ENDPOINT: "https://app.langwatch.test",
        STUDIO_RUNTIME: "async",
        AWS_LWA_INVOKE_MODE: "RESPONSE_STREAM",
        CACHE_BUCKET: "langwatch-nlp-cache",
        NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_SECONDS: "600",
      });
    });

    /** @scenario "A project's studio Lambda checks bindings against the public key alone" */
    it("gives the function the verify key when one is set, and nothing else new", () => {
      const without = buildStudioLambdaConfig({
        fields: FIELDS,
        langwatchEndpoint: "https://app.langwatch.test",
        codeBlockTimeoutRawValue: undefined,
        stagingThresholdBytesRawValue: undefined,
        stagingTtlSecondsRawValue: undefined,
        egress: { blockLocal: false, allowedHosts: [], environment: undefined },
      });
      const withKey = buildStudioLambdaConfig({
        fields: FIELDS,
        langwatchEndpoint: "https://app.langwatch.test",
        codeBlockTimeoutRawValue: undefined,
        stagingThresholdBytesRawValue: undefined,
        stagingTtlSecondsRawValue: undefined,
        egress: { blockLocal: false, allowedHosts: [], environment: undefined },
        privateEndpointsVerifyKey: " nlpgo-verify-key ",
      });

      expect(buildStudioLambdaEnvironment(withKey)).toEqual({
        ...buildStudioLambdaEnvironment(without),
        LANGWATCH_PRIVATE_ENDPOINTS_VERIFY_KEY: "nlpgo-verify-key",
      });
      expect(Object.keys(buildStudioLambdaEnvironment(withKey))).not.toContain(
        "LANGWATCH_PRIVATE_ENDPOINTS_SIGNING_KEY",
      );
      expect(Object.keys(buildStudioLambdaEnvironment(withKey))).not.toContain(
        "LANGWATCH_NLP_INTERNAL_SECRET",
      );
    });
  });

  describe("when the environment is built", () => {
    it("never names the engine hop's shared secret", () => {
      const config = buildStudioLambdaConfig({
        fields: FIELDS,
        langwatchEndpoint: "https://app.langwatch.test",
        codeBlockTimeoutRawValue: undefined,
        stagingThresholdBytesRawValue: undefined,
        stagingTtlSecondsRawValue: undefined,
        egress: { blockLocal: false, allowedHosts: [], environment: undefined },
      });

      expect(buildStudioLambdaEnvironment(config)).not.toHaveProperty(NLP_INTERNAL_SECRET_ENV);
    });

    /** @scenario "A function resolved before the shared secret was dropped is resolved again" */
    it("digests differently from a release that left the shared secret in place", () => {
      const config = buildStudioLambdaConfig({
        fields: FIELDS,
        langwatchEndpoint: "https://app.langwatch.test",
        codeBlockTimeoutRawValue: undefined,
        stagingThresholdBytesRawValue: undefined,
        stagingTtlSecondsRawValue: undefined,
        egress: { blockLocal: false, allowedHosts: [], environment: undefined },
      });
      const environment = Object.entries(buildStudioLambdaEnvironment(config)).toSorted(
        ([a], [b]) => a.localeCompare(b),
      );
      const keptTheSecret = createHash("sha256")
        .update(
          JSON.stringify({
            environment,
            memorySizeMb: NLP_LAMBDA_MEMORY_SIZE_MB,
            timeoutSeconds: LAMBDA_INVOCATION_TIMEOUT_SECONDS,
          }),
        )
        .digest("hex");

      expect(studioLambdaConfigFingerprint(config)).not.toBe(keptTheSecret);
    });
  });

  describe("when an operator sets the code-block ceiling", () => {
    /** @scenario "The code-block ceiling stays under both enclosing deadlines" */
    it("clamps the ceiling under the stream idle and invocation deadlines", () => {
      expect(clampCodeBlockTimeoutSeconds("300")).toBe(300);
      expect(clampCodeBlockTimeoutSeconds("100000")).toBe(710);
      expect(clampCodeBlockTimeoutSeconds("0.5")).toBe(
        NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_DEFAULT_SECONDS,
      );
      expect(clampCodeBlockTimeoutSeconds(undefined)).toBe(
        NLPGO_ENGINE_CODE_BLOCK_TIMEOUT_DEFAULT_SECONDS,
      );
    });
  });
});

describe("where a pod's image stands against a function's recorded order", () => {
  const standing = (ours: number | undefined, tag: string | undefined) =>
    studioLambdaRolloutStanding({
      ours,
      tags: tag === undefined ? {} : { ImageOrder: tag },
      tagsUnreadable: false,
    });

  /** @scenario "An ImageOrder tag that is not a whole number counts as no order" */
  it("reads a tag that is not a whole number as no order, so the pod is ahead", () => {
    expect(standing(200, "abc")).toBe("ahead");
    expect(standing(200, "1.5")).toBe("ahead");
    expect(standing(200, "")).toBe("ahead");
    expect(standing(200, "-1")).toBe("ahead");
  });

  /** @scenario "An ImageOrder tag that is not a whole number counts as no order" */
  it("compares a whole-number tag with the pod's order", () => {
    expect(standing(200, "100")).toBe("ahead");
    expect(standing(200, "200")).toBe("level");
    expect(standing(200, "300")).toBe("behind");
    expect(standing(undefined, "300")).toBe("unordered");
    expect(studioLambdaRolloutStanding({ ours: 200, tags: undefined, tagsUnreadable: true })).toBe(
      "unknown",
    );
  });
});

describe("the outbound fence a per-project studio function carries", () => {
  const configWith = (egress: StudioLambdaEgress) =>
    buildStudioLambdaConfig({
      fields: FIELDS,
      langwatchEndpoint: "https://app.test",
      codeBlockTimeoutRawValue: undefined,
      stagingThresholdBytesRawValue: undefined,
      stagingTtlSecondsRawValue: undefined,
      egress,
    });

  describe("given the hosted product", () => {
    const hosted = studioLambdaEgress({
      isSaas: true,
      blockLocalHttpCalls: false,
      allowedProxyHosts: [],
      deploymentEnvironment: "production",
    });

    /** @scenario "A per-project studio function refuses local destinations as the shared engine does" */
    it("refuses local destinations even with BLOCK_LOCAL_HTTP_CALLS unset", () => {
      expect(hosted.blockLocal).toBe(true);
    });

    /** @scenario "A per-project studio function refuses to start without the fence" */
    it("names the deployment's ENVIRONMENT, so the NLP service's boot check covers the function", () => {
      expect(buildStudioLambdaEnvironment(configWith(hosted))).toMatchObject({
        ENVIRONMENT: "production",
        BLOCK_LOCAL_HTTP_CALLS: "true",
      });
    });
  });

  describe("given the process refuses local destinations", () => {
    /** @scenario "A per-project studio function refuses local destinations as the shared engine does" */
    it("sets BLOCK_LOCAL_HTTP_CALLS and the allowlist on the function", () => {
      const environment = buildStudioLambdaEnvironment(
        configWith({
          blockLocal: true,
          allowedHosts: ["llm.corp.test", "10.0.0.5"],
          environment: undefined,
        }),
      );

      expect(environment).toMatchObject({
        BLOCK_LOCAL_HTTP_CALLS: "true",
        ALLOWED_PROXY_HOSTS: "llm.corp.test,10.0.0.5",
      });
    });

    /** @scenario "A per-project studio function refuses local destinations as the shared engine does" */
    it("changes the fingerprint, so existing functions are reconciled", () => {
      expect(
        studioLambdaConfigFingerprint(
          configWith({ blockLocal: true, allowedHosts: [], environment: undefined }),
        ),
      ).not.toBe(
        studioLambdaConfigFingerprint(
          configWith({ blockLocal: false, allowedHosts: [], environment: undefined }),
        ),
      );
    });
  });

  describe("given a self-hosted process that allows local destinations", () => {
    /** @scenario "A per-project studio function refuses to start without the fence" */
    it("leaves the function's environment as before, with no ENVIRONMENT to refuse it", () => {
      const selfHosted = studioLambdaEgress({
        isSaas: false,
        blockLocalHttpCalls: false,
        allowedProxyHosts: [],
        deploymentEnvironment: "production",
      });
      expect(selfHosted.blockLocal).toBe(false);
      const environment = buildStudioLambdaEnvironment(configWith(selfHosted));

      expect(environment).not.toHaveProperty("BLOCK_LOCAL_HTTP_CALLS");
      expect(environment).not.toHaveProperty("ALLOWED_PROXY_HOSTS");
      expect(environment).not.toHaveProperty("ENVIRONMENT");
    });
  });
});

describe("the variables no per-project studio function may carry", () => {
  /** @scenario "A function never carries the NLP service's test-only staged-payload origin" */
  it("strips the NLP service's test-only staged-payload origin wherever a function carries it", () => {
    const { kept, carriedRemoved } = withoutRemovedEnvironment({
      NLPGO_TEST_ONLY_STAGED_PAYLOAD_ORIGIN: "http://127.0.0.1:9000",
      KEEP: "me",
    });

    expect(kept).toEqual({ KEEP: "me" });
    expect(carriedRemoved).toBe(true);
  });
});

describe("studioLambdaConfigFingerprint with organization networks", () => {
  const config = buildStudioLambdaConfig({
    fields: FIELDS,
    langwatchEndpoint: "https://app.test",
    codeBlockTimeoutRawValue: undefined,
    stagingThresholdBytesRawValue: undefined,
    stagingTtlSecondsRawValue: undefined,
    egress: { blockLocal: false, allowedHosts: [], environment: undefined },
  });

  it("keeps the fingerprint of a deployment that names no organization network", () => {
    expect(studioLambdaConfigFingerprint(config, new Map())).toBe(
      studioLambdaConfigFingerprint(config),
    );
  });

  it("changes the fingerprint when an organization's network changes", () => {
    const named = (securityGroupIds: string[]) =>
      studioLambdaConfigFingerprint(config, new Map([["0123456789", { securityGroupIds }]]));

    expect(named(["sg-0aaaa0001"])).not.toBe(studioLambdaConfigFingerprint(config));
    expect(named(["sg-0aaaa0001"])).not.toBe(named(["sg-0bbbb0001"]));
  });
});
