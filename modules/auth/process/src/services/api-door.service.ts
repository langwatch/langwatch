import { LEGACY_PROJECT_KEY_SCOPE_FLAGS } from "@langwatch/api-key-contract";
import type { Entitlements, ReviewSubject } from "@langwatch/api/access";
import type { ApiDoor, RestCaller, RestIdentity } from "@langwatch/api/hosting";
import {
  ForbiddenError,
  OWNERLESS_PROJECT_KEY_PROOF_CODE_PATH,
  recordKeyCredential,
  recordOrganizationCredential,
  recordProjectCredential,
  routeTemplateOf,
} from "@langwatch/api/rest";
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import { AccountUnderReviewError, type AuthApi } from "@langwatch/auth-contract";
import {
  PermissionDeniedError,
  type Actor,
  type Authorization,
  type AuthzDeclaredScopeId,
} from "@langwatch/authorization";
import {
  AuthzScopeNotFoundError,
  type AuthzApi,
  type AuthzPrincipalRef,
} from "@langwatch/authz-contract";
import {
  EnterprisePlanRequiredError,
  isEnterpriseTier,
  type EntitlementApi,
} from "@langwatch/entitlement-contract";
import {
  IdentityMfaEnrollmentRequiredError,
  type IdentityApi,
  type OrganizationMfaStanding,
} from "@langwatch/identity-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { UserApi } from "@langwatch/user-contract";

import { ApiDoorAuditService } from "./api-door-audit.service.ts";
import { ApiDoorEmailConfirmationService } from "./api-door-email-confirmation.service.ts";
import {
  ApiRestCredentialsService,
  type ApiRestCredentialPeers,
  type ApiKeyDoorCredential,
  type ApiOrganizationCredential,
  type ApiProjectCredential,
} from "./api-rest-credentials.service.ts";
import { BrowserSessionVerificationService } from "./browser-session-verification.service.ts";

/** Main's refusal for a plan without the webhook platform, byte for byte. */
const WEBHOOK_ENDPOINTS_REFUSAL =
  "The billing events API is an enterprise feature; this organization's plan does not include it.";

export type ApiDoorPeers = Readonly<{
  sessions: Pick<AuthApi, "verifyBrowserSession" | "resolveBrowserSession">;
  /** Whether this deployment offers two-step verification; off, the gate asks nothing. */
  twoStep: Pick<AuthApi, "offersTwoStepVerification">;
  /** Where one person stands with one organization's second-factor requirement (Q184). */
  identity: Pick<IdentityApi, "getOrganizationMfaStanding">;
  apiKeys: ApiRestCredentialPeers["apiKeys"];
  /** Where a project-bound CLI access token is read back to its person and project. */
  cliProjects: ApiRestCredentialPeers["cliProjects"];
  /** The decisions both transports authorize through, and the key ceilings the key doors ask. */
  authz: Pick<
    ApiDoor["authz"],
    "getDecision" | "getProjectAnyDecision" | "checkScopeLineage" | "getSessionVersion"
  > &
    ApiRestCredentialPeers["authz"] &
    Pick<AuthzApi, "getScope" | "can" | "authorize" | "authorizeInternal">;
  /** Also the email check's confirmed member (ADR-220) and the review hold's answers (ADR-223). */
  organizations: Pick<
    OrganizationApi,
    | "getSettings"
    | "getOrganizationIdByTeamId"
    | "findPersonalTeamOwners"
    | "holdsConfirmedMember"
    | "isUnderReview"
    | "isOrganizationUnderReview"
  >;
  /** Whose address is confirmed, for the door's email check (ADR-220). */
  users: Pick<UserApi, "findById">;
  /** Whether this installation sends email at all; with none, nobody is refused (ADR-220). */
  mail: Pick<NotificationService, "getMailDelivery">;
  entitlements: Pick<EntitlementApi, "getActivePlan">;
  auditLog: Pick<AuditLogApi, "record">;
  featureFlags: ApiRestCredentialPeers["featureFlags"];
  legacyKeyLogger?: ApiRestCredentialPeers["legacyKeyLogger"];
}>;

/** The API door auth binds for the process: who is calling, and what they may do (record §8). */
export class ApiDoorService {
  static create(peers: ApiDoorPeers): ApiDoorService {
    return new ApiDoorService(peers);
  }

  readonly #peers: ApiDoorPeers;
  readonly #credentials: ApiRestCredentialsService;
  readonly #sessions: BrowserSessionVerificationService;
  readonly #audit: ApiDoorAuditService;
  readonly #emailConfirmation: ApiDoorEmailConfirmationService;
  readonly #callerCredentials = new WeakMap<RestCaller, ApiOrganizationCredential["resolved"]>();
  readonly #projectCredentials = new WeakMap<RestCaller, ApiProjectCredential>();
  /** The route each project caller came in on, as `METHOD /path/:param`. */
  readonly #projectRoutes = new WeakMap<RestCaller, string>();
  readonly #standings = new Map<string, Promise<OrganizationMfaStanding>>();

