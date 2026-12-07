/**
 * The browser side of the device grant: approving a code and ending a session.
 * @see specs/ai-gateway/governance/cli-login.feature
 */

import { AggregateProjectHasNoCredentialError } from "@langwatch/api-key-contract";
import {
  CliDeviceFlowRefusedError,
  approveRequestSchema,
  type CliLoginReach,
} from "@langwatch/auth-contract";
import { ImpersonationCannotMintCredentialError } from "@langwatch/authorization";
import type { FeatureFlagKey, FeatureFlagTarget } from "@langwatch/feature-flag-contract";
import { isAggregateProjectKind } from "@langwatch/project-contract";

import {
  expired,
  posted,
  isProjectGone,
  answer,
  type CliDeviceFlowAnswer,
} from "../rules/cli-device-flow.rules.ts";
import { loginOrganizationOf } from "../rules/cli-login.rules.ts";
import { organizationNameOf, tellApprover } from "./cli-device-approval-notice.service.ts";
import type { CliBrowserSession, CliDeviceFlowCollaborators } from "./cli-device-flow.service.ts";
import type { CliDeviceKeysService } from "./cli-device-keys.service.ts";
import type { CliDeviceLoginService } from "./cli-device-login.service.ts";
import { logout } from "./cli-device-logout.service.ts";
import type { CliDeviceCodeRecord, CliDeviceSessionService } from "./cli-device-session.service.ts";

/** The flag that gates the device-session journey. */
const GOVERNANCE_RELEASE_FLAG: FeatureFlagKey = "release_ui_ai_governance_enabled";

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

/** The record a code names, which must be live and still waiting for its approval. */
async function pendingRecordFor({
  flow,
  userCode,
}: {
  flow: CliDeviceFlowCollaborators;
  userCode: string;
}): Promise<CliDeviceCodeRecord> {
  const record = await flow.sessions().getDeviceCodeByUserCode({
    userCode,
    unknownDescription: "Code not recognised",
  });

  if (expired(record)) throw refused("expired", "Code has expired", 410);

  if (record.status !== "pending") {
    throw refused(
      "already_resolved",
      `Code is in '${record.status}' state — restart langwatch login`,
      409,
    );
  }

  return record;
}

/** Stamps the approval; a code denied or expired since it was read refuses, so nothing follows. */
async function stampApproval({
  flow,
  ...input
}: { flow: CliDeviceFlowCollaborators } & Parameters<
  CliDeviceSessionService["approveDeviceCode"]
>[0]): Promise<void> {
  const { approved } = await flow.sessions().approveDeviceCode(input);
  if (!approved)
    throw refused("already_resolved", "Code is no longer pending, restart langwatch login", 409);
}

/**
 * Refuses unless the caller is an ACTIVE member of the organization they issue a credential for:
 * a membership an admin disabled to reclaim its seat must not approve a device.
 */
async function assertActiveMember({
  flow,
  person,
  organizationId,
}: {
  flow: CliDeviceFlowCollaborators;
  person: CliBrowserSession;
  organizationId: string;
}): Promise<void> {
  const isMember = await flow
    .directory()
    .hasActiveMembership({ userId: person.id, organizationId });
  if (!isMember) throw refused("forbidden", `Not a member of organization ${organizationId}`, 403);
}

/** The refusal for an organization without governance, pointing at project login instead. */
function governanceRequired(): CliDeviceFlowRefusedError {
  return refused(
    "governance_required",
    "AI-tools (device) login needs governance enabled for your organization. " +
      "Re-run `langwatch login` and choose project login. It writes a project API key to your .env.",
    403,
  );
}

/** Refuses where the organization lacks governance, pointing it at project login instead. */
async function assertGovernanceEnabled({
  flow,
  person,
  organizationId,
}: {
  flow: CliDeviceFlowCollaborators;
  person: CliBrowserSession;
  organizationId: string;
}): Promise<void> {
  if (!(await isGovernanceEnabled({ flow, person, organizationId }))) throw governanceRequired();
}

/** The governance release flag for one organization; a flag lookup failure counts as on. */
async function isGovernanceEnabled({
  flow,
  person,
  organizationId,
}: {
  flow: CliDeviceFlowCollaborators;
  person: CliBrowserSession;
  organizationId: string;
}): Promise<boolean> {
  // Governance gate: provisioning a personal workspace/virtual key is a
  // governance-plane capability. Flag defaults ON, so this only fires for
  // organizations without it, pointing them at project login instead.
  const governanceTarget: FeatureFlagTarget = {
    kind: "organization",
    userId: person.id,
    userEmail: person.email ?? undefined,
    organizationId,
  };
  return flow
    .featureFlags()
    .isEnabled(GOVERNANCE_RELEASE_FLAG, governanceTarget)
    .catch(() => true);
}

/**
 * The browser's approval. Approval proves identity and stamps the key
 * SELECTION — it still mints no credential, so an approval never exchanged
 * leaves no row.
 */
