/**
 * `POST /api/v1/pii/redact`: PII in texts or chat messages replaced by numbered placeholders,
 * with the mapping that restores them. Restoring is the caller's: no route takes the mapping back.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import { defineRestRouter, MANAGEMENT_API_VERSION } from "@langwatch/api/rest";
import {
  DataPrivacyApi,
  piiRedactInputSchema,
  piiRedactOutputSchema,
} from "@langwatch/data-privacy-contract";

const PII_TAGS = ["PII Redaction"];

const REDACT_DESCRIPTION =
  "Replace the PII in texts, or in chat messages, with numbered placeholders such as [NAME_1] and [EMAIL_1], and get back the mapping that restores them. The same value gets the same placeholder everywhere in the request; send the mapping of an earlier call to keep its numbers. For messages, message text and tool call arguments are redacted, and roles, ids and every other field come back as sent. Runs on the LangWatch PII redaction model only, with no fallback to another detector. Needs a paid plan on Cloud, billed per character like Strict trace redaction. Texts over 8,000 characters are cut into pieces that run in parallel. LangWatch does not store the texts or the mapping. Restore by replacing each placeholder with its value from the mapping.";

export const dataPrivacyRest = defineRestRouter(DataPrivacyApi)
  .withNamespace("pii")
  .withVersion(MANAGEMENT_API_VERSION)
  .withAddressing("v1-only")

  .post("/redact", "redactPii")
  .spends()
  .keepsRecords()
  .withoutAudit("run, not a change")
  // The key an agent already sends its traces with may redact what it is about to send.
  .withPermission("traces:create")
  .withInput(piiRedactInputSchema)
  .withOutput(piiRedactOutputSchema)
  .withDocs({
    summary: "Redact PII",
    tags: PII_TAGS,
    description: REDACT_DESCRIPTION,
    errors: [
      {
        status: 400,
        description:
          "Over 1,000 texts or messages, or over 100,000 characters (pii_redaction_request_too_large), or a lone UTF-16 surrogate (pii_redaction_invalid_text)",
      },
      {
        status: 402,
        description:
          "The organization is on the Free plan; the API needs a paid plan (pii_redaction_paid_plan_required)",
      },
      {
        status: 403,
        description:
          "The PII redaction model is not available to this project (pii_redaction_model_not_available); error.meta.reason is not_enabled, not_accepted or not_licensed",
      },
      {
        status: 502,
        description:
          "The model's answer for a text could not be placed on it; not billed, and the same text fails again (pii_redaction_unplaceable_answer)",
      },
      {
        status: 503,
        description:
          "The model could not be reached or did not answer in time; the request is not billed and a retry may pass (pii_redaction_model_unavailable)",
      },
    ],
  })
  .handle(({ app, input, scope }) => app.redactPii({ ...input, projectId: scope.id }))

  .build();
