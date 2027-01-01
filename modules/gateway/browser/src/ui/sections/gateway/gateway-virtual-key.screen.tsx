import { formatTimeAgo } from "@langwatch/browser-host/format-time-ago";
import { ConfirmDialog } from "@langwatch/design-system/confirm-dialog";
import { FieldInfoTooltip } from "@langwatch/design-system/field-info-tooltip";
import { ListTable } from "@langwatch/design-system/list-table";
import { NoDataInfoBlock } from "@langwatch/design-system/no-data-info-block";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Badge,
  Box,
  Button,
  Code,
  chakra,
  Grid,
  GridItem,
  Heading,
  HStack,
  Separator,
  Skeleton,
  SkeletonText,
  Spacer,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { Tooltip } from "@langwatch/design-system/tooltip";
import { TYPE_SCALE_PX } from "@langwatch/design-system/typography";
import type { VirtualKeyCamelDtoResponse } from "@langwatch/gateway-contract";
import { Temporal, formatDistanceToNow, toEpochMs, readableDate } from "@langwatch/time";
import { Bird, FileClock, PauseCircle, Pencil, PlayCircle, RotateCw, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";

import { api } from "../../../behavior/gateway-api.ts";
import { useShowErrorToast } from "../../../behavior/gateway-feedback.ts";
import { useGatewayRouter } from "../../../behavior/gateway-router.ts";
import { useOrganizationTeamProject } from "../../../behavior/gateway-session.ts";
import { useRollingWindow } from "../../../behavior/use-rolling-window.ts";
import { guardrailProjectIdOf } from "../../../features/guardrails/model/guardrail-choices.ts";
import { GuardrailAttachmentsSection } from "../../../features/guardrails/ui/sections/guardrail-attachments-section.tsx";
import {
  firstEligibleDefaultModel,
  type OrgModelProvider,
} from "../../../features/virtual-keys/model/eligible-model-providers.ts";
import { resolveTracesHrefForKey } from "../../../features/virtual-keys/model/traces-href-for-key.ts";
import {
  formatExpiry,
  isExpired,
} from "../../../features/virtual-keys/model/virtual-key-expiration.ts";
import {
  ConfigureModelProvidersLink,
  EligibleModelProvidersPreview,
  EligibleModelProvidersSummary,
} from "../../../features/virtual-keys/ui/blocks/eligible-model-providers-preview.tsx";
import { VirtualKeyOwnershipReadOnly } from "../../../features/virtual-keys/ui/blocks/virtual-key-ownership-section.tsx";
import { VirtualKeyEditDrawer } from "../../../features/virtual-keys/ui/sections/virtual-key-edit-drawer.tsx";
import { VirtualKeySecretReveal } from "../../../features/virtual-keys/ui/sections/virtual-key-secret-reveal.tsx";
import { VirtualKeyUsageSnippet } from "../../../features/virtual-keys/ui/sections/virtual-key-usage-snippet.tsx";
import type { GatewayTeam } from "../../../model/gateway-host.ts";
import { useGatewayHost } from "../../../model/gateway-host.ts";
import { keepPreviousData } from "../../../model/keep-previous-data.ts";
import { Link } from "../../../ui/elements/gateway-link.tsx";
import AiGatewayLayout from "../../../ui/sections/gateway-layout.tsx";

function availableProjectsOf(
  teams: readonly GatewayTeam[],
): { id: string; name: string; teamId: string }[] {
  return teams.flatMap((t) =>
    t.projects.map((p) => ({
      id: p.id,
      name: `${p.name} · ${t.name}`,
      teamId: t.id,
    })),
  );
}

/** The one project whose guardrails the key can run, with the slug its links need. */
function guardrailProjectOf(input: {
  scopes: readonly { scopeType: string; scopeId: string }[];
  teams: readonly GatewayTeam[];
}): { id: string; slug: string | null } | null {
  const id = guardrailProjectIdOf(input.scopes);
  if (id === null) return null;
  for (const t of input.teams) {
    const p = t.projects.find((proj) => proj.id === id);
    if (p) return { id: p.id, slug: p.slug };
  }
  return { id, slug: null as string | null };
}

function tracesHrefFor(input: {
  vk: { id: string; traceProjectId: string | null; traceProjectArchived: boolean } | undefined;
  teams: readonly GatewayTeam[];
  model?: string | null;
}): string | undefined {
  if (!input.vk) return undefined;
  return resolveTracesHrefForKey({
    teams: input.teams,
    virtualKeyId: input.vk.id,
    traceProjectId: input.vk.traceProjectId,
    traceProjectArchived: input.vk.traceProjectArchived,
    ...(input.model === undefined ? {} : { model: input.model }),
  });
}

function stringIdsOf(ids: unknown): string[] {
  return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
}

function VirtualKeyIdentitySection({
  vk,
}: {
  vk: Pick<VirtualKeyCamelDtoResponse, "displayPrefix" | "status" | "expiresAt" | "description">;
}) {
  return (
    <Section title="Identity">
      <DetailRow label="Prefix">
        <HStack gap={1}>
          <Code fontSize="xs">{vk.displayPrefix}…</Code>
          <FieldInfoTooltip description="First chars of the secret. The full secret is shown only once at create or rotate: if it's lost, rotate the key to mint a fresh one." />
        </HStack>
      </DetailRow>
      <DetailRow label="Status">
        <Badge
          colorPalette={statusPalette(vk)}
          textTransform="capitalize"
          data-testid="vk-detail-status"
        >
          {vk.status === "active" && isExpired(vk.expiresAt) ? "expired" : vk.status}
        </Badge>
      </DetailRow>
      <DetailRow label="Expires">
        {vk.expiresAt ? (
          <Tooltip content={readableDate(vk.expiresAt).toLocaleString()}>
            <Text fontSize="sm" color="fg.muted" data-testid="vk-detail-expires">
              {formatExpiry(Temporal.Instant.fromEpochMilliseconds(toEpochMs(vk.expiresAt)))} (
              {formatDistanceToNow(vk.expiresAt, { addSuffix: true })})
            </Text>
          </Tooltip>
        ) : (
          <Text fontSize="sm" color="fg.muted" data-testid="vk-detail-expires">
            Never
          </Text>
        )}
      </DetailRow>
      {vk.description && (
        <DetailRow label="Description">
          <Text fontSize="sm">{vk.description}</Text>
        </DetailRow>
      )}
    </Section>
  );
}

function VirtualKeyActivitySection({
  vk,
}: {
  vk: Pick<VirtualKeyCamelDtoResponse, "lastUsedAt" | "createdAt" | "revision">;
}) {
  return (
    <Section title="Activity">
      <DetailRow label="Last used">
        {vk.lastUsedAt ? (
          <Tooltip content={readableDate(vk.lastUsedAt).toLocaleString()}>
            <Text fontSize="sm" color="fg.muted">
              {formatTimeAgo(toEpochMs(vk.lastUsedAt))}
            </Text>
          </Tooltip>
        ) : (
          <Text fontSize="sm" color="fg.muted">
            never
          </Text>
        )}
      </DetailRow>
      <DetailRow label="Created">
        <Tooltip content={readableDate(vk.createdAt).toLocaleString()}>
          <Text fontSize="sm" color="fg.muted">
            {formatTimeAgo(toEpochMs(vk.createdAt))}
          </Text>
        </Tooltip>
      </DetailRow>
      <DetailRow label="Revision">
        <Text fontSize="sm" color="fg.muted">
          {vk.revision}
        </Text>
      </DetailRow>
    </Section>
  );
}

/** What can be done to the key from its header, by its status and the viewer's grants. */
function VirtualKeyHeaderActions({
  vk,
  viewTracesHref,
  canUpdate,
  canRotate,
  isEnabling,
  onEdit,
  onRotate,
  onDisable,
  onEnable,
  onRevoke,
}: {
  vk: { id: string; status: "active" | "disabled" | "revoked" };
  viewTracesHref: string | undefined;
  canUpdate: boolean;
  canRotate: boolean;
  isEnabling: boolean;
  onEdit: () => void;
  onRotate: () => void;
  onDisable: () => void;
  onEnable: () => void;
  onRevoke: () => void;
}) {
  return (
    <>
      {/* Audit history stays available even when revoked —
          operators forensically investigating a revoked VK
          still need its create/update/rotate/revoke trail. */}
      <PageLayout.HeaderButton asChild>
        <Link href={`/settings/audit-log?targetKind=virtual_key&targetId=${vk.id}`}>
          <FileClock size={14} /> Audit history
        </Link>
      </PageLayout.HeaderButton>
      {/* Traces outlive the key, so this is offered whatever the
          key's status: investigating what a revoked key did is
          exactly when somebody needs it. */}
      {viewTracesHref && (
        <PageLayout.HeaderButton asChild data-testid="vk-header-view-traces">
          <Link href={viewTracesHref}>
            <Bird size={14} /> View traces
          </Link>
        </PageLayout.HeaderButton>
      )}
      {vk.status === "active" && canUpdate && (
        <PageLayout.HeaderButton onClick={onEdit}>
          <Pencil size={14} /> Edit
        </PageLayout.HeaderButton>
      )}
      {vk.status === "active" && canRotate && (
        <PageLayout.HeaderButton onClick={onRotate}>
          <RotateCw size={14} /> Rotate
        </PageLayout.HeaderButton>
      )}
      {vk.status === "active" && canUpdate && (
        <PageLayout.HeaderButton onClick={onDisable}>
          <PauseCircle size={14} /> Disable
        </PageLayout.HeaderButton>
      )}
      {vk.status === "disabled" && canUpdate && (
        <PageLayout.HeaderButton loading={isEnabling} onClick={onEnable}>
          <PlayCircle size={14} /> Enable
        </PageLayout.HeaderButton>
      )}
      {vk.status !== "revoked" && canUpdate && (
        <Button colorPalette="red" variant="outline" size="md" flexShrink={0} onClick={onRevoke}>
          <Trash2 size={14} /> Revoke
        </Button>
      )}
    </>
  );
}

/** Runs one lifecycle action on a loaded key; a failure is shown to the user, not thrown. */
async function runKeyAction<Key>(input: {
  vk: Key | undefined;
  organizationId: string;
  action: (vk: Key, organizationId: string) => Promise<void>;
  onFailure: (error: unknown) => void;
}): Promise<void> {
  if (!input.vk || !input.organizationId) return;
  try {
    await input.action(input.vk, input.organizationId);
  } catch (err) {
    input.onFailure(err);
  }
}

function VirtualKeyDetailPage() {
  const showErrorToast = useShowErrorToast();
  const { organization } = useOrganizationTeamProject();
  const host = useGatewayHost();
  const router = useGatewayRouter();
  const vkId = typeof router.query.id === "string" ? router.query.id : "";
  const orgId = organization?.id ?? "";

  const detailQuery = api.virtualKeys.get.useQuery(
    { organizationId: orgId, id: vkId },
    { enabled: !!orgId && !!vkId },
  );
  const orgProvidersQuery = api.modelProvider.listAllForOrganizationForFrontend.useQuery(
    { organizationId: orgId },
    { enabled: !!orgId },
  );
  // Reading a policy needs `routingPolicies:view`, which is stricter than
  // the permission that opens this page, so the query is allowed to fail:
  // the section falls back to the stored identifier rather than the name.
  const routingPolicyId = detailQuery.data?.routingPolicyId ?? null;
  const routingPolicyQuery = api.routingPolicy.get.useQuery(
    { organizationId: orgId, id: routingPolicyId ?? "" },
    { enabled: !!orgId && !!routingPolicyId, retry: false },
  );
  const availableTeams = organization?.teams?.map((t) => ({ id: t.id, name: t.name })) ?? [];
  const availableProjects = availableProjectsOf(organization?.teams ?? []);
  // The model picked in Spend by model, or null for every model. It
  // narrows the recent-activity list only, so it rides the same query and
  // leaves the totals, the chart and the model list themselves whole.
  const [usageModel, setUsageModel] = useState<string | null>(null);
  const usageWindow = useRollingWindow(30);
  const usageQuery = api.gatewayUsage.summaryForVirtualKey.useQuery(
    {
      organizationId: orgId,
      virtualKeyId: vkId,
      fromDate: usageWindow.fromIso,
      toDate: usageWindow.toIso,
      ...(usageModel ? { model: usageModel } : {}),
    },
    // Picking a model re-reads the same block, so holding the previous
    // answer keeps the chips and the chart on screen instead of replacing
    // the whole section with a spinner on every click.
    { enabled: !!orgId && !!vkId, placeholderData: keepPreviousData },
  );
  const utils = api.useUtils();
  const rotateMutation = api.virtualKeys.rotate.useMutation({
    onSuccess: () => utils.virtualKeys.get.invalidate({ organizationId: orgId, id: vkId }),
  });
  const revokeMutation = api.virtualKeys.revoke.useMutation({
    onSuccess: () => utils.virtualKeys.get.invalidate({ organizationId: orgId, id: vkId }),
  });
  const disableMutation = api.virtualKeys.disable.useMutation({
    onSuccess: () => utils.virtualKeys.get.invalidate({ organizationId: orgId, id: vkId }),
  });
  const enableMutation = api.virtualKeys.enable.useMutation({
    onSuccess: () => utils.virtualKeys.get.invalidate({ organizationId: orgId, id: vkId }),
  });

  const [editing, setEditing] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [revealSecret, setRevealSecret] = useState<{
    name: string;
    secret: string;
  } | null>(null);
  // Manual override for the model written into the "How to use" snippet.
  // Null until the user clicks a provider row in the eligible-MP preview;
  // otherwise the snippet model is derived from the key's first eligible
  // provider (see snippetModel below).
  const [snippetModelOverride, setSnippetModelOverride] = useState<string | null>(null);

  const canUpdate = host.hasPermission("virtualKeys:update");
  const canRotate = host.hasPermission("virtualKeys:rotate");
  const canAttachGuardrails = host.hasPermission("gatewayGuardrails:attach");

  const vk = detailQuery.data;

  // The model shown in the "How to use" snippet: the manual override wins,
  // else the key's first eligible provider in resolver-safe `vendor/model`
  // form (so a self-hosted / custom key shows `custom/<model>`, not the
  // OpenAI-only `gpt-6-luna`). `gpt-6-luna` is only the placeholder shown
  // before the eligible providers resolve.
  const computedDefaultModel = firstEligibleDefaultModel({
    scopes: vk?.scopes ?? [],
    providers: (orgProvidersQuery.data ?? []) as OrgModelProvider[],
    availableProjects,
    organizationId: orgId,
  });
  const snippetModel = snippetModelOverride ?? computedDefaultModel ?? "gpt-6-luna";

  // Guardrails are project-scoped: only a VK reachable from exactly one
  // PROJECT scope has a single guardrail surface to edit.
  const guardrailProject = guardrailProjectOf({
    scopes: vk?.scopes ?? [],
    teams: organization?.teams ?? [],
  });

  const viewTracesHref = tracesHrefFor({ vk, teams: organization?.teams ?? [] });
  // The same link, narrowed to whatever the usage block is showing, so the
  // trace list opens on the requests the table underneath it lists.
  const usageTracesHref = tracesHrefFor({
    vk,
    teams: organization?.teams ?? [],
    model: usageModel,
  });

  const routingPolicyName = routingPolicyQuery.data?.name ?? null;
  // The providers the pinned policy walks, so the panel can mark one the
  // key may hold but dispatch would never reach.
  const routingPolicyProviderIds = stringIdsOf(routingPolicyQuery.data?.modelProviderIds);
  const providersAllowed = (() => {
    const config = vk?.config as VkConfig | null | undefined;
    return config?.providersAllowed ?? null;
  })();

  const guardrailAttachments = ((vk?.config as { guardrailAttachments?: unknown } | null)
    ?.guardrailAttachments ?? []) as {
    direction: "pre" | "post" | "stream_chunk";
    guardrailIds: string[];
  }[];

  const confirmRotate = () =>
    runKeyAction({
      vk,
      organizationId: orgId,
      action: async (vk, organizationId) => {
        const result = await rotateMutation.mutateAsync({
          organizationId,
          id: vk.id,
        });
        setRevealSecret({ name: vk.name, secret: result.secret });
        setRotating(false);
      },
      onFailure: (error) => showErrorToast({ error, fallbackTitle: "Couldn't rotate the key" }),
    });

  const confirmDisable = () =>
    runKeyAction({
      vk,
      organizationId: orgId,
      action: async (vk, organizationId) => {
        await disableMutation.mutateAsync({ organizationId, id: vk.id });
        setDisabling(false);
      },
      onFailure: (error) => showErrorToast({ error, fallbackTitle: "Couldn't disable the key" }),
    });

  const confirmEnable = () =>
    runKeyAction({
      vk,
      organizationId: orgId,
      action: async (vk, organizationId) => {
        await enableMutation.mutateAsync({ organizationId, id: vk.id });
      },
      onFailure: (error) => showErrorToast({ error, fallbackTitle: "Couldn't enable the key" }),
    });

  const confirmRevoke = () =>
    runKeyAction({
      vk,
      organizationId: orgId,
      action: async (vk, organizationId) => {
        await revokeMutation.mutateAsync({ organizationId, id: vk.id });
        setRevoking(false);
      },
      onFailure: (error) => showErrorToast({ error, fallbackTitle: "Couldn't revoke the key" }),
    });

  return (
    <AiGatewayLayout>
      <>
        <PageLayout.Header
          actions={
            vk && (
              <VirtualKeyHeaderActions
                vk={vk}
                viewTracesHref={viewTracesHref}
                canUpdate={canUpdate}
                canRotate={canRotate}
                isEnabling={enableMutation.isPending}
                onEdit={() => setEditing(true)}
                onRotate={() => setRotating(true)}
                onDisable={() => setDisabling(true)}
                onEnable={() => void confirmEnable()}
                onRevoke={() => setRevoking(true)}
              />
            )
          }
        >
          <Box
            flex="1 1 0"
            minWidth="8rem"
            css={{ "& h1": { overflow: "hidden", textOverflow: "ellipsis" } }}
          >
            <PageLayout.Heading>{vk?.name ?? "Virtual key"}</PageLayout.Heading>
          </Box>
        </PageLayout.Header>

        <PageLayout.Container>
          {detailQuery.isLoading && <VirtualKeyDetailSkeleton />}
          {!detailQuery.isLoading && !vk && <Text color="fg.muted">Virtual key not found.</Text>}
          {!detailQuery.isLoading && vk && (
            /* One column, facts first, below xl; from xl the facts sit in a narrow right column. */
            <Grid
              templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 1fr) 380px" }}
              templateAreas={{ base: `"facts" "main"`, xl: `"main facts"` }}
              gap={6}
              alignItems="start"
            >
              <GridItem area="facts" minWidth={0}>
                <VStack align="stretch" gap={6}>
                  <VirtualKeyIdentitySection vk={vk} />
                  <VirtualKeyActivitySection vk={vk} />
                </VStack>
              </GridItem>

              <GridItem area="main" minWidth={0}>
                <VStack align="stretch" gap={6}>
                  <VirtualKeyUsageSnippet model={snippetModel} />

                  <Section title="Scope & routing">
                    <VStack align="stretch" gap={3}>
                      <VirtualKeyOwnershipReadOnly
                        scopes={(vk.scopes ?? []).map((s) => ({
                          scopeType: s.scopeType as "ORGANIZATION" | "TEAM" | "PROJECT",
                          scopeId: s.scopeId,
                        }))}
                        principal={
                          vk.principalUserId && vk.principalUser
                            ? {
                                name: vk.principalUser.name,
                                email: vk.principalUser.email,
                              }
                            : undefined
                        }
                        traceProjectId={vk.traceProjectId ?? null}
                        traceProjectArchived={vk.traceProjectArchived ?? false}
                        viewTracesHref={viewTracesHref}
                        ctx={{
                          organizationName: organization?.name,
                          availableTeams,
                          availableProjects,
                        }}
                      />
                      <HStack>
                        <Text fontSize="sm" color="fg.muted">
                          Routing policy:
                        </Text>
                        <RoutingPolicyValue
                          routingPolicyId={vk.routingPolicyId}
                          routingPolicyName={routingPolicyName}
                        />
                      </HStack>
                      <EligibleModelProvidersSummary
                        scopes={vk.scopes ?? []}
                        organizationId={orgId}
                        organizationName={organization?.name}
                        availableTeams={availableTeams}
                        availableProjects={availableProjects}
                        isLoading={orgProvidersQuery.isLoading}
                        providers={orgProvidersQuery.data ?? []}
                        providersAllowed={providersAllowed}
                      />
                      <Box>
                        <HStack mb={1.5} alignItems="center" gap={2} justifyContent="space-between">
                          <Text fontSize="xs" fontWeight="semibold" color="fg.muted">
                            Allowed model providers
                          </Text>
                          <ConfigureModelProvidersLink scopes={vk.scopes ?? []} />
                        </HStack>
                        <EligibleModelProvidersPreview
                          scopes={vk.scopes ?? []}
                          organizationId={orgId}
                          organizationName={organization?.name}
                          availableTeams={availableTeams}
                          availableProjects={availableProjects}
                          isLoading={orgProvidersQuery.isLoading}
                          providers={orgProvidersQuery.data ?? []}
                          providersAllowed={providersAllowed}
                          routingPolicyProviderIds={routingPolicyProviderIds}
                          selectedModel={snippetModel}
                          onSelectProviderModel={setSnippetModelOverride}
                        />
                      </Box>
                    </VStack>
                  </Section>

                  <GuardrailAttachmentsSection
                    key={vk.id}
                    organizationId={orgId}
                    vkId={vk.id}
                    projectId={guardrailProject?.id ?? null}
                    projectSlug={guardrailProject?.slug ?? null}
                    attachments={guardrailAttachments}
                    revision={vk.revision}
                    canAttach={canAttachGuardrails}
                    onSaved={() => detailQuery.refetch()}
                  />

                  <ConfigurationSection config={vk.config as VkConfig | null} />

                  <UsageSection
                    data={usageQuery.data ?? null}
                    selectedModel={usageModel}
                    onSelectModel={setUsageModel}
                    viewTracesHref={usageTracesHref}
                  />
                </VStack>
              </GridItem>
            </Grid>
          )}
        </PageLayout.Container>
      </>

      {orgId && vk && (
        <VirtualKeyEditDrawer
          organizationId={orgId}
          vk={editing ? vk : null}
          onOpenChange={(open) => {
            if (!open) setEditing(false);
          }}
          onSaved={() => {
            setEditing(false);
            void detailQuery.refetch();
          }}
        />
      )}
      <ConfirmDialog
        open={rotating}
        onOpenChange={setRotating}
        title={`Rotate ${vk?.name ?? "virtual key"}?`}
        message="A fresh secret will be minted and shown once. The current secret keeps working for 24h (grace window) so clients can roll over."
        confirmLabel="Rotate secret"
        tone="warning"
        loading={rotateMutation.isPending}
        onConfirm={confirmRotate}
      />
      <ConfirmDialog
        open={disabling}
        onOpenChange={setDisabling}
        title={`Disable ${vk?.name ?? "virtual key"}?`}
        message="Requests are rejected with a distinct disabled error within seconds. Everything about the key is preserved; enable restores it exactly as it was."
        confirmLabel="Disable key"
        tone="warning"
        loading={disableMutation.isPending}
        onConfirm={confirmDisable}
      />
      <ConfirmDialog
        open={revoking}
        onOpenChange={setRevoking}
        title={`Revoke ${vk?.name ?? "virtual key"}?`}
        message="Clients using this key start receiving 401s within ~60 seconds. This cannot be undone: revoked keys are never reactivated."
        confirmLabel="Revoke key"
        tone="danger"
        loading={revokeMutation.isPending}
        onConfirm={confirmRevoke}
      />
      <VirtualKeySecretReveal
        open={!!revealSecret}
        onClose={() => setRevealSecret(null)}
        keyName={revealSecret?.name ?? ""}
        secret={revealSecret?.secret ?? ""}
        model={snippetModel}
        kind="rotate"
      />
    </AiGatewayLayout>
  );
}

