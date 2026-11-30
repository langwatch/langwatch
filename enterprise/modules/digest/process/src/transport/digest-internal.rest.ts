// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * `/api/internal/digest/owner-tests`: an agent with the deployment's `DIGEST_AGENT_SECRET` mails the
 * configured owner their own test digests, and nothing else (ADR-005). Spec: digest.feature.
 */
import { anyAuthenticated } from "@langwatch/api/access";
import { defineRestRouter, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import {
  DigestApi,
  digestMyTestsSchema,
  digestNoInputSchema,
} from "@langwatch/enterprise-digest-contract";

const AGENT_BEARER_IS_THE_GATE =
  "the caller is the deployment's own agent, not a tenant: its shared bearer is the whole gate, " +
  "and the only recipient is the owner config names, so no RBAC grain applies";

export const digestInternalRest = defineRestRouter(DigestApi)
  .withNamespace("digest-internal")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("literal", { v1Twin: false })

  .post("/api/internal/digest/owner-tests", "sendDigestOwnerTests")
  // A test send writes no record: no DigestSend row, and its mail is tagged as a test.
  .keepsRecords()
  .withAudit("digest.ownerTests")
  .withCredential("internal_secret")
  .withAccess(anyAuthenticated({ reason: AGENT_BEARER_IS_THE_GATE }))
  .withInput(digestNoInputSchema)
  .withOutput(digestMyTestsSchema)
  .withDocs({
    hide: true,
    summary: "Mail the deployment's owner their own weekly digest tests",
    errors: [
      { status: 401, description: "No bearer, or not the deployment's DIGEST_AGENT_SECRET" },
      { status: 404, description: "No DIGEST_AGENT_SECRET is configured: the route is hidden" },
      { status: 429, description: "More than five calls this hour" },
      { status: 503, description: "No DIGEST_OWNER_EMAIL configured, or no account holds it" },
    ],
  })
  .handle(({ app }) => app.sendOwnerTests())
  .build();
