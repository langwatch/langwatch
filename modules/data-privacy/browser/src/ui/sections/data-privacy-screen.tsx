/**
 * Data privacy rules configuration; the drawer is a screen-specific overlay
 * with URL state managed via ?rule=new or ?rule=<tier>:<id>:<personal>.
 */

import { useUiDeployment } from "@langwatch/browser-host/capabilities";
import {
  type DataPrivacyConfig,
  type DataPrivacyRule,
  type DataPrivacySnapshot,
  hidesNames,
} from "@langwatch/data-privacy-contract";
import { Banner, BannerAction } from "@langwatch/design-system/banner";
import { Card } from "@langwatch/design-system/card";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Skeleton, SkeletonText, Spacer, Text, VStack } from "@langwatch/design-system/primitives";
import {
  ScopeChipPicker,
  type ScopeChipPickerScopeType,
} from "@langwatch/design-system/scope-chip-picker";
import {
  ScopeFilter,
  type ScopeFilterValue,
  scopeFilterAddressWrite,
  scopeFilterFromAddress,
} from "@langwatch/design-system/scope-filter";
import { useEffect, useEffectEvent, useState } from "react";

import { type InFlight, useInFlight } from "../../behavior/use-in-flight.ts";
import {
  type PiiFinancingConsent,
  usePiiFinancingConsent,
} from "../../behavior/use-pii-financing-consent.ts";
import {
  type AcceptPiiRedactionModel,
  usePiiRedactionModelAcceptance,
} from "../../behavior/use-pii-redaction-model-acceptance.ts";
import { usePiiRedactionModelOffer } from "../../behavior/use-pii-redaction-model-offer.ts";
import { usePrivacyRuleWrites } from "../../behavior/use-privacy-rule-writes.ts";
import { usePrivacySnapshot } from "../../behavior/use-privacy-snapshot.ts";
import { apiKeySaveConfirmation, combineSaveConfirmations } from "../../model/audience-api-keys.ts";
import {
  PRIVACY_RULE_NEW_VALUE,
  PRIVACY_RULE_QUERY_KEY,
  PRIVACY_SCOPE_QUERY_KEY,
  privacyRuleAddress,
  privacyRuleForAddress,
} from "../../model/data-privacy-address.ts";
import { useDataPrivacyHost, type DataPrivacyHostApi } from "../../model/data-privacy-host.ts";
import {
  canWritePrivacyRules,
  ruleMatchesScopeFilter,
} from "../../model/data-privacy-rule-filter.ts";
import {
  isEndOfHidingNames,
  NAMES_BACK_NEEDS_LICENSE,
  namesBackNote,
  ruleAtScope,
  stopsHidingNames,
  widerPiiOf,
} from "../../model/names-stop-hidden.ts";
import { piiFinancingNotice, strictStoppedNotice } from "../../model/pii-financing-consent.ts";
import {
  awaitsAcceptance,
  type ModelAcceptance,
  modelAcceptanceOf,
  type PiiLevelStep,
  type PiiRedactionModelOffer,
  piiLevelStepDialog,
  ruleSaveStep,
} from "../../model/pii-redaction-level-offer.ts";
import {
  anchorProjectId,
  type PrivacyAnchor,
  privacyAnchorOf,
} from "../../model/privacy-anchor.ts";
import { EffectiveSummary } from "../blocks/effective-summary.tsx";
import { NoPrivacyRules } from "../blocks/no-privacy-rules.tsx";
import { PiiFinancingBanner } from "../blocks/pii-financing-banner.tsx";
import { PiiFinancingDialog } from "../blocks/pii-financing-dialog.tsx";
import { PrivacyRuleDrawer, type PrivacyScopeEntry } from "../blocks/privacy-rule-drawer.tsx";
import { PrivacyRulesTable } from "../blocks/privacy-rules-table.tsx";
import { RemoveRuleConfirmDialog } from "../blocks/remove-rule-confirm-dialog.tsx";
import { OrganizationPiiLevelSection } from "./organization-pii-level-section.tsx";

