import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { CHECKUP_CANARY_API_KEY_NAME, type ApiKeyApi } from "@langwatch/api-key-contract";
import type {
  ConnectStatus,
  LicenseStatus,
  LicensingApi,
} from "@langwatch/enterprise-licensing-contract";
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type {
  ModelProviderApi,
  ModelProviderCredentialVerdict,
} from "@langwatch/model-provider-contract";
import type { NotificationService as NotificationApi } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { gatewayInternalSignatureHeaders } from "@langwatch/process/gateway-internal-signature";
import type { ProjectApi } from "@langwatch/project-contract";
import type {
  StoredObjectApi,
  StoredObjectStorageDestination,
} from "@langwatch/stored-object-contract";
import { nowInstant, toDate } from "@langwatch/time";

import type { CheckupProbeChannel } from "../../../channels/checkup-probe.channel.ts";
import {
  CANARY_KEY_PERMISSIONS,
  CHECKUP_CANARY_KEY,
  CHECKUP_PROJECT_CANARIES,
} from "../../../rules/checkup-canary-key.rules.ts";
import {
  type CheckupConnectView,
  type CheckupFacts,
  type CheckupLicenseView,
  type ControlPlaneProbe,
  type ProviderTestOutcome,
} from "../../../rules/checkup-facts.rules.ts";
import { type UsageReportPeers } from "../../../services/usage-report-collection.service.ts";
import { type UsageReportInstall } from "../../../services/usage-report.service.ts";
import { findCheckupProjectId } from "./checkup-canary-project.service.ts";

export const GATEWAY_PROBE_TIMEOUT_MS = 5_000;
const CANARY_TIMEOUT_MS = 150_000;
/** The gateway's signed route naming where it ships spend, budget and auth traffic. */
const CONTROL_PLANE_PATH = "/internal/control-plane";
const CHECKUP_PROJECT_MISSING =
  "the checkup project is not set up yet: run the upgrade so step ops:checkup-canary-project creates it";

/** Every peer the checkup and the report ask, by the one operation each needs. */
export type OpsCheckupPeers = UsageReportPeers &
  Readonly<{
    organizationDirectory: Pick<OrganizationApi, "listAllIds" | "checkSignUpScreeningGatewayKeys">;
    licensing: UsageReportInstall &
      Pick<LicensingApi, "getLicenseStatus" | "getConnectStatus" | "getConnectServiceAccess">;
    instantEvals: Pick<InstantEvalApi, "getSelfHostedJudgeAccess">;
    providerTests: Pick<ModelProviderApi, "listForOrganization" | "testConnection">;
    projectDirectory: Pick<
      ProjectApi,
      "listByOrganization" | "findInternalIds" | "getOrganizationId"
    >;
    mail: Pick<NotificationApi, "getMailDelivery" | "verifySmtp">;
    storage: Pick<StoredObjectApi, "getStorageDestination" | "probeStorage">;
    lwql: Pick<AnalyticsApi, "findAppFunctionsProvisionable">;
    gateway: Pick<GatewayApi, "getDeploymentAddresses">;
    /** Mints the minimal system key each canary runs with. */
    apiKeys: Pick<ApiKeyApi, "mintRunKey" | "create">;
  }>;

/** The addresses this app is reached at, public first, each once. */

export function storageFacts({
  peers,
  organizationId,
}: {
  peers: OpsCheckupPeers;
  organizationId: string;
}): CheckupFacts["storage"] {
  return {
    findDestination: async () => {
      const projects = await findOldestProjects({
        projects: peers.projectDirectory,
        organizationId,
      });
      return Promise.all(
        projects.map(async ({ id }) =>
          destinationWords(await peers.storage.getStorageDestination({ projectId: id })),
        ),
      );
    },
    probe: async () => {
      const projectId = await findCheckupProjectId({ projects: peers.projectDirectory });
      if (!projectId) throw new Error(CHECKUP_PROJECT_MISSING);
      await peers.storage.probeStorage({ projectId });
    },
  };
}

