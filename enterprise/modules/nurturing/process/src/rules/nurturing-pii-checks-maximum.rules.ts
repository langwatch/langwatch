// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { PiiChecksMaximumNoticedEventData } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type {
  CioBatchCall,
  NurturingSignal,
  NurturingSignalOf,
} from "@langwatch/enterprise-nurturing-contract";
import { Temporal } from "@langwatch/time";

import type { PostHogEventInput } from "../channels/posthog.channel.ts";
import { postHogUuidFor } from "./nurturing-guided-onboarding-service.rules.ts";

type PiiChecksMaximumSignal = NurturingSignalOf<"pii_checks_maximum_noticed">;

const NANO_USD_PER_USD = 1_000_000_000;

/**
 * Data privacy's fact as the signal every admin of the organization is told, once per UTC month,
 * alert, maximum and payer, however often it is recorded.
 */
export function piiChecksMaximumSignal({
  data,
  adminUserIds,
}: Readonly<{
  data: PiiChecksMaximumNoticedEventData;
  adminUserIds: string[];
}>): PiiChecksMaximumSignal {
  const { organizationId, month, alert, usedNanoUsd, maximumNanoUsd, charged } = data;
  return {
    kind: "pii_checks_maximum_noticed",
    sourceEventId: `${organizationId}:${month}:${alert}:${maximumNanoUsd}:${charged ? "charged" : "free"}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    organizationId,
    adminUserIds,
    alert,
    month,
    usedUsd: usedNanoUsd / NANO_USD_PER_USD,
    maximumUsd: maximumNanoUsd / NANO_USD_PER_USD,
    charged,
    guardrails: data.guardrails,
    resumesAt: data.resumesAt,
  };
}

function propertiesOf(signal: PiiChecksMaximumSignal): Record<string, unknown> {
  const { organizationId, alert, month, usedUsd, maximumUsd, charged, guardrails } = signal;
  return {
    organizationId,
    alert,
    month,
    usedUsd,
    maximumUsd,
    charged,
    guardrails,
    resumesAt: Temporal.Instant.fromEpochMilliseconds(signal.resumesAt).toString(),
  };
}

/** One Customer.io track per admin; the source id keeps a replay from sending twice. */
export function firePiiChecksMaximumCustomerIo(signal: PiiChecksMaximumSignal): CioBatchCall[] {
  const properties = propertiesOf(signal);
  return signal.adminUserIds.map((userId) => ({
    type: "track",
    userId,
    event: signal.kind,
    properties,
    messageId: `${signal.sourceEventId}:${userId}`,
  }));
}

/** One PostHog event per admin, grouped under the organization; a redelivery keeps its uuid. */
export function firePiiChecksMaximumPostHog(signal: PiiChecksMaximumSignal): PostHogEventInput[] {
  const properties = { ...propertiesOf(signal), $groups: { organization: signal.organizationId } };
  const timestamp = Temporal.Instant.fromEpochMilliseconds(signal.occurredAt);
  return signal.adminUserIds.map((userId) => ({
    userId,
    event: signal.kind,
    properties,
    uuid: postHogUuidFor(`${signal.kind}:${signal.sourceEventId}:${userId}`),
    timestamp,
  }));
}

export function isPiiChecksMaximumSignal(
  signal: NurturingSignal,
): signal is PiiChecksMaximumSignal {
  return signal.kind === "pii_checks_maximum_noticed";
}
