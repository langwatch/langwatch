/** @see modules/staff-access/specs/staff-access-functions-infra.feature */
import { describe, expect, it } from "vitest";

import {
  APP_IMAGE,
  DIGEST_NEW,
  langwatchNamespace,
} from "../../app/__tests__/support/staff-access-infra-fixtures.ts";
import { lambdaRowOf, workloadRowsOf } from "../staff-access-infra-function.rules.ts";

describe("workloadRowsOf", () => {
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
        functionName: "nlp",
        state: "ok",
        imageUri: "ecr/nlp:1",
        lastModified: "2026-11-30T10:00:00.000+0000",
      }).lastModifiedAt,
    ).toBe("2026-11-30T10:00:00.000Z");
    expect(
      lambdaRowOf({ functionName: "nlp", state: "ok", imageUri: null, lastModified: "soon" })
        .lastModifiedAt,
    ).toBeNull();
  });
});