function Section({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  /** Rendered opposite the heading, for a section that leads somewhere. */
  action?: React.ReactNode;
}) {
  return (
    <Box>
      <HStack mb={2}>
        <Heading textStyle="cardTitle">{title}</Heading>
        <Spacer />
        {action}
      </HStack>
      <Separator mb={3} />
      <VStack align="stretch" gap={2}>
        {children}
      </VStack>
    </Box>
  );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <HStack gap={4} align="flex-start">
      <Text fontSize="sm" color="fg.muted" minWidth="140px">
        {label}
      </Text>
      {children}
    </HStack>
  );
}

type VkConfig = {
  modelAliases?: Record<string, string>;
  modelsAllowed?: string[] | null;
  /** Null or absent means every provider the key's scopes reach. */
  providersAllowed?: string[] | null;
  cache?: { mode?: "respect" | "force" | "disable"; ttlS?: number };
  rateLimits?: {
    rpm?: number | null;
    tpm?: number | null;
    rpd?: number | null;
  };
  policyRules?: {
    tools?: { deny?: string[]; allow?: string[] | null };
    mcp?: { deny?: string[]; allow?: string[] | null };
    urls?: { deny?: string[]; allow?: string[] | null };
    models?: { deny?: string[]; allow?: string[] | null };
  };
  guardrails?: {
    pre?: unknown[];
    post?: unknown[];
    streamChunk?: unknown[];
  };
  metadata?: { tags?: string[] };
};

