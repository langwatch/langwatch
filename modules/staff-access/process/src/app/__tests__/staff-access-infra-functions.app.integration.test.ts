/**
 * The infra ops function end to end through the module: request, passkey approval, redeem, call.
 * The cluster and Lambda answer from the memory infra channel.
 * @see modules/staff-access/specs/staff-access-functions-infra.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  APP_IMAGE,
  APP_IMAGE_PREVIOUS,
  DIGEST_CH,
  DIGEST_NEW,
  langwatchNamespace,
} from "./support/staff-access-infra-fixtures.ts";
import { redeemedSession, staffAccessWorld } from "./support/staff-access-world.ts";

type World = ReturnType<typeof staffAccessWorld>;

const NLP_ARN = "arn:aws:lambda:eu-central-1:123456789012:function:langwatch-nlp";

function world(): World {
  return staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
}

async function callInfra(w: World, input: unknown = {}) {
  const session = await redeemedSession({
    world: w,
    scopes: ["ops:read"],
    functions: ["infra.deployments"],
  });
  return w.app.callFunction({ session, name: "infra.deployments", input });
}

describe("the infra ops function", () => {
  describe("given a redeemed ops:read session naming infra.deployments", () => {
    describe("when the cluster runs a Helm Deployment and a Terraform StatefulSet", () => {
      /** @scenario "infra.deployments answers each workload's live image, replicas and owner" */
      it("answers one row per container with its running digest, owner and rollback image", async () => {
        const w = world();
        w.infra.cluster = { state: "ok", namespaces: [langwatchNamespace()] };

        const answered = await callInfra(w);

        expect(answered.output).toMatchObject({
          cluster: "ok",
          workloads: {
            items: [
              {
                workload: "langwatch-app",
                namespace: "langwatch",
                kind: "Deployment",
                container: "app",
                image: `${APP_IMAGE}@${DIGEST_NEW}`,
                rollbackImage: APP_IMAGE_PREVIOUS,
                readyReplicas: 2,
                desiredReplicas: 3,
                revision: "7",
                lastRolloutAt: "2026-11-30T10:05:00.000Z",
                owner: "helm",
                helmRelease: "langwatch",
              },
              {
                workload: "clickhouse",
                kind: "StatefulSet",
                container: "clickhouse",
                image: `clickhouse/clickhouse-server:25.8@${DIGEST_CH}`,
                rollbackImage: null,
                readyReplicas: 1,
                desiredReplicas: 1,
                revision: "clickhouse-5d8f6c",
                lastRolloutAt: "2026-11-20T08:00:00.000Z",
                owner: "terraform",
                helmRelease: null,
              },
            ],
            total: 2,
            truncated: false,
          },
        });
        const text = JSON.stringify(answered.output);
        expect(text).not.toMatch(/env|args|command|secret/i);
      });
    });

    describe("when a Lambda function is configured", () => {
      /** @scenario "infra.deployments answers the image of each configured Lambda function" */
      it("answers its image URI and last modified time", async () => {
        const w = world();
        const imageUri = `123456789012.dkr.ecr.eu-central-1.amazonaws.com/langwatch-nlp@${DIGEST_NEW}`;
        w.infra.lambda = {
          state: "ok",
          functions: [
            {
              functionArn: NLP_ARN,
              functionName: "langwatch-nlp",
              state: "ok",
              imageUri,
              lastModified: "2026-11-30T10:00:00.000+0000",
            },
          ],
        };

        const answered = await callInfra(w);

        expect(answered.output).toMatchObject({
          lambda: "ok",
          lambdaFunctions: {
            items: [
              {
                functionArn: NLP_ARN,
                functionName: "langwatch-nlp",
                imageUri,
                lastModifiedAt: "2026-11-30T10:00:00.000Z",
                state: "ok",
              },
            ],
            total: 1,
            truncated: false,
            nextCursor: null,
          },
        });
      });
    });

    describe("when the deployment names no namespaces and no Lambda functions", () => {
      /** @scenario "infra.deployments says when the deployment has no cluster or Lambda access" */
      it("answers not_configured for both, with empty pages", async () => {
        const answered = await callInfra(world());

        expect(answered.output).toEqual({
          cluster: "not_configured",
          workloads: { items: [], total: 0, truncated: false, nextCursor: null },
          lambda: "not_configured",
          lambdaFunctions: { items: [], total: 0, truncated: false, nextCursor: null },
        });
      });
    });
  });
});
