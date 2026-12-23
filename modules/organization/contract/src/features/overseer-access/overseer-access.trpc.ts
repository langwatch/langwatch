/** Every `overseerAccess.*` procedure: where an organization stands, and asking for it. */
import { defineTrpcContract } from "@langwatch/module";

import { organizationApiScopeSchema } from "../../organization.trpc-schemas.ts";
import { overseerAccessStatusSchema, requestOverseerAccessInputSchema } from "./overseer-access.ts";

export const overseerAccessTrpc = defineTrpcContract("overseerAccess")
  .query("status")
  .withInput(organizationApiScopeSchema)
  .withOutput(overseerAccessStatusSchema)

  .mutation("request")
  .withInput(requestOverseerAccessInputSchema)
  .withOutput(overseerAccessStatusSchema)
  .build();
