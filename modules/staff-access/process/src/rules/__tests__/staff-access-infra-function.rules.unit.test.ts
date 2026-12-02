/** @see modules/staff-access/specs/staff-access-functions-infra.feature */
import { describe, expect, it } from "vitest";

import {
  APP_IMAGE,
  DIGEST_NEW,
  langwatchNamespace,
} from "../../app/__tests__/support/staff-access-infra-fixtures.ts";
import { lambdaRowOf, workloadEntriesOf } from "../staff-access-infra-function.rules.ts";

const workloadRowsOf = (snapshot: Parameters<typeof workloadEntriesOf>[0]) =>
  workloadEntriesOf(snapshot).map((entry) => entry.row);

describe("workloadEntriesOf", () => {
  describe("when a Deployment is mid-rollout with pods of the old and new ReplicaSet", () => {
    /** @scenario "The running digest comes from the current revision's pods only" */
    it("takes the digest from a pod of the current ReplicaSet", () => {
      const [app] = workloadRowsOf(langwatchNamespace());

      expect(app?.image).toBe(`${APP_IMAGE}@${DIGEST_NEW}`);
    });
  });

  describe("when a Deployment is at its first revision", () => {
    /** @scenario "A workload with no earlier revision has no rollback image" */
    it("answers no rollback image for it, nor for a StatefulSet", () => {
      const snapshot = langwatchNamespace({ revision: 5 });
      const first = {
        ...snapshot,
        replicaSets: snapshot.replicaSets.filter(
          (rs) => rs.metadata.annotations?.["deployment.kubernetes.io/revision"] === "5",
        ),
      };

      const rows = workloadRowsOf(first);

      expect(rows.map((row) => [row.kind, row.rollbackImage])).toEqual([
        ["Deployment", null],
        ["StatefulSet", null],
      ]);
    });
  });

  describe("when an image or Helm release name is not a plain reference", () => {
    /** @scenario "An image or release name that is not a plain reference reads as other" */
    it("answers other in their place", () => {
      const snapshot = langwatchNamespace();
      const [deployment] = snapshot.deployments;
      if (!deployment) throw new Error("fixture has a Deployment");
      const odd = {
        ...snapshot,
        statefulSets: [],
        pods: [],
        deployments: [
          {
            ...deployment,
            metadata: {
              ...deployment.metadata,
              annotations: {
                ...deployment.metadata.annotations,
                "meta.helm.sh/release-name": "r".repeat(101),
              },
            },
            spec: {
              template: { spec: { containers: [{ name: "app", image: "my image; rm -rf" }] } },
            },
          },
        ],
      };

      const [row] = workloadRowsOf(odd);

      expect(row).toMatchObject({ image: "other", helmRelease: "other", desiredReplicas: 1 });
    });
  });
});

describe("lambdaRowOf", () => {
  it("answers the last modified time as an ISO instant, and none when unreadable", () => {
    expect(
      lambdaRowOf({
        functionArn: "arn:aws:lambda:eu-central-1:123456789012:function:nlp",
        functionName: "nlp",
        state: "ok",
        imageUri: "ecr/nlp:1",
        lastModified: "2026-11-30T10:00:00.000+0000",
      }).lastModifiedAt,
    ).toBe("2026-11-30T10:00:00.000Z");
    expect(
      lambdaRowOf({
        functionArn: "not an arn",
        functionName: "nlp",
        state: "ok",
        imageUri: null,
        lastModified: "soon",
      }).lastModifiedAt,
    ).toBeNull();
    expect(
      lambdaRowOf({
        functionArn: "not an arn",
        functionName: "nlp",
        state: "ok",
        imageUri: null,
        lastModified: null,
      }).functionArn,
    ).toBe("other");
  });
});

describe("workloadEntriesOf rollout time", () => {
  describe("when a rollback reuses an old ReplicaSet", () => {
    /** @scenario "The last rollout time comes from the Deployment's Progressing condition" */
    it("answers the Progressing condition's time, not the ReplicaSet's creation", () => {
      const snapshot = langwatchNamespace();
      const reused = {
        ...snapshot,
        replicaSets: snapshot.replicaSets.map((rs) =>
          rs.metadata.uid === "rs-7"
            ? { ...rs, metadata: { ...rs.metadata, creationTimestamp: "2026-10-01T00:00:00Z" } }
            : rs,
        ),
      };

      const [app] = workloadRowsOf(reused);

      expect(app?.lastRolloutAt).toBe("2026-11-30T10:05:00.000Z");
    });

    it("answers no rollout time while the rollout has not finished", () => {
      const snapshot = langwatchNamespace();
      const [deployment] = snapshot.deployments;
      if (!deployment) throw new Error("fixture has a Deployment");
      const rolling = {
        ...snapshot,
        deployments: [
          {
            ...deployment,
            status: {
              readyReplicas: 1,
              conditions: [{ type: "Progressing", reason: "ReplicaSetUpdated" }],
            },
          },
        ],
      };

      const [app] = workloadRowsOf(rolling);

      expect(app?.lastRolloutAt).toBeNull();
    });
  });
});

describe("workloadEntriesOf keys", () => {
  describe("when two workloads' names both read as other", () => {
    /** @scenario "Two workloads whose names read as other still page apart" */
    it("keys each entry on its raw name, so the keys differ", () => {
      const snapshot = langwatchNamespace();
      const [deployment] = snapshot.deployments;
      if (!deployment) throw new Error("fixture has a Deployment");
      const named = (name: string) => ({
        ...deployment,
        metadata: { ...deployment.metadata, name },
      });
      const twins = {
        ...snapshot,
        statefulSets: [],
        deployments: [named("a".repeat(120)), named("b".repeat(120))],
      };

      const entries = workloadEntriesOf(twins);

      expect(entries.map((entry) => entry.row.workload)).toEqual(["other", "other"]);
      expect(new Set(entries.map((entry) => entry.key)).size).toBe(2);
    });
  });
});