export function modelProviderFacts({
  peers,
  organizationId,
  requestedBy,
}: {
  peers: OpsCheckupPeers;
  organizationId: string;
  requestedBy: string;
}): Pick<CheckupFacts, "modelProviders" | "modelProviderBudget" | "testModelProvider"> {
  return {
    modelProviders: async () =>
      (await peers.providerTests.listForOrganization({ organizationId }))
        .filter((row) => row.enabled)
        .map((row) => ({ id: row.id, provider: row.provider })),
    // The owner's connection test holds the organization's budget itself.
    modelProviderBudget: async () => undefined,
    testModelProvider: async (row) =>
      providerOutcome(
        await peers.providerTests.testConnection(
          { organizationId, modelProviderId: row.id },
          { id: requestedBy },
        ),
      ),
  };
}

export function canaryFact({
  peers,
  channels,
  publicBaseUrl,
  organizationId,
}: {
  peers: OpsCheckupPeers;
  channels: { probes: CheckupProbeChannel };
  publicBaseUrl: string | undefined;
  organizationId: string;
}): CheckupFacts["canary"] {
  return async (name, params) => {
    const credential = CHECKUP_PROJECT_CANARIES.has(name)
      ? await checkupProjectCredential({ peers })
      : await customerProjectCredential({ peers, organizationId, name });
    if ("refusal" in credential) return { status: 412, body: { message: credential.refusal } };
    const query = new URLSearchParams(params).toString();
    return channels.probes.get({
      url: `${publicBaseUrl ?? ""}/api/health/${name}${query ? `?${query}` : ""}`,
      headers: { "X-Auth-Token": credential.token, "X-Project-Id": credential.projectId },
      timeoutMs: CANARY_TIMEOUT_MS,
    });
  };
}

type CanaryCredential = { projectId: string; token: string } | { refusal: string };

/** A trace canary's own short-lived key on the hidden checkup project; never a customer's. */
async function checkupProjectCredential({
  peers,
}: {
  peers: OpsCheckupPeers;
}): Promise<CanaryCredential> {
  const projectId = await findCheckupProjectId({ projects: peers.projectDirectory });
  if (!projectId) return { refusal: CHECKUP_PROJECT_MISSING };
  const { token } = await peers.apiKeys.create({
    isSystemManaged: true,
    name: CHECKUP_CANARY_API_KEY_NAME,
    description: "Sends and reads back one checkup's canary traces, and expires by itself.",
    userId: null,
    createdByUserId: null,
    organizationId: await peers.projectDirectory.getOrganizationId(projectId),
    permissionMode: "restricted",
    permissions: [...CHECKUP_CANARY_KEY.permissions],
    bindings: [{ role: "CUSTOM", scopeType: "PROJECT", scopeId: projectId }],
    expiresAt: toDate(nowInstant().add({ milliseconds: CHECKUP_CANARY_KEY.ttlMs })),
  });
  return { projectId, token };
}

/** The other canaries reach what a customer configured, so they keep the oldest project. */
async function customerProjectCredential({
  peers,
  organizationId,
  name,
}: {
  peers: OpsCheckupPeers;
  organizationId: string;
  name: keyof typeof CANARY_KEY_PERMISSIONS;
}): Promise<CanaryCredential> {
  const [project] = await findOldestProjects({
    projects: peers.projectDirectory,
    organizationId,
  });
  if (!project) return { refusal: "no project" };
  // A minimal key of the checkup's own, acting as the system: never the project's legacy key.
  const token = await peers.apiKeys.mintRunKey({
    userId: null,
    projectId: project.id,
    permissions: [...CANARY_KEY_PERMISSIONS[name]],
  });
  return { projectId: project.id, token };
}

export function connectFact({
  licensing,
  organizationId,
}: {
  licensing: OpsCheckupPeers["licensing"];
  organizationId: string;
}): CheckupFacts["connect"] {
  return async () => {
    const [status, deployment] = await Promise.all([
      licensing.getConnectStatus({ organizationId }),
      licensing.getConnectDeployment(),
    ]);
    return connectView({
      status,
      hosts: {
        licenseHost: deployment.licenseEndpoint,
        gatewayHost: deployment.gatewayEndpoint,
      },
    });
  };
}

export function appAddresses(candidates: (string | undefined)[]): string[] {
  return [
    ...new Set(
      candidates.filter((url): url is string => typeof url === "string" && url.trim() !== ""),
    ),
  ];
}

