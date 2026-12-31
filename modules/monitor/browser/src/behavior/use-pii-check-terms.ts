/**
 * The terms PII checks run under in this organization, and an admin's yes to their price.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import type { MonitorPiiCheckTerms } from "@langwatch/monitor-contract";
import { nowInstant } from "@langwatch/time";

import { useMonitorHost } from "../model/monitor-host.ts";
import { engineBadgeOf, type PiiStatus } from "../model/online-evaluation-results-words.ts";
import { runsOlderPiiChecks } from "../model/pii-older-checks.ts";
import { nextTermsReadMs, piiChecksNothing, piiStatusOf } from "../model/pii-price-words.ts";
import { monitorApi } from "./monitor-api.ts";
import { type PiiModelAccess, usePiiModelAccess } from "./use-pii-redaction.ts";

/** Who data privacy lets accept the price: an organization's admins. */
const ACCEPT_PRICE_PERMISSION = "organization:manage";

type RunningMonitor = Parameters<typeof engineBadgeOf>[0] & { enabled: boolean };

export type PiiCheckTermsRead =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "error"; retry: () => void }>
  | Readonly<{ status: "ready"; terms: MonitorPiiCheckTerms }>;

export function usePiiCheckTerms({
  projectId,
  enabled,
}: {
  projectId: string | undefined;
  enabled: boolean;
}): PiiCheckTermsRead {
  const read = monitorApi.monitors.getPiiCheckTerms.useQuery(
    { projectId: projectId ?? "" },
    {
      enabled: enabled && !!projectId,
      refetchInterval: ({ state }) =>
        nextTermsReadMs({
          pausedUntil: state.data?.pausedUntil ?? null,
          now: nowInstant().epochMilliseconds,
        }),
    },
  );
  if (read.data) return { status: "ready", terms: read.data };
  if (!read.isError) return { status: "loading" };
  return { status: "error", retry: () => void read.refetch() };
}

/** The terms where one of the monitors runs PII detection and is on; undefined until read. */
export function usePiiStatusTerms({
  projectId,
  monitors,
}: {
  projectId: string | undefined;
  monitors: readonly RunningMonitor[] | undefined;
}): MonitorPiiCheckTerms | undefined {
  const runsPii = (monitors ?? []).some(
    (monitor) => monitor.enabled && engineBadgeOf(monitor)?.kind === "pii",
  );
  const read = usePiiCheckTerms({ projectId, enabled: runsPii });
  return read.status === "ready" ? read.terms : undefined;
}

/** What tells whether PII detection that is on checks nothing; nothing is read without any. */
export function usePiiChecksNothing({
  projectId,
  monitors,
}: Parameters<typeof usePiiStatusTerms>[0]): (
  monitor: Parameters<typeof piiChecksNothing>[0]["monitor"],
) => boolean {
  const terms = usePiiStatusTerms({ projectId, monitors });
  const read = usePiiModelAccess({ projectId: projectId ?? "", enabled: terms !== undefined });
  const access = read.status === "ready" ? read : undefined;
  return (monitor) => piiChecksNothing({ monitor, terms, access });
}

/**
 * What the simple check answers of PII detection being edited: all of it on a server without the
 * PII model, and else one older than its price that has no payer, which can then be saved.
 */
export function usePiiSimpleCheck({
  projectId,
  enabled,
  isOlder,
}: {
  projectId: string;
  enabled: boolean;
  isOlder: boolean;
}): Readonly<{
  /** Why the PII model cannot run, where the simple check does not answer instead. */
  piiUnavailable: Extract<PiiModelAccess, { status: "ready" }>["unavailable"];
  runsSimplePiiCheck: boolean;
}> {
  const read = usePiiModelAccess({ projectId, enabled });
  const access = read.status === "ready" ? read : undefined;
  const isUnpaid = access !== undefined && (!!access.unavailable || access.needsPayer);
  const asksTerms = enabled && isOlder && isUnpaid;
  const terms = usePiiCheckTerms({ projectId, enabled: asksTerms });
  const answersOlder = asksTerms && terms.status === "ready" && runsOlderPiiChecks(terms.terms);
  return {
    piiUnavailable: answersOlder ? undefined : access?.unavailable,
    runsSimplePiiCheck: answersOlder || access?.hasNoModel === true,
  };
}

/** What a list row says of PII detection: nothing of its price until the plan is read. */
export function usePiiRowStatus({
  projectId,
  monitors,
}: Parameters<typeof usePiiStatusTerms>[0]): (
  monitor: Parameters<typeof piiChecksNothing>[0]["monitor"],
) => Readonly<{ piiStatus: PiiStatus; checksNothing: boolean }> {
  const terms = usePiiStatusTerms({ projectId, monitors });
  const checksNothing = usePiiChecksNothing({ projectId, monitors });
  const access = usePiiModelAccess({ projectId: projectId ?? "", enabled: terms !== undefined });
  // An accepted price can be left without a payer too, so the plan is asked beside the terms.
  const payerStatusOf = (status: PiiStatus): PiiStatus => {
    if (access.status === "loading") return null;
    const unavailable = access.status === "ready" ? access.unavailable : undefined;
    if (unavailable?.upgrade) return "plan_required";
    return unavailable?.link ? "contact_required" : status;
  };
  return (monitor) => {
    const status = piiStatusOf({ ...monitor, terms });
    const isOnPii = monitor.enabled && engineBadgeOf(monitor)?.kind === "pii";
    const asksPayer = status === "price_unconfirmed" || (status === null && isOnPii);
    return {
      piiStatus: asksPayer ? payerStatusOf(status) : status,
      checksNothing: checksNothing(monitor),
    };
  };
}

/** Whether this member may accept the price for the organization. */
export function useMayAcceptPiiPrice(): boolean {
  return useMonitorHost().hasPermission(ACCEPT_PRICE_PERMISSION);
}

/** Accepts the price for the whole organization, then goes on; a refusal shows a notice. */
export function useAcceptPiiPrice({ projectId }: { projectId: string }) {
  const host = useMonitorHost();
  const mayAccept = useMayAcceptPiiPrice();
  const utils = monitorApi.useUtils();
  const mutation = monitorApi.monitors.acceptPiiChecksPrice.useMutation();
  return {
    mayAccept,
    isAccepting: mutation.isPending,
    accept: async ({
      onAccepted,
      onNotChargeable,
    }: {
      onAccepted: () => void;
      /** No bill can charge this organization, so asking again would be refused again. */
      onNotChargeable: () => void;
    }) => {
      try {
        await mutation.mutateAsync({ projectId });
      } catch (error) {
        host.failed({ error, fallbackTitle: "Couldn't accept the price" });
        if (readHandledError(error)?.code === "pii_financing_not_chargeable") onNotChargeable();
        return;
      }
      // Written first: a read that fails now must not leave the price as still to accept.
      utils.monitors.getPiiCheckTerms.setData(
        { projectId },
        (terms) => terms && { ...terms, kind: "charged" },
      );
      void utils.monitors.getPiiCheckTerms.invalidate();
      void utils.evaluations.availableEvaluators.invalidate({ projectId });
      onAccepted();
    },
  };
}
