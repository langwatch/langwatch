/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import { signUpScreenedNotice } from "@langwatch/internal-slack";
import { describe, expect, it } from "vitest";

import { SlackSignupAnnouncementChannel } from "../slack.signup-announcement.channel.ts";

const origin = { environment: "app.langwatch.example", sentAt: 1_790_000_000_000 };

describe("SlackSignupAnnouncementChannel", () => {
  /** @scenario "Each screened sign-up is posted once, coloured by its verdict" */
  it("sends a coloured notice as one attachment, so Slack draws its bar", async () => {
    const sent: unknown[] = [];
    const channel = SlackSignupAnnouncementChannel.create({
      webhookUrl: "https://hooks.slack.example/T/B/x",
      createWebhook: () => ({
        send: async (body) => {
          sent.push(body);
          return { text: "ok" };
        },
      }),
    });
    const [allowed] = signUpScreenedNotice.fixtures;
    const message = signUpScreenedNotice.renderUnknown({ props: allowed?.props, origin });

    await channel.post(message);

    expect(sent).toEqual([
      {
        text: message.text,
        attachments: [{ color: "#2EB67D", blocks: message.blocks, fallback: message.text }],
      },
    ]);
  });
});
