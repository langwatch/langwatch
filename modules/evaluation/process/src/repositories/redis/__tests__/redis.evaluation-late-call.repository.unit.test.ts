/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluate-door-failure-modes.feature
 */
import { describe, expect, it } from "vitest";

import {
  type LateCallRedis,
  RedisEvaluationLateCallRepository,
} from "../redis.evaluation-late-call.repository.ts";

const RUNNING = JSON.stringify({ holder: "first", body: null });

/** A cluster connection whose plain reads a replica may answer, recording what it is sent. */
function clusterConnection() {
  const sent: string[] = [];
  const redis: LateCallRedis & { get: (key: string) => Promise<null> } = {
    get: (key: string) => {
      sent.push(`get ${key}`);
      return Promise.resolve(null);
    },
    set: () => Promise.resolve("OK"),
    eval: (script: string, _keys: number, key = "") => {
      sent.push(`eval ${key}${script.includes("'GET'") ? " GET" : ""}`);
      return Promise.resolve(RUNNING);
    },
  };
  return { redis, sent };
}

describe("given a Redis cluster that lets replicas answer plain reads", () => {
  describe("when a resend reads the late call's mark", () => {
    /** @scenario "A plain JSON call sent again after its 504 gets the first judge's answer" */
    it("reads it through a script, which runs on the primary that holds the mark", async () => {
      const { redis, sent } = clusterConnection();
      const repository = RedisEvaluationLateCallRepository.create({ redis });

      await expect(repository.read({ key: "project-1:call" })).resolves.toEqual({
        kind: "running",
        holder: "first",
      });
      expect(sent).toEqual(["eval evaluation:late_call:project-1:call GET"]);
    });
  });
});
