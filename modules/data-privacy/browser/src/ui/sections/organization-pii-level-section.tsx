/**
 * The organization's Essential or Strict picker over its own rule, saved with the drawer's
 * setForScope. Spec: modules/data-privacy/specs/pii-redaction-level-picker.feature
 */

import {
  type DataPrivacySnapshot,
  hidesNames,
  type PiiLevel,
} from "@langwatch/data-privacy-contract";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { Text } from "@langwatch/design-system/primitives";
import { addCreditsFromDataPrivacyAddress } from "@langwatch/enterprise-billing-client";
import { useEffect, useEffectEvent, useState } from "react";

import { type InFlight, useInFlight } from "../../behavior/use-in-flight.ts";
import type { PiiFinancingConsent } from "../../behavior/use-pii-financing-consent.ts";
import type { AcceptPiiRedactionModel } from "../../behavior/use-pii-redaction-model-acceptance.ts";
import { usePrivacyRuleWrites } from "../../behavior/use-privacy-rule-writes.ts";
import type { DataPrivacyHostApi } from "../../model/data-privacy-host.ts";
import { namesBackNote } from "../../model/names-stop-hidden.ts";
import {
  awaitsAcceptance,
  levelChangeStep,
  type ModelAcceptance,
  organizationPiiLevel,
  organizationRule,
  type OrganizationPiiLevel,
  otherPiiLevelLabel,
  type PiiLevelStep,
  type PiiRedactionModel,
  piiLevelStepDialog,
  showsStrictRule,
  switchToModelStep,
  withOrganizationPiiLevel,
} from "../../model/pii-redaction-level-offer.ts";
import {
  freeAllowanceDialogNoteOf,
  freeAllowanceViewOf,
} from "../../model/pii-strict-free-allowance.ts";
import type { PrivacyAnchor } from "../../model/privacy-anchor.ts";
import {
  CREDITS_CHECKOUT_CANCELLED,
  CREDITS_RAN_OUT,
  CREDITS_UNREADABLE,
  type PrivacyStrictCredits,
  STRICT_ON_FROM_CREDITS,
  strictCreditsChip,
} from "../../model/strict-credits.ts";
import { OrganizationPiiLevelPicker } from "../blocks/organization-pii-level-picker.tsx";
import { StrictFreeAllowanceUsedBanner } from "../elements/strict-free-allowance-used-banner.tsx";

/** Saves the organization level shown at once; a failure takes the pick back and says so. */
async function saveOrganizationLevel({
  level,
  successTitle,
  write,
  show,
  drop,
  onSaved,
  tellRefused,
  host,
}: {
  level: OrganizationPiiLevel;
  successTitle: string | undefined;
  write: () => Promise<unknown>;
  show: () => void;
  drop: () => void;
  onSaved: () => void;
  /** Tells an acceptance no bill can charge in its own words; false for any other failure. */
  tellRefused: (error: unknown) => boolean;
  host: DataPrivacyHostApi;
}): Promise<void> {
  show();
  try {
    await write();
    onSaved();
    host.succeeded({
      title: successTitle ?? `Organization on ${level === "strict" ? "Strict" : "Essential"}`,
    });
  } catch (error) {
    drop();
    if (tellRefused(error)) return;
    host.failed({ error, fallbackTitle: "Couldn't change the organization's PII level" });
  }
}

/** Checkout cancelled, Strict at $0 on the basic check, or a balance billing could not read. */
function StrictCreditsNotices({
  cancelled,
  ranOut,
  unreadable,
  onAddCredits,
  onReadAgain,
}: {
  cancelled: boolean;
  ranOut: boolean;
  unreadable: boolean;
  onAddCredits: () => void;
  onReadAgain: () => void;
}) {
  return (
    <>
      {unreadable && (
        <Banner
          status="error"
          data-testid="strict-credits-unreadable"
          action={<BannerAction onClick={onReadAgain}>Try again</BannerAction>}
        >
          {CREDITS_UNREADABLE}
        </Banner>
      )}
      {cancelled && (
        <Banner status="info" data-testid="strict-credits-cancelled">
          {CREDITS_CHECKOUT_CANCELLED}
        </Banner>
      )}
      {ranOut && (
        <Banner
          status="warning"
          data-testid="strict-credits-ran-out"
          action={<BannerAction onClick={onAddCredits}>Add credits</BannerAction>}
        >
          {CREDITS_RAN_OUT}
        </Banner>
      )}
    </>
  );
}

