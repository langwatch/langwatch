/** @see modules/staff-access/specs/staff-access-functions-infra.feature */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  HttpStaffAccessInfraChannel,
  type KubernetesGet,
  type LambdaGetFunction,
} from "../http.staff-access-infra.channel.ts";

const CONFIGURED = {
  opsInfraNamespaces: "langwatch",
  opsInfraLambdaArns: undefined,
  kubernetesServiceHost: "10.100.0.1",
  kubernetesServicePort: "443",
};

/** A cluster answering `status` with `items` for every list, recording each path asked. */
function cluster({ status = 200, items = [] }: { status?: number; items?: unknown[] } = {}) {
  const paths: string[] = [];
  const get: KubernetesGet = async (path) => {
    paths.push(path);
    return { status, body: status === 200 ? { items } : null };
  };
  return { get, paths };
}

const noLambda: LambdaGetFunction = async () => {
  throw new Error("unexpected Lambda read");
};

describe("HttpStaffAccessInfraChannel", () => {
  describe("when reading the cluster", () => {
    describe("when the pod has no service account token", () => {
      /** @scenario "No service account token reads as not configured" */
      it("answers not_configured without sending a request", async () => {
        const empty = await mkdtemp(join(tmpdir(), "no-sa-"));
        const channel = HttpStaffAccessInfraChannel.create({
          config: CONFIGURED,
          serviceAccountDir: join(empty, "missing"),
          lambdaGetFunction: noLambda,
        });

        await expect(channel.readCluster()).resolves.toEqual({ state: "not_configured" });
      });
    });

    describe("when no namespace or no cluster host is configured", () => {
      it("answers not_configured and asks nothing", async () => {
        const { get, paths } = cluster();
        const noNamespaces = HttpStaffAccessInfraChannel.create({
          config: { ...CONFIGURED, opsInfraNamespaces: " " },
          kubernetesGet: get,
          lambdaGetFunction: noLambda,
        });
        const noHost = HttpStaffAccessInfraChannel.create({
          config: { ...CONFIGURED, kubernetesServiceHost: undefined },
          kubernetesGet: get,
          lambdaGetFunction: noLambda,
        });

        await expect(noNamespaces.readCluster()).resolves.toEqual({ state: "not_configured" });
        await expect(noHost.readCluster()).resolves.toEqual({ state: "not_configured" });
        expect(paths).toEqual([]);
      });
    });

    describe("when the cluster refuses the service account", () => {
      /** @scenario "A cluster that refuses the service account reads as forbidden" */
      it("answers forbidden", async () => {
        const channel = HttpStaffAccessInfraChannel.create({
          config: CONFIGURED,
          kubernetesGet: cluster({ status: 403 }).get,
          lambdaGetFunction: noLambda,
        });

        await expect(channel.readCluster()).resolves.toEqual({ state: "forbidden" });
      });
    });

    describe("when the cluster fails or answers something that is not a list", () => {
      /** @scenario "A cluster that does not answer reads as unavailable" */
      it("answers unavailable", async () => {
        const failing = HttpStaffAccessInfraChannel.create({
          config: CONFIGURED,
          kubernetesGet: async () => {
            throw new Error("connect ETIMEDOUT");
          },
          lambdaGetFunction: noLambda,
        });
        const notAList = HttpStaffAccessInfraChannel.create({
          config: CONFIGURED,
          kubernetesGet: async () => ({ status: 200, body: { kind: "Status" } }),
          lambdaGetFunction: noLambda,
        });

        await expect(failing.readCluster()).resolves.toEqual({ state: "unavailable" });
        await expect(notAList.readCluster()).resolves.toEqual({ state: "unavailable" });
      });
    });

    describe("when the cluster answers a Deployment with its container environment", () => {
      it("keeps only the fields the function answers from, and reads only the named namespace", async () => {
        const { get, paths } = cluster({
          items: [
            {
              metadata: { name: "langwatch-app", uid: "u1" },
              spec: {
                replicas: 2,
                template: {
                  spec: {
                    containers: [
                      {
                        name: "app",
                        image: "langwatch/langwatch:3.24.0",
                        env: [{ name: "DATABASE_URL", value: "postgres://user:pw@db" }],
                        args: ["--token=abc"],
                        command: ["node"],
                      },
                    ],
                  },
                },
              },
            },
          ],
        });
        const channel = HttpStaffAccessInfraChannel.create({
          config: { ...CONFIGURED, opsInfraNamespaces: "langwatch, Not_A_Namespace" },
          kubernetesGet: get,
          lambdaGetFunction: noLambda,
        });

        const read = await channel.readCluster();

        expect(read.state).toBe("ok");
        expect(JSON.stringify(read)).not.toMatch(/DATABASE_URL|postgres|token|"command"/);
        expect(paths.every((path) => path.includes("/namespaces/langwatch/"))).toBe(true);
        expect(paths.some((path) => /secrets|configmaps/.test(path))).toBe(false);
      });
    });
  });

  describe("when reading the Lambda functions", () => {
    describe("when one function is missing and another refuses the api role", () => {
      /** @scenario "A Lambda function that cannot be read carries its own error code" */
      it("answers each function's own state, the readable one with its image", async () => {
        const arn = (name: string) => `arn:aws:lambda:eu-central-1:123456789012:function:${name}`;
        const failure = (name: string) => Object.assign(new Error(name), { name });
        const channel = HttpStaffAccessInfraChannel.create({
          config: {
            ...CONFIGURED,
            opsInfraLambdaArns: [arn("gone"), arn("refused"), `${arn("nlp")}:live`, "nope"].join(
              ",",
            ),
          },
          lambdaGetFunction: async ({ arn: asked, region }) => {
            expect(region).toBe("eu-central-1");
            if (asked.endsWith(":gone")) throw failure("ResourceNotFoundException");
            if (asked.endsWith(":refused")) throw failure("AccessDeniedException");
            return {
              imageUri: "ecr/langwatch-nlp:1",
              lastModified: "2026-11-30T10:00:00.000+0000",
            };
          },
        });

        const read = await channel.readLambdaFunctions();

        expect(read).toEqual({
          state: "ok",
          functions: [
            {
              functionArn: arn("gone"),
              functionName: "gone",
              state: "not_found",
              imageUri: null,
              lastModified: null,
            },
            {
              functionArn: arn("refused"),
              functionName: "refused",
              state: "forbidden",
              imageUri: null,
              lastModified: null,
            },
            {
              functionArn: `${arn("nlp")}:live`,
              functionName: "nlp",
              state: "ok",
              imageUri: "ecr/langwatch-nlp:1",
              lastModified: "2026-11-30T10:00:00.000+0000",
            },
          ],
        });
      });
    });

    describe("when no function is configured", () => {
      it("answers not_configured", async () => {
        const channel = HttpStaffAccessInfraChannel.create({
          config: CONFIGURED,
          lambdaGetFunction: noLambda,
        });

        await expect(channel.readLambdaFunctions()).resolves.toEqual({ state: "not_configured" });
      });
    });

    describe("when no configured function can be read", () => {
      const arns = ["a", "b"]
        .map((name) => `arn:aws:lambda:eu-central-1:123456789012:function:${name}`)
        .join(",");
      const failing = (names: string[]) => {
        let call = 0;
        return HttpStaffAccessInfraChannel.create({
          config: { ...CONFIGURED, opsInfraLambdaArns: arns },
          lambdaGetFunction: async () => {
            const name = names[call++] ?? "Error";
            throw Object.assign(new Error(name), { name });
          },
        });
      };

      /** @scenario "Lambda reads as forbidden or unavailable when no function could be read" */
      it("answers forbidden at the top when every function refused the role", async () => {
        const read = await failing([
          "AccessDeniedException",
          "AccessDeniedException",
        ]).readLambdaFunctions();

        expect(read.state).toBe("forbidden");
      });

      it("answers unavailable at the top when every function failed otherwise", async () => {
        const read = await failing([
          "AccessDeniedException",
          "ThrottlingException",
        ]).readLambdaFunctions();

        expect(read.state).toBe("unavailable");
      });
    });

    describe("when more ARNs are configured than the cap", () => {
      it("reads only the first 50", async () => {
        const many = Array.from(
          { length: 60 },
          (_, index) => `arn:aws:lambda:eu-central-1:123456789012:function:fn${index}`,
        ).join(",");
        const channel = HttpStaffAccessInfraChannel.create({
          config: { ...CONFIGURED, opsInfraLambdaArns: many },
          lambdaGetFunction: async () => ({ imageUri: null, lastModified: null }),
        });

        const read = await channel.readLambdaFunctions();

        expect("functions" in read ? read.functions.length : 0).toBe(50);
      });
    });
  });
});
