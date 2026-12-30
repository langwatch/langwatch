/**
 * @vitest-environment node
 *
 * The in-memory sign-up card channel keeps Slack's contract (ADR-228): a thread line lands under
 * its card and answers where it sits, and a line for a card gone from Slack is refused.
 */
import { signUpCardNotice } from "@langwatch/internal-slack";
import { describe, expect, it } from "vitest";

import { MemorySignUpCardChannel } from "../memory.sign-up-card.channel.ts";

const message = signUpCardNotice.render({
  props: {
    verdict: "allowed",
    email: "jordan@acme.example",
    doors: ["email"],
    decidedBy: { kind: "none" },
    company: null,
    aliasTries: 0,
    userId: null,
    appUrl: "https://app.langwatch.ai",
  },
  origin: { environment: "app.langwatch.ai", sentAt: 0 },
});

describe("MemorySignUpCardChannel", () => {
  describe("when a thread line is posted", () => {
    it("lands under its card and answers where it sits", async () => {
      const channel = MemorySignUpCardChannel.create();
      const [ref] = await channel.post({ message, messageKey: "k" });
      const [line] = await channel.postLine({ ref: ref!, lineKey: "l1", text: "Allowed" });
      expect(line).toMatchObject({ channel: ref!.channel });
      expect(channel.posted[0]!.lines).toMatchObject([{ key: "l1", ts: line!.ts }]);
    });

    it("refuses a line whose card is gone from Slack", async () => {
      const channel = MemorySignUpCardChannel.create();
      const [ref] = await channel.post({ message, messageKey: "k" });
      channel.deleteMessage({ ts: ref!.ts });
      await expect(
        channel.postLine({ ref: ref!, lineKey: "l1", text: "Allowed" }),
      ).rejects.toMatchObject({ code: "thread_not_found" });
    });
  });
});
