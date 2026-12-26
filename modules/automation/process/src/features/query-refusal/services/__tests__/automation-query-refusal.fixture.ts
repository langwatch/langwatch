import { LangWatchQLNotPermittedError } from "@langwatch/analytics-contract";
import type { Trigger } from "@langwatch/automation-contract";
import { Temporal } from "@langwatch/time";

import type { AutomationQueryRefusalNotice } from "../../../../channels/automation-query-refusal-notice.channel.ts";
import { MemoryAutomationStore } from "../../../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerQueryRefusalRepository } from "../../../../repositories/memory/memory.trigger-query-refusal.repository.ts";
import { AutomationSlackClaimService } from "../../../../services/automation-slack-claim.service.ts";
import { triggerRow } from "../../../../transport/__tests__/automation-rest-redaction.fixture.ts";
import type { AutomationSlackConnectionService } from "../../../slack/services/automation-slack-connection.service.ts";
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

export type SlackClaimMove = Parameters<
  AutomationSlackConnectionService["updateConnectionClaim"]
>[0];
type SentMail = Parameters<AutomationQueryRefusalNotice["sendQueryRefusedEmail"]>[0];

/** The refusal service over a table of triggers, with the mail it sent. */
export function refusalRig({
  triggers,
  now,
  failsMail = false,
  slackClaim = async () => {},
  onChecked = () => {},
}: {
  triggers: readonly (Pick<Trigger, "id"> & Partial<Trigger>)[];
  now: () => number;
  failsMail?: boolean;
  /** Moves the Slack claim of an automation, as the connections do. */
  slackClaim?: (claim: SlackClaimMove) => Promise<void>;
  /** Runs between the check of a refused automation and its pause, as another writer's save may. */
  onChecked?: (rows: Map<string, Trigger>) => void;
}) {
  const store = MemoryAutomationStore.create();
  const rows = store.triggers;
  for (const trigger of triggers) {
    rows.set(trigger.id, triggerRow({ action: "SEND_EMAIL", query: OUTPUT_QUERY, ...trigger }));
  }
  const stored = MemoryTriggerQueryRefusalRepository.create(store);
  const storedTriggers = {
    findById: async ({ triggerId }: { triggerId: string }) => rows.get(triggerId) ?? null,
  };
  const mails: SentMail[] = [];
  const pauses: string[] = [];
  const refusals = AutomationQueryRefusalService.create({
    queryRefusals: {
      keepFirst: async (refusal) => {
        const first = await stored.keepFirst(refusal);
        onChecked(rows);
        return first;
      },
      pause: (refusal) => stored.pause(refusal),
      clear: (refusal) => stored.clear(refusal),
    },
    clock: { now: () => Temporal.Instant.fromEpochMilliseconds(now()) },
    triggers: storedTriggers,
    slackClaims: AutomationSlackClaimService.create({
      slackConnections: { updateConnectionClaim: slackClaim },
      triggers: storedTriggers,
    }),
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
