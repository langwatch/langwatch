import { LangWatchQLNotPermittedError } from "@langwatch/analytics-contract";
import type { Trigger, UpdateTriggerCommand } from "@langwatch/automation-contract";
import { Temporal } from "@langwatch/time";

import type { AutomationQueryRefusalNotice } from "../../../../channels/automation-query-refusal-notice.channel.ts";
import { MemoryAutomationContainmentClaimRepository } from "../../../../repositories/memory/memory.automation-containment-claim.repository.ts";
import { triggerRow } from "../../../../transport/__tests__/automation-rest-redaction.fixture.ts";
import { AutomationQueryRefusalService } from "../automation-query-refusal.service.ts";

export const OUTPUT_QUERY =
  "SELECT TraceId FROM traces WHERE positionCaseInsensitive(CapturedOutput, 'refund') > 0";

/** The validator's refusal of a statement that reads output the project may not see. */
export function outputHidden(): LangWatchQLNotPermittedError {
  return new LangWatchQLNotPermittedError([
    {
      code: "GATED_COLUMN",
      message: "Column 'CapturedOutput' is not available to you.",
      clause: "filter",
      hint: "Select another column.",
      missingGates: ["output"],
    },
  ]);
}

type SentMail = Parameters<AutomationQueryRefusalNotice["sendQueryRefusedEmail"]>[0];

/** The refusal service over a table of triggers, with the mail it sent. */
export function refusalRig({
  triggers,
  now,
  failsMail = false,
}: {
  triggers: readonly (Pick<Trigger, "id"> & Partial<Trigger>)[];
  now: () => number;
  failsMail?: boolean;
}) {
  const rows = new Map(
    triggers.map((trigger) => [
      trigger.id,
      triggerRow({ action: "SEND_EMAIL", query: OUTPUT_QUERY, ...trigger }),
    ]),
  );
  const mails: SentMail[] = [];
  const pauses: string[] = [];
  const refusals = AutomationQueryRefusalService.create({
    claims: MemoryAutomationContainmentClaimRepository.create(),
    clock: { now: () => Temporal.Instant.fromEpochMilliseconds(now()) },
    slackConnections: { updateConnectionClaim: async () => {} },
    triggers: {
      findById: async ({ triggerId }) => rows.get(triggerId) ?? null,
      update: async (command: UpdateTriggerCommand) => {
        const row = rows.get(command.id);
        if (!row) throw new Error(`no trigger ${command.id}`);
        const updated = {
          ...row,
          active: command.active ?? row.active,
          pausedReason: command.pausedReason ?? null,
          pausedAt: command.pausedAt ?? null,
        };
        rows.set(row.id, updated);
        return updated;
      },
    },
    notices: {
      notificationRecipients: async () => ["admin@example.com"],
      projectName: async () => "Support agent",
      automationUrl: async ({ triggerId }) => `https://app.test/automations/${triggerId}`,
      sendQueryRefusedEmail: async (mail) => {
        if (failsMail) throw new Error("the mailer is down");
        mails.push(mail);
      },
      onAutoPaused: (reason) => {
        pauses.push(reason);
      },
      error: () => {},
      warn: () => {},
      info: () => {},
    },
  });
  return { refusals, rows, mails, pauses };
}