/** `scopes` are all the scopes one save writes; just `scope` when absent. */
type LeavingNoteFor = (change: {
  scope: PrivacyScopeEntry;
  scopes?: readonly PrivacyScopeEntry[];
  after: DataPrivacyConfig["pii"];
}) => string | null;

export default function DataPrivacyScreen() {
  const host = useDataPrivacyHost();
  // With no project in scope the page reads the organization's own settings.
  const anchor = privacyAnchorOf(host.scope());
  if (!anchor) return null;
  return <DataPrivacyPage host={host} anchor={anchor} />;
}

function DataPrivacyPage({ host, anchor }: { host: DataPrivacyHostApi; anchor: PrivacyAnchor }) {
  const { teamId } = host.scope();
  const { isSaaS } = useUiDeployment();
  const projectId = anchorProjectId(anchor);
  const snapshotQuery = usePrivacySnapshot(anchor);
  const piiRedactionModelOffer = usePiiRedactionModelOffer({
    financing: snapshotQuery.data?.piiModelFinancing,
    rulesHidingNames: snapshotQuery.data?.rulesHidingNames,
  });
  const paidPii = usePiiFinancingConsent({ snapshot: snapshotQuery.data, host });

  const available = snapshotQuery.data?.available;
  const filterAvailable = {
    organization: available?.organization
      ? { id: available.organization.id, name: available.organization.name }
      : null,
    teams: available?.teams.map((team) => ({ id: team.id, name: team.name })) ?? [],
    projects:
      available?.projects.map((project) => ({
        id: project.id,
        name: project.name,
        teamId: project.teamId,
      })) ?? [],
  };

  const query = host.route().query;
  const scopeFilter = scopeFilterFromAddress({
    raw: query[PRIVACY_SCOPE_QUERY_KEY],
    available: filterAvailable,
  });
  const setScopeFilter = (next: ScopeFilterValue) => {
    const write = scopeFilterAddressWrite(next, { teamId, projectId });
    if (write.kind === "keep") return;
    host.setQuery(
      {
        ...query,
        [PRIVACY_SCOPE_QUERY_KEY]: write.kind === "set" ? write.value : void 0,
      },
      { replace: true },
    );
  };

  const invalidate = snapshotQuery.invalidate;
  const acceptance = usePiiRedactionModelAcceptance({
    snapshot: snapshotQuery.data,
    organizationId: available?.organization?.id ?? host.scope().organizationId ?? null,
    host,
    onAccepted: () => void invalidate(),
    tellRefused: paidPii.tellRefused,
  });
  // One acceptance at a time on the page: the picker and the drawer both wait for it.
  const acceptanceInFlight = useInFlight();
  // Accepting is an organization admin's act, the same permission the organization rule needs.
  const modelAcceptance = modelAcceptanceOf({
    offer: piiRedactionModelOffer,
    accepted: acceptance.accepted,
    canAccept: Boolean(available?.organization),
  });

  const writes = usePrivacyRuleWrites(anchor);
  const removal = useRuleRemoval({ host, writes, paidPii, onRemoved: () => void invalidate() });

  const ruleAddress = query[PRIVACY_RULE_QUERY_KEY];
  const setRuleAddress = (next: string | undefined) =>
    host.setQuery({ ...query, [PRIVACY_RULE_QUERY_KEY]: next });

  if (snapshotQuery.isLoading) return <DataPrivacyLoading />;

  const snapshot = snapshotQuery.data;
  const canWrite = canWritePrivacyRules(available);
  const filteredRules = (snapshot?.rules ?? []).filter((rule) =>
    ruleMatchesScopeFilter({ rule, filter: scopeFilter, teamId, projectId }),
  );

  const backNote = namesBackNote({
    offer: piiRedactionModelOffer,
    licence: isSaaS ? null : host.licence(),
    acceptance: modelAcceptance,
    credits: host.strictCredits(),
    isOnFreePlan: host.isOnFreePlan(),
  });
  /** What hiding names again would need once these scopes' PII settings are `after`, or null. */
  const leavingNoteFor: LeavingNoteFor = ({ scope, scopes = [scope], after }) => {
    if (!snapshot || !stopsHidingNames({ scope, after, snapshot })) return null;
    if (backNote !== NAMES_BACK_NEEDS_LICENSE) return backNote;
    return isEndOfHidingNames({ scopes, snapshot }) ? backNote : null;
  };

  const openAdd = () => setRuleAddress(PRIVACY_RULE_NEW_VALUE);
  const openEdit = (rule: DataPrivacyRule) => setRuleAddress(privacyRuleAddress(rule));
  const closeRuleDrawer = () => setRuleAddress(void 0);

  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Data Privacy</PageLayout.Heading>
        <Spacer />
        {snapshot && snapshot.rules.length > 0 && (
          <ScopeFilter
            value={scopeFilter}
            onChange={setScopeFilter}
            available={filterAvailable}
            currentTeamId={teamId}
            currentProjectId={projectId}
          />
        )}
        {canWrite && snapshot?.rules.length !== 0 && (
          <PageLayout.HeaderButton primary onClick={openAdd}>
            Add privacy rule
          </PageLayout.HeaderButton>
        )}
      </PageLayout.Header>
      <VStack gap={6} width="full" align="start">
        <Text color="fg.muted">
          Control what trace content LangWatch stores, who can see it, and how secrets and PII are
          scrubbed, at any scope, inherited down to projects.
        </Text>

        {!snapshot && snapshotQuery.error !== null && (
          <Banner
            status="error"
            placement="inline"
            title="Couldn't load the privacy settings"
            action={<BannerAction onClick={snapshotQuery.retry}>Retry</BannerAction>}
          >
            The rules and the policy in force could not be read. Retry to read them again.
          </Banner>
        )}

        <FinancingNote
          strictOffered={piiRedactionModelOffer?.kind === "model"}
          host={host}
          snapshot={snapshot}
          paidPii={paidPii}
          onAccept={acceptance.accept}
          accepting={acceptanceInFlight}
        />

        {piiRedactionModelOffer?.kind === "model" && snapshot && (
          <OrganizationPiiLevelSection
            model={piiRedactionModelOffer}
            acceptance={modelAcceptance}
            onAccept={acceptance.accept}
            acceptanceInFlight={acceptanceInFlight}
            host={host}
            anchor={anchor}
            snapshot={snapshot}
            paidPii={paidPii}
            onSaved={() => void invalidate()}
          />
        )}

        {snapshot && snapshot.rules.length === 0 && (
          <NoPrivacyRules canWrite={canWrite} onAdd={openAdd} />
        )}
        {snapshot && snapshot.rules.length > 0 && (
          <PrivacyRulesTable
            rules={filteredRules}
            canWrite={canWrite}
            onEdit={openEdit}
            onRemove={removal.start}
          />
        )}
        <RemoveRuleConfirmDialog
          rule={paidPii.question ? null : removal.rule}
          note={removal.rule ? leavingNoteFor({ scope: removal.rule, after: undefined }) : null}
          isRemoving={writes.isRemoving}
          onCancel={removal.cancel}
          onConfirm={removal.confirm}
        />
        <PiiFinancingDialog consent={paidPii} />

        {snapshot && (
          <EffectiveSummary
            snapshot={snapshot}
            scopeFilter={scopeFilter}
            currentTeamId={teamId ?? null}
            piiRedactionModelOffer={piiRedactionModelOffer}
            strictAwaitsAcceptance={awaitsAcceptance(modelAcceptance)}
          />
        )}

        {snapshot && available && (
          <PrivacyRuleDrawerMount
            host={host}
            anchor={anchor}
            snapshot={snapshot}
            open={ruleAddress !== void 0}
            editingRule={privacyRuleForAddress(ruleAddress, snapshot.rules)}
            onClose={closeRuleDrawer}
            onSaved={() => void invalidate()}
            piiRedactionModelOffer={piiRedactionModelOffer}
            acceptance={modelAcceptance}
            leavingNoteFor={leavingNoteFor}
            onAccept={acceptance.accept}
            accepting={acceptanceInFlight}
            paidPii={paidPii}
          />
        )}
      </VStack>
    </>
  );
}