/** Strict is on, accepted, and nobody pays: it runs the basic check until credits land. */
function strictCreditsRanOut({
  stored,
  credits,
  acceptance,
}: {
  stored: OrganizationPiiLevel | null;
  credits: PrivacyStrictCredits;
  acceptance: ModelAcceptance;
}): boolean {
  return stored === "strict" && credits.kind === "empty" && !awaitsAcceptance(acceptance);
}

/** The key checkout answers on when credits were bought from the Turn on Strict dialog. */
const CREDITS_QUERY_KEY = "credits";

/** The key checkout also names the paid session on; only Plan & billing reads it. */
const CREDITS_SESSION_KEY = "session_id";

/** A pick shown before its save lands, for the organization it was made for. */
type Pick = {
  organizationId: string;
  level: OrganizationPiiLevel;
  over: OrganizationPiiLevel | null;
};

/** What the price prompt is open for, and for which organization: a level picked, or the switch. */
type Asking = { organizationId: string } & (
  | { kind: "level"; level: OrganizationPiiLevel; afterPayment?: boolean }
  | { kind: "switch" }
);

/**
 * Confirming the price: a switch only records the acceptance; a Strict pick that still needs one
 * records it first and saves only once it is kept.
 */
async function confirmChoice({
  choice,
  acceptance,
  accept,
  save,
  host,
  successTitle,
}: {
  choice: Asking;
  acceptance: ModelAcceptance;
  accept: () => Promise<boolean>;
  save: (level: OrganizationPiiLevel, successTitle?: string) => Promise<void>;
  host: DataPrivacyHostApi;
  successTitle?: string;
}): Promise<void> {
  if (choice.kind === "switch") {
    if (await accept()) host.succeeded({ title: "Strict now runs the PII Redaction Model" });
    return;
  }
  if (choice.level === "strict" && acceptance === "can-accept" && !(await accept())) return;
  await save(choice.level, successTitle);
}

/**
 * A pick shown at once, until the stored level moves (a save landed, or a rule changed it). Only
 * the organization it was made for shows it, so a save finishing after the page moved on never
 * shows on the next one.
 */
function useOptimisticPick({
  organizationId,
  stored,
}: {
  organizationId: string | undefined;
  stored: string | undefined;
}) {
  const [picked, setPicked] = useState<Pick | null>(null);
  const [seen, setSeen] = useState(stored);
  if (seen !== stored) {
    setSeen(stored);
    setPicked(null);
  }
  return {
    picked: picked?.organizationId === organizationId ? picked : null,
    show: (pick: Pick) => setPicked(pick),
    /** Drops a failed save's pick, unless a pick for another organization replaced it. */
    drop: (forOrganization: string) =>
      setPicked((current) => (current?.organizationId === forOrganization ? null : current)),
  };
}

/**
 * The prompt's confirm: a wait reads the price again, an unread balance reads it again, and
 * anything else closes the prompt and adds credits or runs the choice.
 */
function confirmAsked({
  step,
  asking,
  readPrice,
  readCreditsAgain,
  close,
  addCredits,
  run,
}: {
  step: PiiLevelStep | null;
  asking: Asking | null;
  readPrice: () => void;
  readCreditsAgain: () => void;
  close: () => void;
  addCredits: () => void;
  run: (choice: Asking) => void;
}): void {
  if (step?.kind === "wait") return readPrice();
  const confirmation = piiLevelStepDialog(step);
  if (confirmation?.checksCredits) return readCreditsAgain();
  close();
  if (!asking) return;
  if (confirmation?.addsCredits) return addCredits();
  run(asking);
}

/** Strict asked again on the way back from a paid checkout. */
function strictAfterPayment(organizationId: string): Asking {
  return { organizationId, kind: "level", level: "strict", afterPayment: true };
}

/** A Strict turned on after payment and paid from credits says so; anything else, the default. */
function successTitleOf({
  choice,
  credits,
}: {
  choice: Asking;
  credits: PrivacyStrictCredits;
}): string | undefined {
  const afterPayment = choice.kind === "level" && choice.afterPayment === true;
  return afterPayment && credits.kind === "credits" ? STRICT_ON_FROM_CREDITS : undefined;
}

/** What the prompt does next for a choice: a level change's step, or the switch's. */
function stepOfChoice({
  choice,
  from,
  model,
  acceptance,
  credits,
  leavingNote,
}: {
  choice: Asking;
  from: PiiLevel;
  model: PiiRedactionModel;
  acceptance: ModelAcceptance;
  credits: PrivacyStrictCredits;
  leavingNote: string | null;
}): PiiLevelStep {
  if (choice.kind === "switch") return switchToModelStep(model);
  return levelChangeStep({
    from,
    to: choice.level,
    model,
    acceptance,
    credits,
    leavingNote,
    afterPayment: choice.afterPayment === true,
  });
}

