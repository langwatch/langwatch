/**
 * The FINAL setting added to a reader's profile on a real ClickHouse, whose admin session answers
 * as a server from 26.3 on does: FINAL reads open every partition.
 * @see specs/lwql/access-model.feature
 * @vitest-environment node
 */
import { createClient } from "@clickhouse/client";
import { FINAL_PRUNING_SETTING } from "@langwatch/clickhouse-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  type LangWatchQLClickHouseHarness,
  selectRows,
  startLangWatchQLClickHouse,
} from "../../../../langwatch-ql/__tests__/lwql-clickhouse-harness.ts";
import { ClickHouseLangWatchQLProvisioningRepository } from "../../../../repositories/clickhouse/clickhouse.langwatch-ql-provisioning.repository.ts";
import { LangWatchQLFinalReadProfileService } from "../langwatch-ql-final-read-profile.service.ts";

const PASSWORD = "final-read-profile-test";

describe("given a reader whose profile was written without the FINAL setting", () => {
  let harness: LangWatchQLClickHouseHarness;
  let profile = "";
  let user = "";

  beforeAll(async () => {
    harness = await startLangWatchQLClickHouse({
      suite: "final_read_profile",
      server: "native-when-configured",
    });
    profile = `${harness.names.database}_final_profile`;
    user = `${harness.names.database}_final_reader`;
    await harness.applyAsAdmin([
      `CREATE SETTINGS PROFILE OR REPLACE ${profile} SETTINGS readonly = 1 CONST, max_threads = 2 CONST`,
      `CREATE USER OR REPLACE ${user} IDENTIFIED WITH sha256_password BY '${PASSWORD}' SETTINGS PROFILE ${profile}`,
    ]);
  }, 280_000);

  afterAll(async () => {
    await harness?.applyAsAdmin([
      `DROP USER IF EXISTS ${user}`,
      `DROP SETTINGS PROFILE IF EXISTS ${profile}`,
    ]);
    await harness?.stop();
  }, 60_000);

  /** @scenario "The reader's profile keeps FINAL reads inside their time bound" */
  it("adds it once, and the reader reads under it and its earlier limits", async () => {
    const ran: string[] = [];
    const repository = ClickHouseLangWatchQLProvisioningRepository.create({
      statements: {
        command: async (statement) => {
          ran.push(statement);
          await harness.applyAsAdmin([statement]);
        },
        insert: async () => {},
        rows: async (sql, params) => {
          const result = await harness.admin.query({
            query: sql,
            query_params: { ...params },
            format: "JSONEachRow",
            clickhouse_settings: { [FINAL_PRUNING_SETTING]: 1 },
          });
          return result.json<Record<string, unknown>>();
        },
      },
    });
    const service = LangWatchQLFinalReadProfileService.create();

    await service.keep({ repository, names: { settingsProfile: profile } });
    await service.keep({ repository, names: { settingsProfile: profile } });

    const reader = createClient({ url: harness.httpUrl, username: user, password: PASSWORD });
    const settings = await selectRows<{ name: string; value: string }>(
      reader,
      "SELECT name, value FROM system.settings " +
        `WHERE name IN ('max_threads', 'readonly', '${FINAL_PRUNING_SETTING}') ORDER BY name`,
    ).finally(() => reader.close());
    expect(ran).toHaveLength(1);
    expect(settings).toEqual([
      { name: FINAL_PRUNING_SETTING, value: "0" },
      { name: "max_threads", value: "2" },
      { name: "readonly", value: "1" },
    ]);
  });
});
