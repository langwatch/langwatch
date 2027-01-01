import { EnterpriseLock } from "@langwatch/browser-host/enterprise-lock";
import { Text, VStack } from "@langwatch/design-system/primitives";

import {
  NAMES_NEED_LICENSE_NOTE,
  PII_REDACTION_MODEL_NAME,
  type PiiRedactionModelOffer,
  RULE_BASED_LIMIT,
  STRICT_RULE_BASED_NOTES,
} from "../../model/pii-redaction-level-offer.ts";

type RuleBasedOffer = Extract<NonNullable<PiiRedactionModelOffer>, { kind: "rule-based" }>;

/** Self-hosted Strict without the model: the reason, and for a missing licence, the lock. */
export function StrictRuleBasedNote({ offer }: { offer: RuleBasedOffer }) {
  const isLocked = offer.note === "licence" && offer.namesLocked;
  const note = (
    <Text fontSize="xs" color="fg.muted">
      {isLocked && `${NAMES_NEED_LICENSE_NOTE} `}
      {STRICT_RULE_BASED_NOTES[offer.note]}
    </Text>
  );
  if (offer.note !== "licence") return note;
  return (
    <VStack align="start" gap={1} data-testid="pii-redaction-model-licence-advert">
      {note}
      <EnterpriseLock
        variant="line"
        feature={`The ${PII_REDACTION_MODEL_NAME}`}
        description=""
        canManage={offer.activate}
      />
    </VStack>
  );
}

/** The same lock for a Custom rule that ticks names, which no model reads. */
export function CustomNamesLicenseNote({ activate }: { activate: boolean }) {
  return (
    <VStack align="start" gap={1} data-testid="pii-names-licence-advert">
      <Text fontSize="xs" color="fg.muted">
        {NAMES_NEED_LICENSE_NOTE} {RULE_BASED_LIMIT}
      </Text>
      <EnterpriseLock
        variant="line"
        feature="Hiding names and places"
        description=""
        canManage={activate}
      />
    </VStack>
  );
}
