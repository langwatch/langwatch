import { z } from "zod";

import { code, defineNotice } from "../notice.ts";

const usd = (amount: number) => `$${amount.toFixed(2)}`;

const LIFT_FLAG = "release_pii_financing_cap_lifted";

const ALERTS = {
  warning: {
    title: "PII redaction we pay for nears its cap",
    at: "Noticed at",
    note: `The Strict check still runs. At the cap it turns off for this organization until the 1st (UTC). To keep it running, turn on ${LIFT_FLAG} for the organization, or contact it about paying for the PII model.`,
  },
  cap: {
    title: "PII redaction we pay for stopped at its cap",
    at: "Stopped at",
    note: `The Strict check is off for this organization until the 1st (UTC): names and places are stored as they came, with the Essential redaction only. To start it again within a minute, turn on ${LIFT_FLAG} for the organization. Spans stored meanwhile carry langwatch.privacy.pii_incomplete; logs and metrics carry no mark, so use the time above.`,
  },
} as const;

/** What LangWatch pays for an organization's PII model nears its cap, or passed it and stopped. */
export const piiFinancingCapNotice = defineNotice({
  id: "pii-financing-cap",
  title: "PII redaction we pay for nears or passed its cap",
  sentWhen:
    "What LangWatch pays for one organization's PII model reaches 20 USD in a month, then the monthly cap, once each per organization and month; to the plan-limit channel.",
  schema: z.object({
    organizationId: z.string(),
    alert: z.enum(["warning", "cap"]),
    at: z.string().describe("The UTC minute, as 2026-12-25T16:30Z"),
    month: z.string().describe("The UTC month, as 2026-12"),
    spentUsd: z.number().describe("What the model cost LangWatch this month so far"),
    capUsd: z.number(),
    adminUrl: z.url(),
  }),
  compose: (props) => ({
    tone: "warning",
    title: ALERTS[props.alert].title,
    fields: [
      { label: "Organization id", value: code(props.organizationId) },
      { label: ALERTS[props.alert].at, value: props.at },
      { label: "Month", value: props.month },
      { label: "Our cost", value: usd(props.spentUsd) },
      { label: "Cap", value: usd(props.capUsd) },
    ],
    note: ALERTS[props.alert].note,
    actions: [{ label: "Open org in admin", url: props.adminUrl, primary: true }],
  }),
  fixtures: {
    "past the early alert": {
      organizationId: "organization_KAXYxPR8MU",
      alert: "warning",
      at: "2026-12-18T09:05Z",
      month: "2026-12",
      spentUsd: 20.13,
      capUsd: 30,
      adminUrl: "https://app.langwatch.ai/admin#/organizations/organization_KAXYxPR8MU",
    },
    "past the monthly cap": {
      organizationId: "organization_KAXYxPR8MU",
      alert: "cap",
      at: "2026-12-25T16:30Z",
      month: "2026-12",
      spentUsd: 30.42,
      capUsd: 30,
      adminUrl: "https://app.langwatch.ai/admin#/organizations/organization_KAXYxPR8MU",
    },
  },
});