type VkUsageData = {
  totalUsd: string;
  totalRequests: number;
  blockedRequests: number;
  avgUsdPerRequest: string;
  byModel: { model: string; totalUsd: string; requests: number }[];
  byDay: { day: string; totalUsd: string; requests: number }[];
  recentDebits: {
    id: string;
    occurredAt: string;
    model: string;
    providerSlot: string | null;
    amountUsd: string;
    tokensInput: number;
    tokensOutput: number;
    durationMs: number | null;
    status: string;
  }[];
};

function UsageSection({
  data,
  selectedModel,
  onSelectModel,
  viewTracesHref,
}: {
  data: VkUsageData | null;
  /** The model the chips have picked, or null for every model. */
  selectedModel: string | null;
  onSelectModel: (model: string | null) => void;
  viewTracesHref?: string;
}) {
  const action = viewTracesHref ? (
    <Link href={viewTracesHref}>
      <Button variant="outline" size="xs" data-testid="vk-usage-view-traces">
        <Bird size={14} /> View all traces
      </Button>
    </Link>
  ) : null;

  if (!data) {
    return (
      <Section title="Usage (last 30 days)" action={action}>
        <VStack align="stretch" gap={4} data-testid="vk-usage-skeleton">
          <HStack gap={6}>
            {[0, 1, 2].map((index) => (
              <VStack key={index} align="start" gap={2}>
                <Skeleton height="10px" width="72px" />
                <Skeleton height="24px" width="96px" />
              </VStack>
            ))}
          </HStack>
          <Skeleton height="120px" borderRadius="lg" />
        </VStack>
      </Section>
    );
  }
  if (data.totalRequests === 0) {
    return (
      <Section title="Usage (last 30 days)" action={action}>
        <NoDataInfoBlock
          size="line"
          title="No usage in the last 30 days. Send a request through this virtual key and it'll show up here."
        />
      </Section>
    );
  }
  const points = data.byDay.map((p) => ({
    day: p.day,
    spendUsd: Number(p.totalUsd),
    requests: p.requests,
  }));
  return (
    <Section title="Usage (last 30 days)" action={action}>
      <VStack align="stretch" gap={4}>
        <HStack gap={6} wrap="wrap">
          <VkStat label="Total spend" value={`$${Number(data.totalUsd).toFixed(2)}`} />
          <VkStat label="Requests" value={data.totalRequests.toLocaleString()} />
          <VkStat label="Avg $/request" value={formatVkAvgCost(data.avgUsdPerRequest)} />
          {data.blockedRequests > 0 && (
            <VkStat label="Blocked" value={data.blockedRequests.toLocaleString()} tone="red" />
          )}
        </HStack>
        {points.length >= 2 && (
          <Box
            borderWidth="1px"
            borderColor="border.subtle"
            borderRadius="lg"
            padding={3}
            height="180px"
          >
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id="vkSpendFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--chakra-colors-chart-1)" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="var(--chakra-colors-chart-1)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="var(--chakra-colors-border-subtle)"
                  vertical={false}
                />
                <XAxis
                  dataKey="day"
                  tick={{ fontSize: TYPE_SCALE_PX.micro, fill: "var(--chakra-colors-fg-muted)" }}
                  tickFormatter={(d: string) => d.slice(5)}
                  minTickGap={24}
                />
                <YAxis
                  tick={{ fontSize: TYPE_SCALE_PX.micro, fill: "var(--chakra-colors-fg-muted)" }}
                  tickFormatter={(v: number) => `$${v.toFixed(2)}`}
                  width={56}
                />
                <RechartsTooltip
                  formatter={(value, name) =>
                    name === "spendUsd" ? [`$${Number(value).toFixed(4)}`, "Spend"] : [value, name]
                  }
                  labelFormatter={(label) => String(label ?? "")}
                  contentStyle={{ fontSize: TYPE_SCALE_PX.caption }}
                />
                <Area
                  type="monotone"
                  dataKey="spendUsd"
                  stroke="var(--chakra-colors-chart-1)"
                  strokeWidth={2}
                  fill="url(#vkSpendFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </Box>
        )}
        {data.byModel.length > 0 && (
          <VStack align="stretch" gap={1}>
            <Text fontSize="xs" fontWeight="semibold" color="fg.muted">
              Spend by model
            </Text>
            <HStack gap={2} flexWrap="wrap">
              {data.byModel.map((m) => {
                const isSelected = selectedModel === m.model;
                return (
                  <chakra.button
                    key={m.model}
                    type="button"
                    cursor="pointer"
                    data-testid={`vk-usage-model-${m.model}`}
                    aria-pressed={isSelected}
                    onClick={() => onSelectModel(isSelected ? null : m.model)}
                  >
                    <Badge
                      variant={isSelected ? "solid" : "outline"}
                      colorPalette={isSelected ? "orange" : undefined}
                      fontSize="2xs"
                    >
                      {m.model} · ${Number(m.totalUsd).toFixed(2)} · {m.requests}
                    </Badge>
                  </chakra.button>
                );
              })}
            </HStack>
          </VStack>
        )}
        {(data.recentDebits.length > 0 || selectedModel) && (
          <VStack align="stretch" gap={1}>
            <HStack gap={2}>
              <Text fontSize="xs" fontWeight="semibold" color="fg.muted">
                Recent activity
              </Text>
              {selectedModel && (
                <Text fontSize="xs" color="fg.muted" data-testid="vk-usage-model-filter">
                  {selectedModel} only. Click the model again to see all.
                </Text>
              )}
            </HStack>
            {data.recentDebits.length === 0 ? (
              <Text fontSize="xs" color="fg.muted">
                No requests on that model in the last 30 days.
              </Text>
            ) : (
              <ListTable scroll="x" scrollLabel="Recent activity table">
                <ListTable.Header>
                  <ListTable.Row>
                    <ListTable.ColumnHeader>When</ListTable.ColumnHeader>
                    <ListTable.ColumnHeader>Model</ListTable.ColumnHeader>
                    <ListTable.ColumnHeader>Tokens</ListTable.ColumnHeader>
                    <ListTable.ColumnHeader>Amount</ListTable.ColumnHeader>
                    <ListTable.ColumnHeader>Latency</ListTable.ColumnHeader>
                  </ListTable.Row>
                </ListTable.Header>
                <ListTable.Body>
                  {data.recentDebits.slice(0, 10).map((d) => (
                    <ListTable.Row key={d.id}>
                      <ListTable.Cell>
                        <Tooltip content={readableDate(d.occurredAt).toLocaleString()}>
                          <Text fontSize="xs" color="fg.muted">
                            {formatTimeAgo(toEpochMs(d.occurredAt))}
                          </Text>
                        </Tooltip>
                      </ListTable.Cell>
                      <ListTable.Cell>
                        <Code fontSize="xs">{d.model}</Code>
                      </ListTable.Cell>
                      <ListTable.Cell>
                        <Text fontSize="xs" color="fg.muted">
                          {d.tokensInput.toLocaleString()} → {d.tokensOutput.toLocaleString()}
                        </Text>
                      </ListTable.Cell>
                      <ListTable.Cell>
                        <Text fontSize="xs">{formatVkAmount(d.amountUsd)}</Text>
                      </ListTable.Cell>
                      <ListTable.Cell>
                        <Text fontSize="xs" color="fg.muted">
                          {d.durationMs !== null ? `${d.durationMs}ms` : "—"}
                        </Text>
                      </ListTable.Cell>
                    </ListTable.Row>
                  ))}
                </ListTable.Body>
              </ListTable>
            )}
          </VStack>
        )}
      </VStack>
    </Section>
  );
}