/** The rule waiting for its delete to be confirmed, and for the price where removing it asks. */
function useRuleRemoval({
  host,
  writes,
  paidPii,
  onRemoved,
}: {
  host: DataPrivacyHostApi;
  writes: ReturnType<typeof usePrivacyRuleWrites>;
  paidPii: PiiFinancingConsent;
  onRemoved: () => void;
}) {
  const [rule, setRule] = useState<DataPrivacyRule | null>(null);
  const cancel = () => setRule(null);
  const confirm = async () => {
    if (!rule) return;
    const target = {
      scope: { scopeType: rule.scopeType, scopeId: rule.scopeId },
      personalOnly: rule.personalOnly,
    };
    const paid = await paidPii.ask([{ ...target, config: undefined }]);
    if (paid === "cancelled") return cancel();
    try {
      await writes.remove({ ...target, ...(paid === "accepted" && { acceptPaidPii: true }) });
      onRemoved();
      cancel();
      host.succeeded({ title: "Privacy rule removed" });
    } catch (error) {
      if (paidPii.tellRefused(error)) return cancel();
      host.failed({ error, fallbackTitle: "Couldn't remove this rule" });
    }
  };
  return { rule, start: setRule, cancel, confirm };
}

/**
 * Says the monthly limit stopped Strict, where it is offered, or else that LangWatch pays for
 * traces only; both let an admin accept the price.
 */