/** Where the gateway says its control plane is, or why it would not say. */
export async function probeControlPlane({
  probes,
  baseUrl,
  internalSecret,
}: {
  probes: CheckupProbeChannel;
  baseUrl: string | undefined;
  internalSecret: string | undefined;
}): Promise<ControlPlaneProbe> {
  if (!baseUrl) return { kind: "unreachable", reason: "no gateway" };
  if (!internalSecret) {
    return { kind: "unreachable", reason: "LW_GATEWAY_INTERNAL_SECRET is not set on this app" };
  }
  try {
    const answer = await probes.get({
      url: `${baseUrl.replace(/\/$/, "")}${CONTROL_PLANE_PATH}`,
      headers: gatewayInternalSignatureHeaders({
        secret: internalSecret,
        method: "GET",
        path: CONTROL_PLANE_PATH,
        nowMs: nowInstant().epochMilliseconds,
      }),
      timeoutMs: GATEWAY_PROBE_TIMEOUT_MS,
    });
    if (answer.status < 200 || answer.status >= 300) {
      return { kind: "unreachable", reason: `answered ${answer.status}` };
    }
    const named = extractControlPlaneUrl(answer.body);
    return named
      ? { kind: "ok", controlPlaneBaseUrl: named }
      : { kind: "unreachable", reason: "the answer named no control plane" };
  } catch (error) {
    return { kind: "unreachable", reason: error instanceof Error ? error.message : String(error) };
  }
}

function extractControlPlaneUrl(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("control_plane_base_url" in body)) {
    return undefined;
  }
  return typeof body.control_plane_base_url === "string" ? body.control_plane_base_url : undefined;
}

/** Where stored objects go, in the words the checkup row reads. */
function destinationWords(destination: StoredObjectStorageDestination): string {
  switch (destination.kind) {
    case "s3":
      return `S3 bucket ${destination.bucket}`;
    case "file":
      return `the local path ${destination.root}`;
    case "azure":
      return `Azure container ${destination.container} on ${destination.accountName}`;
  }
}

/** The organization's oldest project, which the canaries run as; empty where it has none. */
async function findOldestProjects({
  projects,
  organizationId,
}: {
  projects: Pick<ProjectApi, "listByOrganization">;
  organizationId: string;
}): Promise<{ id: string }[]> {
  const page = await projects.listByOrganization({
    organizationId,
    page: 1,
    limit: 100,
    includeGovernance: true,
  });
  return page.data
    .toSorted((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
    .slice(0, 1)
    .map((project) => ({ id: project.id }));
}

export function licenseView(status: LicenseStatus): CheckupLicenseView {
  return {
    hasLicense: status.hasLicense,
    valid: status.valid,
    ...("corrupted" in status && status.corrupted !== undefined
      ? { corrupted: status.corrupted }
      : {}),
    ...("expired" in status ? { expired: status.expired } : {}),
    ...("planName" in status ? { planName: status.planName, expiresAt: status.expiresAt } : {}),
    ...("currentMembers" in status
      ? { currentMembers: status.currentMembers, maxMembers: status.maxMembers }
      : {}),
  };
}

function connectView({
  status,
  hosts,
}: {
  status: ConnectStatus;
  hosts: { licenseHost: string; gatewayHost: string };
}): CheckupConnectView {
  if (status.deployment === "off") {
    return { deployment: "off", licensed: false, entitledServices: [], ...hosts };
  }
  return {
    deployment: "on",
    licensed: status.licensed,
    entitledServices: status.entitledServices,
    ...(status.sync.lastSyncAt ? { lastSyncAt: status.sync.lastSyncAt } : {}),
    ...(status.sync.lastError ? { lastSyncError: status.sync.lastError.code } : {}),
    ...hosts,
  };
}

function providerOutcome(verdict: ModelProviderCredentialVerdict): ProviderTestOutcome {
  switch (verdict.outcome) {
    case "verified":
      return { outcome: "verified" };
    case "refused":
      return {
        outcome: "refused",
        code: verdict.domainError.code,
        message: verdict.domainError.code.replace(/_/g, " "),
      };
    default:
      return { outcome: "unchecked", reason: verdict.reason };
  }
}