/**
 * Back from a paid checkout started in the Turn on Strict dialog: the dialog asks again once the
 * page is ready, and the address forgets it. The address alone never accepts or saves anything.
 */
function useStrictAfterPayment({
  host,
  ready,
  askAgain,
}: {
  host: DataPrivacyHostApi;
  ready: boolean;
  askAgain: () => void;
}) {
  const paid = host.route().query[CREDITS_QUERY_KEY] === "paid";
  const run = useEffectEvent(() => {
    host.setQuery(
      { ...host.route().query, [CREDITS_QUERY_KEY]: undefined, [CREDITS_SESSION_KEY]: undefined },
      { replace: true },
    );
    askAgain();
  });
  useEffect(() => {
    if (paid && ready) run();
  }, [paid, ready]);
}

/** Reads the plan again for a model priced before its currency is known; otherwise nothing. */
function priceReaderOf(model: PiiRedactionModel): () => Promise<void> {
  return !model.free && model.currency === "unknown" ? model.readPrice : async () => {};
}

/** A waiting choice left with nothing to ask (the model turned free) applies as a direct one. */
function useApplyWaitingChoice({
  asking,
  from,
  model,
  acceptance,
  credits,
  leavingNote,
  ready,
  apply,
}: {
  asking: Asking | null;
  from: PiiLevel | undefined;
  model: PiiRedactionModel;
  acceptance: ModelAcceptance;
  credits: PrivacyStrictCredits;
  leavingNote: string | null;
  ready: boolean;
  apply: (choice: Asking) => void;
}) {
  const kind =
    asking && from !== undefined
      ? stepOfChoice({ choice: asking, from, model, acceptance, credits, leavingNote }).kind
      : null;
  const run = useEffectEvent(() => {
    if (asking && ready) apply(asking);
  });
  useEffect(() => {
    if (kind === "save") run();
  }, [kind]);
}

/** The open prompt, dismissed once the page shows another organization than it was opened for. */
function useAskingFor(organizationId: string | undefined) {
  const [asking, setAsking] = useState<Asking | null>(null);
  if (asking && asking.organizationId !== organizationId) setAsking(null);
  return [asking, setAsking] as const;
}

/**
 * Strict at a price, or replacing Custom, asks first; a free organization is never asked. Until
 * an admin accepts the price, Strict is rule-based: confirming the price, by picking Strict or
 * by switching a rule-based Strict to the model, records the acceptance first.
 */