function FinancingNote({
  strictOffered,
  host,
  snapshot,
  paidPii,
  onAccept,
  accepting,
}: {
  strictOffered: boolean;
  host: DataPrivacyHostApi;
  snapshot: DataPrivacySnapshot | undefined;
  paidPii: PiiFinancingConsent;
  onAccept: AcceptPiiRedactionModel;
  accepting: InFlight;
}) {
  const financing = snapshot?.piiModelFinancing;
  const stopped = strictOffered
    ? strictStoppedNotice({ financing, readsAroundPatterns: readsAroundPatterns(snapshot) })
    : null;
  const notice = stopped ?? piiFinancingNotice(financing);
  if (!notice) return null;
  const acceptPrice = async () => {
    const organization = snapshot?.available.organization;
    if (!organization || (await paidPii.askToAccept(notice.purpose)) !== "accepted") return;
    await accepting.run(async () => {
      if (!(await onAccept({ organizationId: organization.id }))) return;
      host.succeeded({ title: "Your organization now pays for PII redaction" });
    });
  };
  return (
    <PiiFinancingBanner
      notice={notice}
      accepting={accepting.inFlight}
      onAccept={() => void acceptPrice()}
    />
  );
}

/** Whether a rule in the page's reach has the model read only around patterns. */
function readsAroundPatterns(snapshot: DataPrivacySnapshot | undefined): boolean {
  if (!snapshot) return false;
  const policies = [snapshot.effective.pii, ...snapshot.rules.map((rule) => rule.config.pii)];
  return policies.some((pii) => pii?.readAround?.mode === "redact");
}

/** The page while its snapshot loads: the header and the rules table, unfilled. */
function DataPrivacyLoading() {
  return (
    <>
      <PageLayout.Header>
        <PageLayout.Heading>Data Privacy</PageLayout.Heading>
      </PageLayout.Header>
      <VStack gap={6} width="full" align="start" aria-busy="true">
        <SkeletonText noOfLines={1} width="md" />
        <Card padding="lg">
          <VStack gap={4} align="stretch">
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} height="5" />
            ))}
          </VStack>
        </Card>
      </VStack>
    </>
  );
}

type PendingSave = { scopes: PrivacyScopeEntry[]; config: DataPrivacyConfig };

/** A save waiting on its question belongs to its drawer: closing it, by any route, drops it. */
function usePendingSave(open: boolean) {
  const [pending, setPending] = useState<PendingSave | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) setPending(null);
  }
  return [pending, setPending] as const;
}