/** The detail page while it loads, in the two-column shape it settles into. */
function VirtualKeyDetailSkeleton() {
  return (
    <Grid
      templateColumns={{ base: "minmax(0, 1fr)", xl: "minmax(0, 1fr) 380px" }}
      templateAreas={{ base: `"facts" "main"`, xl: `"main facts"` }}
      gap={6}
      alignItems="start"
      data-testid="vk-detail-skeleton"
    >
      <GridItem area="main">
        <VStack align="stretch" gap={6}>
          <Skeleton height="200px" borderRadius="lg" />
          <SkeletonText noOfLines={4} gap={3} />
        </VStack>
      </GridItem>
      <GridItem area="facts">
        <SkeletonText noOfLines={6} gap={3} />
      </GridItem>
    </Grid>
  );
}

function VkStat({ label, value, tone }: { label: string; value: string; tone?: "red" }) {
  return (
    <VStack align="start" gap={0}>
      <Text fontSize="2xs" color="fg.muted" textTransform="uppercase">
        {label}
      </Text>
      <Text fontSize="xl" fontWeight="semibold" color={tone === "red" ? "fg.error" : undefined}>
        {value}
      </Text>
    </VStack>
  );
}

function formatVkAvgCost(raw: string | number): string {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return "—";
  if (n >= 1) return `$${n.toFixed(4)}`;
  if (n >= 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(6)}`;
}

function formatVkAmount(raw: string | number): string {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return "—";
  if (n >= 1) return `$${n.toFixed(4)}`;
  if (n >= 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(6)}`;
}