export function OrganizationPiiLevelSection({
  model,
  acceptance,
  onAccept,
  acceptanceInFlight,
  host,
  anchor,
  snapshot,
  paidPii,
  onSaved,
}: {
  /** Strict's model: its price in the subscription's currency, or why it is included. */
  model: PiiRedactionModel;
  acceptance: ModelAcceptance;
  onAccept: AcceptPiiRedactionModel;
  /** The page's acceptance in flight: a pick made meanwhile would be overwritten by its save. */
  acceptanceInFlight: InFlight;
  host: DataPrivacyHostApi;
  anchor: PrivacyAnchor;
  snapshot: DataPrivacySnapshot;
  /** Asked before a PII change that ends LangWatch paying for the organization's redaction. */
  paidPii: PiiFinancingConsent;
  onSaved: () => void;
}) {
  const writes = usePrivacyRuleWrites(anchor);
  const organizationId = snapshot.available.organization?.id ?? host.scope().organizationId;
  const optimistic = useOptimisticPick({
    organizationId,
    stored: snapshot.effectiveOrganization?.pii.level,
  });
  const [asking, setAsking] = useAskingFor(organizationId);
  const readingPrice = useInFlight();
  const ready = !!organizationId && !!snapshot.effectiveOrganization;
  const credits = host.strictCredits();
  const cancelledCheckout = host.route().query[CREDITS_QUERY_KEY] === "cancelled";
  const leavingNote = hidesNames(snapshot.effectiveOrganization?.pii)
    ? namesBackNote({ offer: model, acceptance, credits, isOnFreePlan: host.isOnFreePlan() })
    : null;
  useApplyWaitingChoice({
    asking,
    from: snapshot.effectiveOrganization?.pii.level,
    model,
    acceptance,
    credits,
    leavingNote,
    ready,
    apply: (choice) => {
      setAsking(null);
      settle(choice);
    },
  });
  useStrictAfterPayment({ host, ready, askAgain: () => askAfterPayment() });
  if (!organizationId || !snapshot.effectiveOrganization) return null;

  const storedPii = snapshot.effectiveOrganization.pii;
  const stored = organizationPiiLevel(storedPii.level);
  const picked = optimistic.picked;
  const shown = picked && picked.over === stored ? picked.level : stored;
  const ownRule = organizationRule({ rules: snapshot.rules, organizationId });
  const stepOf = (choice: Asking) =>
    stepOfChoice({ choice, from: storedPii.level, model, acceptance, credits, leavingNote });
  // Read live: a choice waiting for the price asks with it once the plan answers.
  const step = asking ? stepOf(asking) : null;
  const confirmation = piiLevelStepDialog(step);
  const freeAllowance = freeAllowanceViewOf({
    shown: snapshot.piiStrictFreeAllowance,
    level: stored,
  });
  const dialogNote = freeAllowanceDialogNoteOf({
    turnsOnPricedStrict: confirmation?.turnsOnPricedStrict === true,
    view: freeAllowance,
  });
  const readPrice = () => readingPrice.run(priceReaderOf(model));
  const choose = (choice: Asking) => {
    const next = stepOf(choice).kind;
    if (next === "save") return settle(choice);
    setAsking(choice);
    if (next === "wait") void readPrice();
  };

  const save = async (level: OrganizationPiiLevel, successTitle?: string) => {
    const change = {
      scope: { scopeType: "ORGANIZATION" as const, scopeId: organizationId },
      personalOnly: false,
      config: withOrganizationPiiLevel({ config: ownRule?.config ?? {}, level }),
    };
    const paid = await paidPii.ask([change]);
    if (paid === "cancelled") return;
    await saveOrganizationLevel({
      level,
      successTitle,
      write: () => writes.save({ ...change, ...(paid === "accepted" && { acceptPaidPii: true }) }),
      show: () => optimistic.show({ organizationId, level, over: stored }),
      drop: () => optimistic.drop(organizationId),
      onSaved,
      tellRefused: paidPii.tellRefused,
      host,
    });
  };
  // A choice with nothing to ask: a level saves; the switch has nothing to record.
  const settle = (choice: Asking) => {
    if (choice.kind === "level") void save(choice.level);
  };
  const run = (choice: Asking, successTitle?: string) => {
    const accept = () => onAccept({ organizationId: choice.organizationId });
    void acceptanceInFlight.run(() =>
      confirmChoice({ choice, acceptance, accept, save, host, successTitle }),
    );
  };
  const askAfterPayment = () => {
    if (stored !== "strict") choose(strictAfterPayment(organizationId));
  };
  const addCredits = () => host.navigate(addCreditsFromDataPrivacyAddress());
  const readCreditsAgain = () => void host.refreshStrictCredits();
  const ranOut = strictCreditsRanOut({ stored, credits, acceptance });

  return (
    <>
      <StrictFreeAllowanceUsedBanner view={freeAllowance} />
      <StrictCreditsNotices
        cancelled={cancelledCheckout}
        ranOut={ranOut}
        unreadable={credits.kind === "failed"}
        onAddCredits={addCredits}
        onReadAgain={readCreditsAgain}
      />
      <OrganizationPiiLevelPicker
        level={shown}
        pendingLevel={asking?.kind === "level" ? asking.level : null}
        otherLevelLabel={otherPiiLevelLabel({
          level: storedPii.level,
          entityCount: storedPii.entities.length,
        })}
        model={model}
        awaitingAcceptance={awaitsAcceptance(acceptance)}
        creditsChip={stored === "strict" ? strictCreditsChip(credits) : null}
        creditsRanOut={ranOut}
        strictRuleShown={showsStrictRule({ rules: snapshot.rules })}
        canWrite={snapshot.available.organization !== null}
        isSaving={writes.isSaving || acceptanceInFlight.inFlight}
        onPick={(level) => choose({ organizationId, kind: "level", level })}
        onSwitchToModel={
          acceptance === "can-accept" ? () => choose({ organizationId, kind: "switch" }) : undefined
        }
        freeAllowance={freeAllowance}
      />
      <ConfirmDialog
        open={confirmation !== null}
        onClose={() => setAsking(null)}
        onConfirm={() =>
          confirmAsked({
            step,
            asking,
            readPrice: () => void readPrice(),
            readCreditsAgain,
            close: () => setAsking(null),
            addCredits,
            run: (choice) => run(choice, successTitleOf({ choice, credits })),
          })
        }
        title={confirmation?.title ?? ""}
        description={confirmation?.description ?? ""}
        confirmLabel={confirmation?.confirmLabel}
        loading={step?.kind === "wait" && readingPrice.inFlight}
        tone="default"
      >
        <Text hidden={!dialogNote}>{dialogNote}</Text>
      </ConfirmDialog>
    </>
  );
}