/**
 * Saves the drawer's config to each picked scope, once the reader answered whether to start paying
 * for PII redaction. The question belongs to its drawer: closing it writes nothing.
 */
function useDrawerSave({
  host,
  writes,
  open,
  paidPii,
  onSaved,
  onClose,
}: {
  host: DataPrivacyHostApi;
  writes: ReturnType<typeof usePrivacyRuleWrites>;
  open: boolean;
  paidPii: PiiFinancingConsent;
  onSaved: () => void;
  onClose: () => void;
}) {
  const cancelPaidPii = useEffectEvent(() => paidPii.cancel());
  useEffect(() => {
    if (!open) cancelPaidPii();
  }, [open]);

  return async (scopes: PrivacyScopeEntry[], config: DataPrivacyConfig) => {
    const changes = scopes.map((scope) => ({
      scope: { scopeType: scope.scopeType, scopeId: scope.scopeId },
      personalOnly: !!scope.personalOnly,
      config,
    }));
    const paid = await paidPii.ask(changes);
    if (paid === "cancelled") return;
    const results = await Promise.allSettled(
      changes.map((change) =>
        writes.save({ ...change, ...(paid === "accepted" && { acceptPaidPii: true }) }),
      ),
    );
    const refused = results.filter((result) => result.status === "rejected");
    const saved = results.length - refused.length;
    if (saved > 0) {
      onSaved();
      host.succeeded({ title: savedTitle({ saved, picked: results.length }) });
    }
    const [first] = refused;
    if (!first) return onClose();
    const error: unknown = first.reason;
    if (paidPii.tellRefused(error)) return;
    host.failed({ error, fallbackTitle: "Couldn't save the privacy rule" });
  };
}

/**
 * The drawer over the page's snapshot, saving one rule per picked scope. An admin confirming
 * Strict's price accepts it first; a reader who cannot accept it is not asked.
 */
