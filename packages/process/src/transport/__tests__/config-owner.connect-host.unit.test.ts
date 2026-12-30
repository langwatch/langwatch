/** Spec: specs/security/connect-host-route-scope.feature */
import { ConfigParseError, parseProcessConfig } from "@langwatch/config";
import { describe, expect, it } from "vitest";

import { apiOwner } from "../config-owner.ts";

const connectHost = (environment: Record<string, string>) =>
  parseProcessConfig({ owners: [apiOwner], environment }).http.connectHost;

describe("LANGWATCH_CONNECT_PUBLIC_URL", () => {
  /** @scenario "LANGWATCH_CONNECT_PUBLIC_URL is unset by default and read as a host name" */
  it("scopes no host when unset or blank, and reads a URL as its host name", () => {
    expect(connectHost({})).toBeUndefined();
    expect(connectHost({ LANGWATCH_CONNECT_PUBLIC_URL: " " })).toBeUndefined();
    expect(connectHost({ LANGWATCH_CONNECT_PUBLIC_URL: "https://connect.example.test" })).toBe(
      "connect.example.test",
    );
    expect(
      connectHost({ LANGWATCH_CONNECT_PUBLIC_URL: "https://Connect.Example.Test:8443/" }),
    ).toBe("connect.example.test");
  });

  it("refuses a value that is not an http or https URL", () => {
    expect(() => connectHost({ LANGWATCH_CONNECT_PUBLIC_URL: "connect.example.test" })).toThrow(
      ConfigParseError,
    );
    expect(() =>
      connectHost({ LANGWATCH_CONNECT_PUBLIC_URL: "ftp://connect.example.test" }),
    ).toThrow(ConfigParseError);
  });
});