async function approve({
  flow,
  keys,
  logins,
  raw,
  headers,
}: {
  flow: CliDeviceFlowCollaborators;
  keys: CliDeviceKeysService;
  logins: CliDeviceLoginService;
  raw: string;
  headers: Headers;
}): Promise<CliDeviceFlowAnswer> {
  const person = await flow.session(headers);

  if (!person) throw refused("unauthorized", "Sign in to continue", 401);

  const parsed = approveRequestSchema.safeParse(posted(raw));

  if (!parsed.success) {
    throw refused("invalid_request", "user_code and organization_id are required", 400);
  }

  const { user_code, organization_id, project_id, reach } = parsed.data;

  // An operator acting as a member holds no grant to issue credentials as them (F05).
  if (person.impersonator) throw new ImpersonationCannotMintCredentialError();

  if (reach) {
    return approveLogin({
      flow,
      logins,
      person,
      userCode: user_code,
      reach,
      home: organization_id,
    });
  }

  if (!organization_id) {
    throw refused("invalid_request", "user_code and organization_id are required", 400);
  }

  await assertActiveMember({ flow, person, organizationId: organization_id });
  const record = await pendingRecordFor({ flow, userCode: user_code });

  // Branch on the credential type the CLI requested at /device-code time.
  // `project_api_key` binds the session to the picked project; it mints no key.
  if ((record.credential_type ?? "device_session") === "project_api_key") {
    return approveProject({ flow, record, person, organizationId: organization_id, project_id });
  }

  await assertGovernanceEnabled({ flow, person, organizationId: organization_id });

  await stampApproval({
    flow,
    deviceCode: record.device_code,
    userId: person.id,
    organizationId: organization_id,
    ...(await keySelectionFor({
      keys,
      record,
      person,
      organizationId: organization_id,
      requested: parsed.data.key_selection,
    })),
  });
  tellApprover({
    flow,
    person,
    record,
    reaches: [await organizationNameOf({ flow, organizationId: organization_id })],
  });

  return answer({ ok: true, organization_id });
}

/** The key selection to stamp; management permissions count only when the CLI asked for them. */
async function keySelectionFor({
  keys,
  record,
  person,
  organizationId,
  requested,
}: {
  keys: CliDeviceKeysService;
  record: CliDeviceCodeRecord;
  person: CliBrowserSession;
  organizationId: string;
  requested: Parameters<CliDeviceKeysService["keySelectionFieldsFor"]>[0]["requested"];
}): ReturnType<CliDeviceKeysService["keySelectionFieldsFor"]> {
  const management =
    record.management === true
      ? await keys.managementPermissionsHeld({ person, organizationId })
      : [];
  return keys.keySelectionFieldsFor({ person, organizationId, requested, management });
}

/**
 * A login across organizations (ADR-212): the parts are planned and checked now, so a refusal
 * stamps nothing; the keys are minted at the exchange. The page's organization anchors the
 * session when the login reaches it, else the first part does.
 */
async function approveLogin({
  flow,
  logins,
  person,
  userCode,
  reach,
  home,
}: {
  flow: CliDeviceFlowCollaborators;
  logins: CliDeviceLoginService;
  person: CliBrowserSession;
  userCode: string;
  reach: CliLoginReach;
  home: string | undefined;
}): Promise<CliDeviceFlowAnswer> {
  const record = await pendingRecordFor({ flow, userCode });
  const isDeviceSession = (record.credential_type ?? "device_session") === "device_session";
  if (record.multi_organization !== true || !isDeviceSession) {
    throw refused(
      "invalid_request",
      "This CLI signs in to one organization at a time. Update the CLI to reach all your organizations.",
      400,
    );
  }

  const plan = await governedPlan({
    flow,
    person,
    reach,
    plan: await logins.planLogin({
      person,
      reach,
      managementRequested: record.management === true,
    }),
  });
  const homeOrganizationId =
    plan.find((part) => part.organization_id === home)?.organization_id ?? plan[0]!.organization_id;

  await stampApproval({
    flow,
    deviceCode: record.device_code,
    userId: person.id,
    organizationId: homeOrganizationId,
    reach,
    loginPlan: plan,
  });
  await logins.auditApproval({
    userId: person.id,
    plan,
    reach,
    management: record.management === true,
  });
  tellApprover({
    flow,
    person,
    record,
    reaches: plan.map((part) => loginOrganizationOf(part).name),
    reachesLaterOrganizations: reach.kind === "all",
  });

  return answer({
    ok: true,
    organization_id: homeOrganizationId,
    organizations: plan.map(loginOrganizationOf),
  });
}

/**
 * Every planned organization must have governance. A login for all organizations leaves out the
 * ones without it; a picked organization or project without it refuses the approval.
 */
