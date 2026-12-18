import { describe, expect, it } from "vitest";

import { TEST_FIRE_NOTICE, deriveDailyCeilingNotice } from "../banner.ts";
import { renderTriggerEmail } from "../render-email.ts";
import { renderTriggerSlack } from "../render-slack.ts";
import { makeContext } from "./fixtures.ts";

/** @see modules/automation/specs/trigger-follow-up-lifecycle.feature */
const pastCeiling = () =>
  makeContext({
    digest: {
      count: 4,
      unlisted: 3,
      tracesUrl: "https://app.langwatch.ai/acme/traces",
      windowStart: null,
      windowEnd: null,
    },
  });

describe("the daily ceiling notice", () => {
  /** @scenario "The rendered digest carries the ceiling notice ahead of the template" */
  it("puts the notice with its count and link ahead of a custom Slack text", async () => {
    const slack = await renderTriggerSlack({
      templateType: "string",
      template: "Custom body",
      context: pastCeiling(),
    });

    expect(slack.payload).toEqual({
      text: expect.stringMatching(
        /^\*This automation reached its daily limit.*3 more matches.*\* <https:\/\/app\.langwatch\.ai\/acme\/traces\|See them in the traces>\n\nCustom body$/s,
      ),
    });
  });

  it("puts a notice section first in Block Kit, after the test fire banner", async () => {
    const slack = await renderTriggerSlack({
      templateType: "block_kit",
      template: '[{"type":"section","text":{"type":"mrkdwn","text":"Custom"}}]',
      context: pastCeiling(),
      testFire: true,
    });

    if (!("blocks" in slack.payload)) throw new Error("expected blocks");
    const [testFire, notice, custom] = slack.payload.blocks.map((block) => JSON.stringify(block));
    expect(testFire).toContain(TEST_FIRE_NOTICE);
    expect(notice).toContain("3 more matches today are counted but not listed");
    expect(custom).toContain('"text":"Custom"');
  });

  it("puts the notice ahead of the email body, so no template can drop it", async () => {
    const email = await renderTriggerEmail({
      subjectTemplate: "Subject",
      bodyTemplate: "Custom body",
      context: pastCeiling(),
    });

    const notice = email.html.indexOf("3 more matches today are counted but not listed");
    expect(notice).toBeGreaterThan(-1);
    expect(notice).toBeLessThan(email.html.indexOf("Custom body"));
  });

  /** @scenario "The email ceiling notice links to the traces page" */
  it("renders the traces link of the email notice as an anchor", async () => {
    const email = await renderTriggerEmail({
      subjectTemplate: "Subject",
      bodyTemplate: "Custom body",
      context: pastCeiling(),
    });

    expect(email.html).toContain('<a href="https://app.langwatch.ai/acme/traces"');
  });

  /** @scenario "A Block Kit digest with banners stays within Slack's 50 blocks" */
  it("drops template blocks past Slack's 50, keeping both banners first", async () => {
    const section = { type: "section", text: { type: "mrkdwn", text: "Row" } };
    const slack = await renderTriggerSlack({
      templateType: "block_kit",
      template: JSON.stringify(Array.from({ length: 50 }, () => section)),
      context: pastCeiling(),
      testFire: true,
    });

    if (!("blocks" in slack.payload)) throw new Error("expected blocks");
    expect(slack.payload.blocks).toHaveLength(50);
    expect(JSON.stringify(slack.payload.blocks[0])).toContain(TEST_FIRE_NOTICE);
    expect(JSON.stringify(slack.payload.blocks[1])).toContain("3 more matches");
  });

  it("carries no notice when nothing is unlisted", async () => {
    const slack = await renderTriggerSlack({
      templateType: "string",
      template: "Custom body",
      context: makeContext(),
    });

    expect(slack.payload).toEqual({ text: "Custom body" });
    expect(deriveDailyCeilingNotice({ trigger: { id: "graph" } })).toBeNull();
  });
});
