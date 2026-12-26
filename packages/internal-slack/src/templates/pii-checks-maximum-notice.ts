import { z } from "zod";

import { code, defineNotice } from "../notice.ts";

const usd = (amount: number) => `$${amount.toFixed(2)}`;

const RAISE = "To raise the maximum, run the staff function privacy.set_pii_check_terms.";

const ALERTS = {
  warning: {
    title: "PII checks near their monthly maximum",
    note: `Checks still run. At the maximum, evaluators, guardrails and /v1/pii pause until the 1st (UTC). ${RAISE}`,
    guardrails: "Yes: at the maximum, texts pass unchecked",
  },
  maximum: {
    title: "PII checks paused at their monthly maximum",
    note: `Evaluators, guardrails and /v1/pii are paused until the 1st (UTC). ${RAISE}`,
    guardrails: "Yes: texts now pass unchecked",
  },
} as const;

/** An organization's PII checks near their monthly maximum, or reached it and paused. */
export const piiChecksMaximumNotice = defineNotice({
  id: "pii-checks-maximum",
  title: "PII checks near or at their monthly maximum",
  sentWhen:
    "One organization's PII evaluators, guardrails and /v1/pii calls reach 80 percent of their monthly maximum, then the maximum, once each per organization, month and maximum; to the plan-limit channel.",
  schema: z.object({
    organizationId: z.string(),
    alert: z.enum(["warning", "maximum"]),
    at: z.string().describe("The UTC minute, as 2026-12-25T16:30Z"),
    month: z.string().describe("The UTC month, as 2026-12"),
    usedUsd: z.number().describe("This month's checks at list price"),
    maximumUsd: z.number(),
    guardrails: z.boolean().describe("Whether a PII guardrail ran this month"),
    adminUrl: z.url(),
  }),
  compose: (props) => ({
    tone: "warning",
    title: ALERTS[props.alert].title,
    fields: [
      { label: "Organization id", value: code(props.organizationId) },
      { label: "Noticed at", value: props.at },
      { label: "Month", value: props.month },
      { label: "Used", value: usd(props.usedUsd) },
      { label: "Maximum", value: usd(props.maximumUsd) },
      { label: "Uses guardrails", value: props.guardrails ? ALERTS[props.alert].guardrails : "No" },
    ],
    note: ALERTS[props.alert].note,
    actions: [{ label: "Open org in admin", url: props.adminUrl, primary: true }],
  }),
  fixtures: {
    "at 80 percent, with a guardrail": {
      organizationId: "organization_KAXYxPR8MU",
      alert: "warning",
      at: "2026-12-18T09:05Z",
      month: "2026-12",
      usedUsd: 80.13,
      maximumUsd: 100,
      guardrails: true,
      adminUrl: "https://app.langwatch.ai/admin#/organizations/organization_KAXYxPR8MU",
    },
    "at the maximum": {
      organizationId: "organization_KAXYxPR8MU",
      alert: "maximum",
      at: "2026-12-25T16:30Z",
      month: "2026-12",
      usedUsd: 100.02,
      maximumUsd: 100,
      guardrails: false,
      adminUrl: "https://app.langwatch.ai/admin#/organizations/organization_KAXYxPR8MU",
    },
  },
});