function ConfigurationSection({ config }: { config: VkConfig | null }) {
  if (!config) return null;

  const tags = config.metadata?.tags ?? [];
  const cacheMode = config.cache?.mode ?? "respect";
  const rpm = config.rateLimits?.rpm ?? null;
  const rpd = config.rateLimits?.rpd ?? null;
  const aliasCount = Object.keys(config.modelAliases ?? {}).length;

  const blockedCount = (["tools", "mcp", "urls", "models"] as const).reduce((sum, dim) => {
    const bp = config.policyRules?.[dim];
    return sum + (bp?.deny?.length ?? 0);
  }, 0);

  const guardrailCount =
    (config.guardrails?.pre?.length ?? 0) +
    (config.guardrails?.post?.length ?? 0) +
    (config.guardrails?.streamChunk?.length ?? 0);

  const cacheTone = cacheToneFor(cacheMode);

  return (
    <Section title="Configuration">
      {tags.length > 0 && (
        <DetailRow label="Tags">
          <HStack gap={1} flexWrap="wrap">
            {tags.map((t) => (
              <Badge key={t} variant="subtle" colorPalette="gray" fontSize="2xs">
                {t}
              </Badge>
            ))}
          </HStack>
        </DetailRow>
      )}
      <DetailRow label="Cache mode">
        <HStack gap={1}>
          <Badge colorPalette={cacheTone}>{cacheMode}</Badge>
          {cacheMode === "force" && (
            <Text fontSize="xs" color="fg.muted">
              ttl {config.cache?.ttlS ?? 3600}s
            </Text>
          )}
        </HStack>
      </DetailRow>
      <DetailRow label="Rate limits">
        <HStack gap={1} flexWrap="wrap">
          <Badge variant="outline" fontSize="2xs">
            rpm {rpm ?? "∞"}
          </Badge>
          <Badge variant="outline" fontSize="2xs">
            rpd {rpd ?? "∞"}
          </Badge>
        </HStack>
      </DetailRow>
      <DetailRow label="Model aliases">
        {aliasCount === 0 ? (
          <Text fontSize="sm" color="fg.muted">
            —
          </Text>
        ) : (
          <VStack align="start" gap={1}>
            {Object.entries(config.modelAliases ?? {})
              .slice(0, 5)
              .map(([alias, target]) => (
                <HStack key={alias} gap={1} fontSize="xs">
                  <Code fontSize="xs">{alias}</Code>
                  <Text color="fg.muted">→</Text>
                  <Code fontSize="xs">{target}</Code>
                </HStack>
              ))}
            {aliasCount > 5 && (
              <Text fontSize="xs" color="fg.muted">
                + {aliasCount - 5} more (see Edit drawer)
              </Text>
            )}
          </VStack>
        )}
      </DetailRow>
      <DetailRow label="Policy rules">
        {blockedCount === 0 ? (
          <Text fontSize="sm" color="fg.muted">
            —
          </Text>
        ) : (
          <VStack align="start" gap={1}>
            {(["tools", "mcp", "urls", "models"] as const).map((dim) => {
              const deny = config.policyRules?.[dim]?.deny ?? [];
              if (deny.length === 0) return null;
              return (
                <HStack key={dim} gap={1} flexWrap="wrap" fontSize="xs">
                  <Text fontWeight="medium" minWidth="48px">
                    {dim}:
                  </Text>
                  {deny.slice(0, 4).map((pattern) => (
                    <Code key={pattern} fontSize="2xs" colorPalette="red">
                      {pattern}
                    </Code>
                  ))}
                  {deny.length > 4 && <Text color="fg.muted">+ {deny.length - 4} more</Text>}
                </HStack>
              );
            })}
          </VStack>
        )}
      </DetailRow>
      <DetailRow label="Guardrails">
        <Text fontSize="sm" color={guardrailCount > 0 ? undefined : "fg.muted"}>
          {guardrailCount > 0
            ? `${guardrailCount} monitor${guardrailCount > 1 ? "s" : ""} attached (pre/post/stream_chunk)`
            : "—"}
        </Text>
      </DetailRow>
    </Section>
  );
}

