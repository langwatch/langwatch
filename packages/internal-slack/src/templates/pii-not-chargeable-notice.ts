import { z } from "zod";

import { code, defineNotice } from "../notice.ts";

/** An admin accepted paying for the PII model and no bill could charge it; someone contacts them. */
export const piiNotChargeableNotice = defineNotice({
  id: "pii-not-chargeable",
  title: "Wants to pay for PII redaction, but cannot be charged",
  sentWhen:
    "An organization admin accepts the PII price on a plan whose bill cannot charge it, at most once a day per organization; to the plan-limit channel.",
  schema: z.object({
    organizationId: z.string(),
    planName: z.string(),
    adminUrl: z.url(),
  }),
  compose: (props) => ({
    tone: "warning",
    title: "Wants to pay for PII redaction, but cannot be charged",
    fields: [
      { label: "Organization id", value: code(props.organizationId) },
      { label: "Plan", value: props.planName },
    ],
    note: "The acceptance was refused and nothing was changed. LangWatch keeps paying, up to the monthly cap. Contact the organization to put the PII price on its bill; the page told its admin we would.",
    actions: [{ label: "Open org in admin", url: props.adminUrl, primary: true }],
  }),
  fixtures: {
    "a plan with no PII price": {
      organizationId: "organization_KAXYxPR8MU",
      planName: "Enterprise",
      adminUrl: "https://app.langwatch.ai/admin#/organizations/organization_KAXYxPR8MU",
    },
  },
});
