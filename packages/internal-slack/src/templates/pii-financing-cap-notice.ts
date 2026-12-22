import { z } from "zod";

import { code, defineNotice } from "../notice.ts";

const usd = (amount: number) => `$${amount.toFixed(2)}`;

/** LangWatch stopped paying for an organization's PII model this month; someone contacts it. */
export const piiFinancingCapNotice = defineNotice({
  id: "pii-financing-cap",
  title: "PII redaction we pay for passed its cap",
  sentWhen:
    "What LangWatch pays for one organization's PII model passes the monthly cap, once per organization and month; to the plan-limit channel.",
  schema: z.object({
    organizationId: z.string(),
    month: z.string().describe("The UTC month, as 2026-12"),
    spentUsd: z.number().describe("What the model cost LangWatch this month so far"),
    capUsd: z.number(),
    adminUrl: z.url(),
  }),
  compose: (props) => ({
    tone: "warning",
    title: "PII redaction we pay for passed its cap",
    fields: [
      { label: "Organization id", value: code(props.organizationId) },
      { label: "Month", value: props.month },
      { label: "Our cost", value: usd(props.spentUsd) },
      { label: "Cap", value: usd(props.capUsd) },
    ],
    note: "Its Strict traces use the rule-based check until the 1st (UTC). Contact the organization about paying for the PII model.",
    actions: [{ label: "Open org in admin", url: props.adminUrl, primary: true }],
  }),
  fixtures: {
    "past the monthly cap": {
      organizationId: "organization_KAXYxPR8MU",
      month: "2026-12",
      spentUsd: 30.42,
      capUsd: 30,
      adminUrl: "https://app.langwatch.ai/admin#/organizations/organization_KAXYxPR8MU",
    },
  },
});
