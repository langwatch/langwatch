/**
 * What the project's policy drops is gone before a log record is prepared for storage.
 * Spec: modules/log/specs/log-processing.feature
 */
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { CanonicalLogService, type LogRedaction } from "../canonical-log.service.ts";

const PROMPT = "made-up prompt";

const request = {
  resourceLogs: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "claude-code" } }] },
      scopeLogs: [
        {
          scope: { name: "com.anthropic.claude_code.events" },
          logRecords: [
            {
              timeUnixNano: "1700000000123456789",
              body: { stringValue: "claude_code.user_prompt" },
              attributes: [
                { key: "event.name", value: { stringValue: "user_prompt" } },
                { key: "prompt", value: { stringValue: PROMPT } },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** A policy that drops the `prompt` attribute, noting the order it was asked in. */
function droppingPrompt(calls: string[]): LogRedaction {
  return createApiFixture<LogRedaction>({
    dropLogContent: async ({ resourceLogs }) => {
      calls.push("drop");
      for (const resourceLog of resourceLogs as typeof request.resourceLogs) {
        for (const { logRecords } of resourceLog.scopeLogs) {
          for (const record of logRecords) {
            record.attributes = record.attributes.filter(({ key }) => key !== "prompt");
          }
        }
      }
    },
    redactLog: async () => {
      calls.push("redact");
    },
  });
}

function prepare(redaction: LogRedaction) {
  return CanonicalLogService.create({ redaction }).prepareCanonicalLogRecords({
    tenantId: "project_test",
    organizationId: "organization_test",
    request,
    piiRedactionLevel: "STRICT",
    acceptedAt: 1_700_000_000_500,
  });
}

describe("given a project whose policy drops a log record's prompt", () => {
  /** @scenario "Dropped content is in no copy of a stored log record" */
  it("prepares a record with no copy of it, and leaves the sender's request alone", async () => {
    const calls: string[] = [];
    const prepared = await prepare(droppingPrompt(calls));

    expect(prepared.accepted).toHaveLength(1);
    expect(JSON.stringify(prepared.accepted)).not.toContain(PROMPT);
    expect(prepared.accepted[0]?.record.attributeKeys).toEqual(["event.name"]);
    expect(calls).toEqual(["drop", "redact"]);
    expect(JSON.stringify(request)).toContain(PROMPT);
  });
});

describe("given a project whose policy cannot be read", () => {
  /** @scenario "A log request whose drop rules cannot be read is refused whole" */
  it("fails the preparation instead of counting the record as rejected", async () => {
    await expect(
      prepare(
        createApiFixture<LogRedaction>({
          dropLogContent: async () => {
            throw Object.assign(new Error("policy store down"), { code: "policy_unreadable" });
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "policy_unreadable" });
  });
});