  private constructor(peers: ApiDoorPeers) {
    this.#peers = peers;
    this.#credentials = ApiRestCredentialsService.create({
      apiKeys: peers.apiKeys,
      authz: peers.authz,
      cliProjects: peers.cliProjects,
      organizations: peers.organizations,
      featureFlags: peers.featureFlags,
      ...(peers.legacyKeyLogger ? { legacyKeyLogger: peers.legacyKeyLogger } : {}),
    });
    this.#sessions = BrowserSessionVerificationService.create({ sessions: peers.sessions });
    this.#audit = ApiDoorAuditService.create({ authz: peers.authz, auditLog: peers.auditLog });
    this.#emailConfirmation = ApiDoorEmailConfirmationService.create({
      users: peers.users,
      organizations: peers.organizations,
      mail: peers.mail,
      audit: this.#audit,
    });
  }

  door(): ApiDoor {
    return {
      sessions: async (request) => {
        const answer = await this.#sessions.verify(request);
        return answer.kind === "caller" ? answer.caller : null;
      },
      authz: this.#authorize(),
      identities: {
        project: this.#projectDoor(),
        organization: this.#organizationDoor(),
        api_key: this.#keyDoor(),
      },
      entitlements: this.#planEntitlements(),
      audit: { rest: this.#audit.restAudit(), trpc: this.#audit.trpcAudit() },
    };
  }

  /** The decisions both transports ask, and the platform grant asked of the operator (E4). */
  #authorize(): Required<ApiDoor["authz"]> {
    const authz = this.#peers.authz;

    return {
      getDecision: (input) => authz.getDecision(input),
      getProjectAnyDecision: (input) => authz.getProjectAnyDecision(input),
      checkScopeLineage: (input) => authz.checkScopeLineage(input),
      getSessionVersion: (input) => authz.getSessionVersion(input),
      getPlatformDecision: async ({ userId, permission }) => ({
        permitted: await authz.can({
          principal: { type: "user", id: userId },
          permission,
          scope: { type: "platform" },
        }),
      }),
      organizationOf: async (scope) => (await this.#audit.findOrganizationIds(scope))[0] ?? null,
      projectKindOf: (projectId) => this.#projectKindOf(projectId),
      authorization: (input) => this.#mintProof(input),
      assertSecondFactor: (input) => this.#assertSecondFactor(input),
      assertEmailConfirmed: (input) => this.#emailConfirmation.assertEmailConfirmed(input),
      assertReviewSettled: (input) => this.#assertReviewSettled(input),
    };
  }

  /**
   * The review hold: a gated declaration waits until organization accepts the account. A credential
   * mint asks it fail-closed, so a review that cannot be read holds it; a declaration that runs
   * code asks it with the runner gate (ADR-223 decision 3).
   */
  async #assertReviewSettled(subject: ReviewSubject): Promise<void> {
    const { organizations } = this.#peers;
    const failClosed = subject.failClosed === true;
    const runsCode = subject.runsCode === true;
    const held =
      "userId" in subject
        ? await organizations.isUnderReview({ userId: subject.userId, failClosed, runsCode })
        : await organizations.isOrganizationUnderReview({
            organizationId: subject.organizationId,
            failClosed,
            runsCode,
          });
    if (held) throw new AccountUnderReviewError();
  }

  /** A project's kind, read with its scope (ADR-177); an unknown project has none. */
  async #projectKindOf(projectId: string): Promise<string | null> {
    const resolved = await this.#peers.authz.getScope({ projectId }).catch((error: unknown) => {
      if (AuthzScopeNotFoundError.is(error)) return null;
      throw error;
    });

    return resolved?.type === "project" ? (resolved.kind ?? null) : null;
  }

  /** The route's sealed proof, minted by AuthzApi.authorize after the door admitted the call. */
  async #mintProof({
    actor,
    permission,
    projectId,
    purpose,
  }: Parameters<NonNullable<ApiDoor["authz"]["authorization"]>>[0]): Promise<Authorization> {
    const { authz } = this.#peers;
    if (actor.type === "internal" && actor.codePath === OWNERLESS_PROJECT_KEY_PROOF_CODE_PATH) {
      return authz.authorizeInternal({ actor, projectId, permission, purpose });
    }
    const scope = await authz.getScope({ projectId });
    if (scope.type !== "project") throw new Error(`${projectId} resolved to no project`);

    const { authorization } = await authz.authorize({
      principal: proofPrincipalOf({ actor, permission, projectId }),
      permission,
      scope,
      proof: { actor, purpose },
    });
    if (!authorization) throw new Error("authz minted no proof for a project read");

    return authorization;
  }

  /**
   * Main's mfa-gate: the flag before any read, the standing next, and only a refusal pays for
   * the personal-workspace read, since nobody's own workspace is held by an employer's rule.
   */
  async #assertSecondFactor({
    userId,
    sessionId,
    organizationId,
    scope,
  }: Parameters<NonNullable<ApiDoor["authz"]["assertSecondFactor"]>>[0]): Promise<void> {
    if (!this.#peers.twoStep.offersTwoStepVerification()) return;

    const standing = await this.#standing({ userId, sessionId, organizationId });
    if (standing.satisfaction.satisfied) return;
    if (await this.#isPersonal({ organizationId, scope })) return;

    throw new IdentityMfaEnrollmentRequiredError(
      `organization ${organizationId} requires a second factor and ${userId} cannot yet prove one`,
    );
  }

  /**
   * A batch over several scopes of one organization reads the standing once: concurrent askers
   * share one read, and nothing is kept after it settles, so a later request reads afresh. Only
   * the standing is shared; the scope-dependent exemption stays with each asker.
   */
  #standing({
    userId,
    sessionId,
    organizationId,
  }: {
    userId: string;
    sessionId: string | null;
    organizationId: string;
  }): Promise<OrganizationMfaStanding> {
    const key = JSON.stringify([userId, sessionId, organizationId]);
    const known = this.#standings.get(key);
    if (known) return known;

    const read = this.#peers.identity
      .getOrganizationMfaStanding({ userId, organizationId, sessionId })
      .finally(() => this.#standings.delete(key));
    this.#standings.set(key, read);

    return read;
  }

  /** A personal project always hangs from its owner's personal team, so the team answers. */
  async #isPersonal({
    organizationId,
    scope,
  }: {
    organizationId: string;
    scope: Readonly<{ tier: "organization" | "project" | "team"; id: string }>;
  }): Promise<boolean> {
    if (scope.tier === "organization") return false;

    const teamId =
      scope.tier === "team"
        ? scope.id
        : await this.#peers.authz.getScope({ projectId: scope.id }).then(
            (resolved) => (resolved.type === "project" ? resolved.teamId : null),
            (error: unknown) => {
              if (AuthzScopeNotFoundError.is(error)) return null;
              throw error;
            },
          );
    if (teamId === null) return false;

    const personal = await this.#peers.organizations.findPersonalTeamOwners({
      organizationId,
      teamIds: [teamId],
    });

    return personal.length > 0;
  }

  #projectDoor(): RestIdentity {
    return {
      authenticate: async ({ request, permissions, keyKinds, legacyKeyScopes }) =>
        this.#projectCaller(
          request,
          await this.#credentials.authenticate({
            request,
            permissions,
            ...(keyKinds ? { keyKinds } : {}),
            ...(legacyKeyScopes ? { legacyKeyScopes } : {}),
          }),
        ),
      legacyKeyScopes: LEGACY_PROJECT_KEY_SCOPE_FLAGS,
      identify: async ({ request }) =>
        this.#projectCaller(request, await this.#credentials.identify({ request })),
      authorize: ({ caller, permission, target }) => {
        if (target.tier !== "project") {
          throw new Error(
            `The project door answers a route-scoped permission at a project, and ` +
              `"${permission}" was asked at a ${target.tier}`,
          );
        }
        const credential = this.#projectCredentials.get(caller);
        if (!credential) throw new Error("The project door authorized a caller it did not resolve");

        return this.#credentials.authorizeProjectRoute({
          credential,
          permission,
          projectId: target.id,
          route: this.#projectRoutes.get(caller) ?? "unknown route",
        });
      },
    };
  }

  #projectCaller(request: Request, credential: ApiProjectCredential): RestCaller {
    const caller = projectCaller(request, credential);
    this.#projectCredentials.set(caller, credential);
    this.#projectRoutes.set(caller, routeTemplateOf(request));

    return caller;
  }

  #organizationDoor(): RestIdentity {
    return {
      authenticate: async ({ request, permissions }) =>
        this.#organizationCaller(
          request,
          await this.#credentials.authenticateOrganization({ request, permissions }),
        ),
      identify: async ({ request }) =>
        this.#organizationCaller(
          request,
          await this.#credentials.identifyOrganization({ request }),
        ),
      authorize: ({ caller, permission, target }) => {
        if (target.tier !== "project" && target.tier !== "team") {
          throw new Error(
            `The organization door answers a route-scoped permission at a project or a team, ` +
              `and "${permission}" was asked at a ${target.tier}`,
          );
        }
        const credential = this.#callerCredentials.get(caller);
        if (!credential) {
          throw new Error("The organization door authorized a caller it did not resolve");
        }
        if (target.tier === "team") {
          return this.#credentials.authorizeOrganizationTeamRoute({
            credential,
            permission,
            teamId: target.id,
          });
        }

        return this.#credentials.authorizeOrganizationRoute({
          credential,
          permission,
          projectId: target.id,
        });
      },
    };
  }

  #organizationCaller(request: Request, credential: ApiOrganizationCredential): RestCaller {
    recordOrganizationCredential(request, credential.resolved);
    const caller = ownedCaller({
      userId: credential.resolved.userId,
      scope: { tier: "organization", id: credential.resolved.organizationId },
      markUsed: credential.markUsed,
    });
    this.#callerCredentials.set(caller, credential.resolved);

    return caller;
  }

  /** Any API key, with no project demanded: a permission is asked at the key's own reach. */
  #keyDoor(): RestIdentity {
    return {
      authenticate: async ({ request, permissions, reach }) =>
        keyCaller(
          request,
          await this.#credentials.authenticateKey({
            request,
            permissions,
            ...(reach ? { reach } : {}),
          }),
        ),
      identify: async ({ request }) =>
        keyCaller(request, await this.#credentials.identifyKey({ request })),
    };
  }

  /** ADR-201 §9: a project's plan is its organization's, read through the door's own resolver. */
  async #planOrganizationOf(scope: AuthzDeclaredScopeId): Promise<string | undefined> {
    if (scope.tier === "organization") return scope.id;
    if (scope.tier === "team") {
      return this.#peers.organizations.getOrganizationIdByTeamId({ teamId: scope.id });
    }

    return (await this.#audit.findOrganizationIds({ tier: "project", id: scope.id }))[0];
  }

  /** Composed here because authz and organization cannot depend on entitlement without a cycle. */
  #planEntitlements(): Entitlements {
    const { entitlements: plans } = this.#peers;

    return {
      holds: async ({ entitlement, scope }) => {
        const organizationId = await this.#planOrganizationOf(scope);
        if (organizationId === undefined) return false;
        const plan = await plans.getActivePlan({ organizationId });

        // ADR-072: billing events are sold under the webhook platform's own plan flag.
        return entitlement === "webhook_endpoints"
          ? plan.webhookEndpointsEnabled === true
          : isEnterpriseTier(plan.type);
      },
      refusal: ({ entitlement, feature }) =>
        entitlement === "webhook_endpoints"
          ? new ForbiddenError(WEBHOOK_ENDPOINTS_REFUSAL)
          : new EnterprisePlanRequiredError(
              feature ?? "This operation requires an Enterprise plan",
            ),
    };
  }
}