function PrivacyRuleDrawerMount({
  host,
  anchor,
  snapshot,
  open,
  editingRule,
  onClose,
  onSaved,
  piiRedactionModelOffer,
  acceptance,
  leavingNoteFor,
  onAccept,
  accepting,
  paidPii,
}: {
  host: DataPrivacyHostApi;
  anchor: PrivacyAnchor;
  snapshot: DataPrivacySnapshot;
  open: boolean;
  editingRule: DataPrivacyRule | null;
  onClose: () => void;
  onSaved: () => void;
  piiRedactionModelOffer: PiiRedactionModelOffer;
  acceptance: ModelAcceptance;
  leavingNoteFor: LeavingNoteFor;
  onAccept: AcceptPiiRedactionModel;
  /** The page's acceptance in flight, shared with the organization picker. */
  accepting: InFlight;
  /** Asked before a PII change that ends LangWatch paying for the organization's redaction. */
  paidPii: PiiFinancingConsent;
}) {
  const { organizationId, teamId } = host.scope();
  const projectId = anchorProjectId(anchor);
  const writes = usePrivacyRuleWrites(anchor);
  const available = snapshot.available;

  const save = useDrawerSave({ host, writes, open, paidPii, onSaved, onClose });
  const [pending, setPending] = usePendingSave(open);
  // The price of Strict and a key reading restricted content each ask first (ADR-208).
  const stepAt = (scope: PrivacyScopeEntry, { scopes, config }: PendingSave) => {
    const stored = ruleAtScope({ scope, rules: snapshot.rules });
    return ruleSaveStep({
      offer: piiRedactionModelOffer,
      acceptance,
      credits: host.strictCredits(),
      leavingNote: leavingNoteFor({ scope, scopes, after: config.pii }),
      before: stored?.config,
      wider: widerPiiOf({ scope, stored, snapshot }),
      after: config,
    });
  };
  /** What the first picked scope that asks something asks; Add may replace a stored rule too. */
  const stepFor = (asked: PendingSave): PiiLevelStep =>
    asked.scopes.map((scope) => stepAt(scope, asked)).find(({ kind }) => kind !== "save") ?? {
      kind: "save",
    };
  const keyAskFor = (config: DataPrivacyConfig) =>
    apiKeySaveConfirmation({
      before: editingRule?.config,
      after: config,
      options: snapshot.audienceOptions,
    });
  // Read live: a save waiting for the subscription's currency asks with its price once it loads.
  const step = pending ? stepFor(pending) : null;
  const pendingKeyAsk = pending && step?.kind !== "wait" ? keyAskFor(pending.config) : null;
  const confirmation = combineSaveConfirmations(piiLevelStepDialog(step), pendingKeyAsk);
  const readingPlan = useInFlight();
  const readPlanAgain = () => readingPlan.run(() => host.refreshBillingCurrency());
  const saveOrAsk = (scopes: PrivacyScopeEntry[], config: DataPrivacyConfig) => {
    const next = stepFor({ scopes, config }).kind;
    if (next === "save" && keyAskFor(config) === null) return void save(scopes, config);
    setPending({ scopes, config });
    if (next === "wait") void readPlanAgain();
  };
  // A waiting save left with nothing to ask (the flag turned off, no key added) saves unasked.
  const asksNothing = pending !== null && confirmation === null;
  const savePending = useEffectEvent(() => {
    if (!pending) return;
    setPending(null);
    void save(pending.scopes, pending.config);
  });
  useEffect(() => {
    if (asksNothing) savePending();
  }, [asksNothing]);
  // The drawer stays busy from the acceptance to the end of the save it leads to.
  const acceptThenSave = async (scopes: PrivacyScopeEntry[], config: DataPrivacyConfig) => {
    const organization = available.organization;
    // Only a prompt that named the price records its acceptance; a key's or a warning never does.
    const asksAcceptance =
      acceptance === "can-accept" &&
      organization !== null &&
      hidesNames(config.pii) &&
      stepFor({ scopes, config }).kind === "ask";
    if (asksAcceptance && !(await onAccept({ organizationId: organization.id }))) return;
    await save(scopes, config);
  };

  return (
    <>
      <ConfirmDialog
        open={confirmation !== null}
        onClose={() => setPending(null)}
        onConfirm={() => {
          if (step?.kind === "wait") return void readPlanAgain();
          if (pending) void accepting.run(() => acceptThenSave(pending.scopes, pending.config));
          setPending(null);
        }}
        title={confirmation?.title ?? ""}
        description={confirmation?.description ?? ""}
        confirmLabel={confirmation?.confirmLabel}
        loading={step?.kind === "wait" && readingPlan.inFlight}
        tone="default"
      />
      <PrivacyRuleDrawer
        open={open}
        editingRule={editingRule}
        onClose={onClose}
        available={available}
        audienceOptions={snapshot.audienceOptions}
        effectiveTeam={snapshot.effectiveTeam}
        effectiveTeams={snapshot.effectiveTeams}
        effectiveProjects={snapshot.effectiveProjects}
        effectiveOrganization={snapshot.effectiveOrganization}
        projectId={projectId}
        isSaving={writes.isSaving || accepting.inFlight}
        piiRedactionModelOffer={piiRedactionModelOffer}
        piiRedactionModelAwaitsAcceptance={awaitsAcceptance(acceptance)}
        scopePicker={({ value, onChange }) => (
          <ScopeChipPicker<ScopeChipPickerScopeType>
            value={value}
            onChange={onChange}
            organizationId={available.organization?.id}
            organizationName={available.organization?.name}
            availableTeams={available.teams}
            availableProjects={available.projects}
            availableDepartments={available.departments}
            allowedScopeTypes={["ORGANIZATION", "DEPARTMENT", "TEAM", "PROJECT"]}
            personalScopes
            currentOrganizationId={organizationId ?? null}
            currentTeamId={teamId ?? null}
            currentProjectId={projectId}
          />
        )}
        onSave={saveOrAsk}
      />
    </>
  );
}

function savedTitle({ saved, picked }: { saved: number; picked: number }): string {
  if (saved < picked) return `Privacy rule saved for ${saved} of ${picked} scopes`;
  return picked > 1 ? `Privacy rule saved for ${picked} scopes` : "Privacy rule saved";
}
