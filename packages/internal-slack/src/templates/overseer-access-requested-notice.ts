import { z } from "zod";

import { defineNotice } from "../notice.ts";
import { organizationInOps } from "./ops-links.ts";

export const overseerAccessRequestedNotice = defineNotice({
  id: "overseer-access-requested",
  title: "Overseer access requested",
  sentWhen:
    "An organization admin asks for overseer access to its personal projects; once per organization.",
  schema: z.object({
    organizationId: z.string().min(1),
    organizationName: z.string(),
    requesterName: z.string().nullish(),
    requesterEmail: z.string().nullish(),
    reason: z.string().nullish(),
    appUrl: z.url(),
  }),
  compose: (props) => ({
    tone: "organization",
    title: "Overseer access requested",
    isPlain: true,
    summary: `${props.organizationName} wants its admins to be able to look inside personal projects. It stays off until we turn it on.`,
    fields: [
      { label: "Asked by", value: props.requesterName ?? "Unknown" },
      { label: "Email", value: props.requesterEmail ?? "Unknown" },
    ],
    note: props.reason ?? "No reason given.",
    actions: [organizationInOps({ appUrl: props.appUrl, organizationId: props.organizationId })],
  }),
  fixtures: {
    "a reason": {
      organizationId: "organization_acme",
      organizationName: "Acme Robotics",
      requesterName: "Morgan Ellis",
      requesterEmail: "morgan@acme.example",
      reason: "Our security review needs it.",
      appUrl: "https://app.langwatch.ai",
    },
  },
});