function projectCaller(request: Request, credential: ApiProjectCredential): RestCaller {
  recordProjectCredential(request, credential.resolved);
  const { resolved } = credential;
  if (resolved.type === "apiKey" && resolved.userId === null && resolved.isUnattendedRunKey) {
    return {
      actor: { type: "system", name: "unattendedRun" },
      scope: { tier: "project", id: credential.project.id },
      markUsed: credential.markUsed,
    };
  }

  return ownedCaller({
    userId: credential.resolved.type === "legacyProjectKey" ? null : credential.resolved.userId,
    scope: { tier: "project", id: credential.project.id },
    markUsed: credential.markUsed,
  });
}

function keyCaller(request: Request, credential: ApiKeyDoorCredential): RestCaller {
  recordKeyCredential(request, credential.principal);
  const { principal } = credential;

  return ownedCaller({
    userId: principal.kind === "project" ? null : principal.userId,
    scope: { tier: "organization", id: credential.organizationId },
    markUsed: credential.markUsed,
  });
}

/** A key door's caller: its actor is the key's owning user, or none for an unowned key (§8). */
function ownedCaller({
  userId,
  scope,
  markUsed,
}: {
  userId: string | null;
  scope: RestCaller["scope"];
  markUsed: () => void;
}): RestCaller {
  return { actor: userId ? { type: "user", id: userId } : null, scope, markUsed };
}

/** Whom a door-minted proof is asked for: the person (impersonated, as decided) or the key. */
function proofPrincipalOf({
  actor,
  permission,
  projectId,
}: {
  actor: Actor;
  permission: string;
  projectId: string;
}): AuthzPrincipalRef {
  if (actor.type === "user") return { type: "user", id: actor.id };
  if (actor.type === "api_key") return { type: "apiKey", id: actor.id };
  if (actor.type === "system") {
    throw new PermissionDeniedError({
      permission,
      scope: { type: "project", id: projectId },
      denialReason: "no-grant",
    });
  }
  throw new Error(`a ${actor.type} actor reached a door that mints a route proof`);
}