async function governedPlan<Part extends Readonly<{ organization_id: string }>>({
  flow,
  person,
  reach,
  plan,
}: {
  flow: CliDeviceFlowCollaborators;
  person: CliBrowserSession;
  reach: CliLoginReach;
  plan: readonly Part[];
}): Promise<Part[]> {
  const governed: Part[] = [];
  for (const part of plan) {
    const enabled = await isGovernanceEnabled({
      flow,
      person,
      organizationId: part.organization_id,
    });
    if (enabled) governed.push(part);
    else if (reach.kind !== "all") throw governanceRequired();
  }
  if (governed.length === 0) throw governanceRequired();
  return governed;
}

/** Refuses a project the person may not back a session with: aggregate, not theirs, or unseen. */
async function assertProjectUsable({
  flow,
  person,
  organizationId,
  project,
}: {
  flow: CliDeviceFlowCollaborators;
  person: CliBrowserSession;
  organizationId: string;
  project: Awaited<
    ReturnType<ReturnType<CliDeviceFlowCollaborators["directory"]>["getLiveProject"]>
  >;
}): Promise<void> {
  // ADR-177 decision 7: an aggregate holds no key to hand out; no grant changes that.
  if (isAggregateProjectKind(project.kind)) {
    const refusal = new AggregateProjectHasNoCredentialError();
    throw refused(refusal.code, refusal.message, 403);
  }

  if (project.isPersonal && project.ownerUserId !== person.id) {
    throw refused(
      "personal_project_not_allowed",
      "Another user's personal project can't back your session. Pick a shared team project, or your own personal workspace.",
      400,
    );
  }

  // A Developer seat (ADR-171) works in its own personal project only; naming the seat tells the
  // person what to pick instead of a role nobody can grant them.
  const ownsPersonalProject = project.isPersonal && project.ownerUserId === person.id;
  if (
    !ownsPersonalProject &&
    (await flow.directory().findActiveMemberRole({ userId: person.id, organizationId })) ===
      "DEVELOPER"
  ) {
    throw refused(
      "developer_seat_personal_only",
      "A Developer seat works in its own personal project only. Pick your personal workspace.",
      400,
    );
  }

  if (!(await flow.canViewProject({ userId: person.id, projectId: project.id }))) {
    throw refused("forbidden", "You do not have access to this project.", 403);
  }
}

/**
 * The picked project, stamped onto the record for `/exchange` to bind the
 * session to. The picker labels personal clearly, so an explicit self-pick is
 * honoured; another person's personal project is refused.
 */
async function approveProject({
  flow,
  record,
  person,
  organizationId,
  project_id,
}: {
  flow: CliDeviceFlowCollaborators;
  record: CliDeviceCodeRecord;
  person: CliBrowserSession;
  organizationId: string;
  project_id: string | undefined;
}): Promise<CliDeviceFlowAnswer> {
  if (!project_id) {
    throw refused(
      "invalid_request",
      "project_id is required when credential_type is project_api_key",
      400,
    );
  }

  // Resolve the picked project: it must live in the chosen organization and not
  // be archived. Authorization is the `project:view` check below, which inspects
  // project-, team- and org-scoped bindings; a spoofed `project_id` from another
  // organization finds nothing here.
  const project = await flow
    .directory()
    .getLiveProject({ projectId: project_id, organizationId })
    .catch((error: unknown) => {
      if (isProjectGone(error)) {
        throw refused("forbidden", "Project not found or unavailable in this organization", 403);
      }
      throw error;
    });

  await assertProjectUsable({ flow, person, organizationId, project });

  await stampApproval({
    flow,
    deviceCode: record.device_code,
    userId: person.id,
    organizationId,
    project: {
      project_id: project.id,
      project_slug: project.slug,
      project_name: project.name,
    },
  });
  tellApprover({
    flow,
    person,
    record,
    reaches: [`${project.name} project in ${await organizationNameOf({ flow, organizationId })}`],
  });

  return answer({
    ok: true,
    kind: "api_key" as const,
    project: { id: project.id, slug: project.slug, name: project.name },
    organization_id: organizationId,
  });
}

/** The browser side of the device grant: approving a code, and ending a session at logout. */
export class CliDeviceApproveService {
  static create({
    flow,
    keys,
    logins,
  }: {
    flow: CliDeviceFlowCollaborators;
    keys: CliDeviceKeysService;
    logins: CliDeviceLoginService;
  }): CliDeviceApproveService {
    return new CliDeviceApproveService(flow, keys, logins);
  }

  private constructor(
    private readonly flow: CliDeviceFlowCollaborators,
    private readonly keys: CliDeviceKeysService,
    private readonly logins: CliDeviceLoginService,
  ) {}

  approveDeviceCode(input: { raw: string; headers: Headers }): Promise<CliDeviceFlowAnswer> {
    return approve({ flow: this.flow, keys: this.keys, logins: this.logins, ...input });
  }

  endSession({ raw }: { raw: string }): Promise<CliDeviceFlowAnswer> {
    return logout({ flow: this.flow, logins: this.logins, raw });
  }
}
