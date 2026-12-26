import { beforeEach, describe, expect, it, vi } from "vitest";

import { TestMailer } from "../../__tests__/mailer.test-double.ts";
import { sendEmail } from "../../email-sender.ts";
import { sendAutomationQueryRefusedEmail } from "../automation-query-refused-email.tsx";

vi.mock("../../email-sender.ts", () => ({ sendEmail: vi.fn() }));

const props = {
  automationName: "Refund promises",
  projectName: "Support agent",
  withheld: "trace output",
  stoppedAt: "24 December 2026 at 09:00 UTC",
  actionUrl:
    "https://app.langwatch.ai/support-agent/automations?drawer.open=automation&drawer.automationId=tr_1",
};

describe("automationQueryRefusedEmail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("says why it was paused, from when, and how to switch it back on", async () => {
    await sendAutomationQueryRefusedEmail({
      ...props,
      mailer: new TestMailer(),
      to: ["one@acme.com", "two@acme.com"],
    });

    const sent = vi.mocked(sendEmail).mock.calls.map(([call]) => call.content);
    expect(sent.map(({ to }) => to)).toEqual(["one@acme.com", "two@acme.com"]);
    expect(sent[0]?.subject).toBe("Automation paused: Refund promises");
    const html = sent[0]?.html ?? "";
    expect(html).toContain("reads trace output, which your privacy settings hide from automations");
    expect(html).toContain("It stopped on 24 December 2026 at 09:00 UTC");
    expect(html).toContain("then switch the automation back on");
    expect(html).toContain("drawer.automationId=tr_1");
  });
});
