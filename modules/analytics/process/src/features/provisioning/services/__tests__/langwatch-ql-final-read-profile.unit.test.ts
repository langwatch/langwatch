/** @see specs/lwql/access-model.feature */
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { ClickHouseLangWatchQLProvisioningRepository } from "../../../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LangWatchQLFinalReadProfileService } from "../langwatch-ql-final-read-profile.service.ts";

const SETTING = "defer_partition_pruning_after_final";
const ADDED = `ALTER SETTINGS PROFILE acme_profile ADD SETTINGS ${SETTING} = 0 CONST`;

/** A server whose profile starts without the setting, and what `keep` did on it. */
function serverOf({
  hosts = 1,
  replicas = hosts,
  answer,
  refuse = false,
}: {
  hosts?: number;
  /** The widest replication `system.replicas` reports. */
  replicas?: number;
  answer: () => Record<string, unknown>[];
  refuse?: boolean;
}) {
  const ran: string[] = [];
  const asked: string[] = [];
  const profile = new Set<string>();
  const { logger, lines } = createTestLogger();
  const service = LangWatchQLFinalReadProfileService.create({ logger });
  const keep = () =>
    service.keep({
      names: { settingsProfile: "acme_profile" },
      repository: ClickHouseLangWatchQLProvisioningRepository.create({
        statements: {
          rows: async (sql) => {
            asked.push(sql);
            if (sql.includes("settings_profile_elements")) {
              return [...profile].map((name) => ({ setting_name: name }));
            }
            if (sql.includes("system.clusters")) {
              return [{ cluster_name: "acme", host_count: String(hosts) }];
            }
            if (sql.includes("system.replicas")) return [{ max_total_replicas: String(replicas) }];
            return answer();
          },
          command: async (statement) => {
            if (refuse) throw Object.assign(new Error("Not enough privileges"), { code: "497" });
            ran.push(statement);
            profile.add(SETTING);
          },
          insert: async () => {},
        },
      }),
    });
  return { keep, ran, asked, profile, lines };
}

describe("LangWatchQLFinalReadProfileService", () => {
  describe("given a server whose FINAL reads open every partition", () => {
    /** @scenario "The reader's profile keeps FINAL reads inside their time bound" */
    it("adds the setting once and leaves a profile that holds it alone", async () => {
      const server = serverOf({ answer: () => [{ value: "1" }] });

      await server.keep();
      await server.keep();

      expect(server.ran).toEqual([ADDED]);
    });

    /** @scenario "The reader's profile gets the setting back after another version wrote it" */
    it("adds the setting again once the profile was written without it", async () => {
      const server = serverOf({ answer: () => [{ value: "1" }] });
      await server.keep();
      server.profile.clear();

      await server.keep();

      expect(server.ran).toEqual([ADDED, ADDED]);
    });

    /** @scenario "A refused profile setting stops nothing" */
    it("warns once and resolves when the server refuses the write", async () => {
      const server = serverOf({ answer: () => [{ value: "1" }], refuse: true });

      await expect(server.keep()).resolves.toBeUndefined();
      await expect(server.keep()).resolves.toBeUndefined();

      expect(server.ran).toEqual([]);
      expect(server.lines.filter(({ level }) => level === 40)).toHaveLength(1);
    });
  });

  /** @scenario "The reader's profile names no setting its servers do not know" */
  it("adds nothing where the server skips partitions, is older, or does not answer", async () => {
    const answers = [
      () => [{ value: "0" }],
      () => [],
      () => {
        throw new Error("connection reset");
      },
    ];
    for (const answer of answers) {
      const server = serverOf({ answer });
      await server.keep();
      expect(server.ran).toEqual([]);
    }
  });

  describe("given a replica that no cluster of this server lists", () => {
    /** @scenario "The reader's profile names no setting its servers do not know" */
    it("adds nothing, because that replica may be older", async () => {
      const alone = serverOf({ hosts: 1, replicas: 2, answer: () => [{ value: "1" }] });
      const cluster = serverOf({
        hosts: 2,
        replicas: 3,
        answer: () => [{ value: "1", hosts: "2" }],
      });

      await alone.keep();
      await cluster.keep();

      expect([alone.ran, cluster.ran]).toEqual([[], []]);
    });
  });

  describe("given a cluster of three servers", () => {
    /** @scenario "The reader's profile keeps FINAL reads inside their time bound" */
    it("adds the setting once each of them knows it", async () => {
      const server = serverOf({ hosts: 3, answer: () => [{ value: "1", hosts: "3" }] });

      await server.keep();

      expect(server.ran).toEqual([ADDED]);
      expect(server.asked.at(-1)).toContain(
        "clusterAllReplicas({cluster:String}, system.settings)",
      );
    });

    /** @scenario "The reader's profile names no setting its servers do not know" */
    it("adds nothing while one of them is still older", async () => {
      const server = serverOf({ hosts: 3, answer: () => [{ value: "1", hosts: "2" }] });

      await server.keep();

      expect(server.ran).toEqual([]);
    });
  });
});