export default VirtualKeyDetailPage;

function statusPalette(vk: {
  status: string;
  expiresAt: Parameters<typeof isExpired>[0];
}): "red" | "yellow" | "orange" | "green" {
  if (vk.status === "revoked") return "red";
  if (vk.status === "disabled") return "yellow";
  if (isExpired(vk.expiresAt)) return "orange";
  return "green";
}

// The name when the reader may read policies, the stored identifier when they
// may not: this page opens on a weaker permission than the policy needs, and
// an identifier is still better than an empty row.
function RoutingPolicyValue({
  routingPolicyId,
  routingPolicyName,
}: {
  routingPolicyId: string | null;
  routingPolicyName: string | null;
}) {
  if (!routingPolicyId) {
    return (
      <Text fontSize="sm" color="fg.muted">
        default cascade, all eligible providers in priority order
      </Text>
    );
  }
  if (routingPolicyName) {
    return (
      <Link
        href={`/gateway/routing-policies?drawer.open=routingPolicy&drawer.policyId=${routingPolicyId}`}
        fontSize="sm"
        data-testid="vk-routing-policy-link"
      >
        {routingPolicyName}
      </Link>
    );
  }
  return (
    <Code fontSize="xs" data-testid="vk-routing-policy-id">
      {routingPolicyId}
    </Code>
  );
}

function cacheToneFor(cacheMode: "respect" | "force" | "disable"): "orange" | "red" | "green" {
  if (cacheMode === "force") return "orange";
  if (cacheMode === "disable") return "red";
  return "green";
}
