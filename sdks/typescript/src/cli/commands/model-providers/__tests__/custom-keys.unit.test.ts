import { describe, expect, it } from "vitest";

import { customKeysFromEnv, parseCustomKeyAssignment, parseCustomKeyLines } from "../custom-keys";

describe("parseCustomKeyAssignment()", () => {
  it("splits at the first equals sign, so a value may hold one", () => {
    expect(parseCustomKeyAssignment("TOKEN=a=b")).toEqual(["TOKEN", "a=b"]);
  });

  it("refuses an assignment with no value, naming only the field", () => {
    expect(() => parseCustomKeyAssignment("AWS_REGION_NAME")).toThrow(/NAME=VALUE/);
  });

  it("refuses an invalid field name without echoing the value", () => {
    expect(() => parseCustomKeyAssignment("bad name=secret-value")).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("secret-value") }),
    );
  });
});

describe("customKeysFromEnv()", () => {
  it("reads each named variable", () => {
    expect(customKeysFromEnv({ names: "A, B", env: { A: "1", B: "2", C: "3" } })).toEqual({
      A: "1",
      B: "2",
    });
  });

  it("names every unset variable", () => {
    expect(() => customKeysFromEnv({ names: "A,B,C", env: { B: "" } })).toThrow(
      /A, B, C are not set/,
    );
  });
});

describe("parseCustomKeyLines()", () => {
  it("skips blank lines and comments, and drops export prefixes and matching quotes", () => {
    expect(
      parseCustomKeyLines("# comment\n\nexport A=1\nB='two words'\nC=\"x=y\"\r\nD=plain\n"),
    ).toEqual({ A: "1", B: "two words", C: "x=y", D: "plain" });
  });

  it("names the line that is not KEY=value", () => {
    expect(() => parseCustomKeyLines("A=1\nnot a pair\n")).toThrow(/line 2/);
  });

  it("refuses input with no pairs", () => {
    expect(() => parseCustomKeyLines("\n# nothing\n")).toThrow(/no KEY=value lines/);
  });
});
