/**
 * The bundled ClickHouse's config lets the app provision LWQL as the default user.
 * @see ../../../specs/npx-installer/12-clickhouse-access.feature
 */
import { describe, expect, it } from "vitest";

import { clickhouseConfigXml } from "../src/services/clickhouse.ts";

const config = {
  dataDir: "/home/me/.langwatch/data/clickhouse",
  logsDir: "/home/me/.langwatch/logs",
  httpPort: 6562,
  nativePort: 6563,
  logLevel: "warning",
};

/** The text of one element inside the default user's block. */
function defaultUserSetting(xml: string, name: string): string | undefined {
  const user = /<users>\s*<default>([\s\S]*?)<\/default>/.exec(xml)?.[1] ?? "";
  return new RegExp(`<${name}>([^<]*)</${name}>`).exec(user)?.[1];
}

describe("given the bundled ClickHouse's config", () => {
  /** @scenario "The default user may create users, roles and named collections" */
  it("lets the default user manage access, named collections and custom_ settings", () => {
    const xml = clickhouseConfigXml(config);

    expect(defaultUserSetting(xml, "access_management")).toBe("1");
    expect(defaultUserSetting(xml, "named_collection_control")).toBe("1");
    expect(defaultUserSetting(xml, "show_named_collections")).toBe("1");
    expect(xml).toContain("<custom_settings_prefixes>custom_</custom_settings_prefixes>");
    expect(xml).toContain(
      "<access_control_path>/home/me/.langwatch/data/clickhouse/access/</access_control_path>",
    );
  });
});
