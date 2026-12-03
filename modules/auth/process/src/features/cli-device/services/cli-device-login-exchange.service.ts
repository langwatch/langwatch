/**
 * Redeeming an approved device code for a login across organizations (ADR-212).
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */

import type { clientInfoSchema } from "@langwatch/auth-contract";
import { CliDeviceFlowRefusedError } from "@langwatch/auth-contract";
import { nowInstant } from "@langwatch/time";
import type { z } from "zod";

import {
  answer,
  normalizeDeviceLabel,
  type CliDeviceFlowAnswer,
} from "../rules/cli-device-flow.rules.ts";
import { homeKeyFields } from "../rules/cli-login.rules.ts";
import type { CliDeviceFlowCollaborators } from "./cli-device-flow.service.ts";
import {
  CLI_LOGIN_UNKNOWN_DEVICE_LABEL,
  type CliDeviceKeysService,
} from "./cli-device-keys.service.ts";
import type { CliDeviceLoginService } from "./cli-device-login.service.ts";
import type { CliDeviceCodeRecord } from "./cli-device-session.service.ts";

/** One OAuth refusal, in the two-field shape RFC 8628 clients parse. */
function refused(error: string, description: string, status: number): CliDeviceFlowRefusedError {
  return new CliDeviceFlowRefusedError({
    refusal: { error, error_description: description },
    httpStatus: status,
  });
}

/** The part the session anchors in: the approving organization if still reached, else the first. */
async function homeOf({
  flow,
  record,
  login,
  organization,
}: {
  flow: CliDeviceFlowCollaborators;
  record: CliDeviceCodeRecord;
  login: Awaited<ReturnType<CliDeviceLoginService["mintLogin"]>>["login"];
  organization: Readonly<{ id: string; name: string; slug: string }>;
}) {
  const home =
    login.parts.find((part) => part.organization_id === organization.id) ?? login.parts[0];
  if (!home) {
    await flow.sessions().consumeDeviceCode({ record, alsoPollWindow: true });
    await flow.sessions().releaseExchangeClaim(record.device_code);
    throw refused(
      "access_denied",
      "Your access changed after you approved this login. Run `langwatch login` again.",
      410,
    );
  }
  const homeOrganization =
    home.organization_id === organization.id
      ? organization
      : await flow.directory().getOrganization(home.organization_id);
  return { home, homeOrganization };
}

/**
 * A login across organizations (ADR-212): one key per planned organization the person still
 * belongs to, one session anchored in the home organization, and the `login` field listing
 * every key. The top-level fields stay the home organization's, for older readers.
 */
export async function loginSessionAnswer({
  flow,
  keys,
  logins,
  record,
  user,
  organization,
  endpoint,
  clientInfo,
}: {
  flow: CliDeviceFlowCollaborators;
  keys: CliDeviceKeysService;
  logins: CliDeviceLoginService;
  record: CliDeviceCodeRecord &
    Required<Pick<CliDeviceCodeRecord, "reach" | "login_plan">> & { user_id: string };
  user: Readonly<{ id: string; email: string | null; name: string | null }>;
  organization: Readonly<{ id: string; name: string; slug: string }>;
  endpoint: string;
  clientInfo: z.output<typeof clientInfoSchema>;
}): Promise<CliDeviceFlowAnswer> {
  const sessionStartedAtMs = nowInstant().epochMilliseconds;
  const deviceLabel =
    normalizeDeviceLabel(clientInfo?.device_label ?? clientInfo?.hostname) ??
    CLI_LOGIN_UNKNOWN_DEVICE_LABEL;
  const { login, minted } = await logins.mintLogin({
    userId: user.id,
    reach: record.reach,
    management: record.management === true,
    plan: record.login_plan,
    deviceLabel,
    sessionStartedAtMs,
  });

  const { home, homeOrganization } = await homeOf({ flow, record, login, organization });
  const personalProject = await keys.personalProjectFieldsOf({
    user,
    organization: homeOrganization,
  });

  // Every answer that can fail is read before the code is spent, so a retry can still redeem it.
  const loginAnswer = await logins.answerFor({
    userId: user.id,
    login,
    homeOrganizationId: homeOrganization.id,
    minted,
    personalProject: personalProject.personal_project,
  });

  const session = await flow.sessions().mintSession({
    userId: user.id,
    organizationId: homeOrganization.id,
    clientInfo: { ...clientInfo, session_started_at: sessionStartedAtMs },
    cliApiKeyId: home.api_key_id,
    login,
  });
  await flow.sessions().consumeDeviceCode({ record, alsoPollWindow: true });

  return answer({
    kind: "device_session" as const,
    access_token: session.accessToken,
    token_type: "Bearer" as const,
    expires_in: session.accessTtlSeconds,
    refresh_token: session.refreshToken,
    refresh_expires_in: session.refreshTtlSeconds,
    user: { id: user.id, email: user.email, name: user.name },
    organization: {
      id: homeOrganization.id,
      name: homeOrganization.name,
      slug: homeOrganization.slug,
    },
    ...personalProject,
    ...homeKeyFields(minted.find((key) => key.organizationId === homeOrganization.id)),
    login: loginAnswer,
    endpoint,
  });
}
