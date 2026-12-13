// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type {
  CioBatchCall,
  NurturingSignal,
  NurturingSignalOf,
} from "@langwatch/enterprise-nurturing-contract";
import type { EvaluationOnlineEvaluationCappedEventData } from "@langwatch/evaluation-contract";
import { Temporal } from "@langwatch/time";

import type { PostHogEventInput } from "../channels/posthog.channel.ts";
import { postHogUuidFor } from "./nurturing-guided-onboarding-service.rules.ts";

type OnlineEvaluationCappedSignal = NurturingSignalOf<"online_evaluation_capped">;

/**
 * Evaluation's capped fact as the signal every member of the project's organization is told.
 * Keyed like the fact itself: once per monitor, UTC day, cap and monitor revision (ADR-241).
 */
export function onlineEvaluationCappedSignal({
  data,
  organizationId,
  memberUserIds,
}: Readonly<{
  data: EvaluationOnlineEvaluationCappedEventData;
  organizationId: string;
  memberUserIds: string[];
}>): OnlineEvaluationCappedSignal {
  return {
    kind: "online_evaluation_capped",
    sourceEventId: `${data.monitorId}:${data.day}:${data.capUsd}:${data.monitorRevision}`,
    tenantId: data.tenantId,
    occurredAt: data.occurredAt,
    organizationId,
    memberUserIds,
    projectId: data.projectId,
    monitorId: data.monitorId,
    day: data.day,
    capUsd: data.capUsd,
    spentUsd: data.spentUsd,
    resumesAt: data.resumesAt,
  };
}

function propertiesOf(signal: OnlineEvaluationCappedSignal): Record<string, unknown> {
  const { organizationId, projectId, monitorId, day, capUsd, spentUsd, resumesAt } = signal;
  return {
    organizationId,
    projectId,
    monitorId,
    day,
    capUsd,
    spentUsd,
    resumesAt: Temporal.Instant.fromEpochMilliseconds(resumesAt).toString(),
  };
}

/**
 * One Customer.io track per member; the source id keeps a replay from sending twice. The cap and
 * the spend stay out: every member is told, including those who may not see the project's costs.
 */
export function fireOnlineEvaluationCappedCustomerIo(
  signal: OnlineEvaluationCappedSignal,
): CioBatchCall[] {
  const { capUsd: _cap, spentUsd: _spent, ...properties } = propertiesOf(signal);
  return signal.memberUserIds.map((userId) => ({
    type: "track",
    userId,
    event: signal.kind,
    properties,
    messageId: `${signal.sourceEventId}:${userId}`,
  }));
}

/** One PostHog event per member, grouped under the organization; a redelivery keeps its uuid. */
export function fireOnlineEvaluationCappedPostHog(
  signal: OnlineEvaluationCappedSignal,
): PostHogEventInput[] {
  const properties = { ...propertiesOf(signal), $groups: { organization: signal.organizationId } };
  const timestamp = Temporal.Instant.fromEpochMilliseconds(signal.occurredAt);
  return signal.memberUserIds.map((userId) => ({
    userId,
    event: signal.kind,
    properties,
    uuid: postHogUuidFor(`online_evaluation_capped:${signal.sourceEventId}:${userId}`),
    timestamp,
  }));
}

export function isOnlineEvaluationCappedSignal(
  signal: NurturingSignal,
): signal is OnlineEvaluationCappedSignal {
  return signal.kind === "online_evaluation_capped";
}
