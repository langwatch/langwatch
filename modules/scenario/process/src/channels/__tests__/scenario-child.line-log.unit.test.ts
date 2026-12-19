/** Spec: modules/scenario/specs/scenario-error-redaction.feature */
import { describe, expect, it } from "vitest";

import { childLineLog } from "../scenario-child.supervisor.channel.ts";

describe("childLineLog", () => {
  it("redacts a key the child's output splits across two chunks", () => {
    const lines: string[] = [];
    const stream = childLineLog({ level: "warn", log: (_level, message) => lines.push(message) });

    stream.write("401 Incorrect API key provided: s");
    stream.write(`k-proj-${"abcd1234wxyz"}\nnext line\npartial`);
    stream.flush();

    expect(lines).toEqual(["401 Incorrect API key provided: [redacted]", "next line", "partial"]);
  });
});
