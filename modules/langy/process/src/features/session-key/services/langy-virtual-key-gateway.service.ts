import type { GatewayApi, GatewayPresentedVirtualKey } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { LANGY_VK_SECRET_NAME, type SecretApi } from "@langwatch/secret-contract";
import { nowInstant } from "@langwatch/time";

import type { LangyVirtualKeyService } from "../../../services/langy-credential.service.ts";

const LANGY_VK_DISPLAY_NAME = "Langy";
const LANGY_VK_DESCRIPTION = "Auto-provisioned virtual key for the Langy in-product assistant.";

const logger = createLogger("langwatch:langy:virtual-key");

interface LangyVirtualKeyGatewayServiceOptions {
  secrets: Pick<SecretApi, "getValues" | "createReserved" | "replaceReserved">;
  gateway: Pick<
    GatewayApi,
    "createVirtualKey" | "findVirtualKeyBySecret" | "revokeManagedVirtualKey"
  >;
}

type ProvisionInput = {
  projectId: string;
  organizationId: string;
  actorUserId: string;
};

type MintedKey = { id: string; secret: string };

/**
 * One gateway key per project, stored under the reserved secret name and minted on first need.
 * A stored key the gateway no longer serves is replaced, so a revoked key cannot fail every turn.
 * A caller whose minted key did not end up stored revokes it and answers the stored one.
 */
export class LangyVirtualKeyGatewayService implements LangyVirtualKeyService {
  private constructor(private readonly options: LangyVirtualKeyGatewayServiceOptions) {}

  static create(options: LangyVirtualKeyGatewayServiceOptions): LangyVirtualKeyGatewayService {
    return new LangyVirtualKeyGatewayService(options);
  }

  /** Checked on every call: one indexed read, beside the session key every turn already mints. */
  async provision(input: ProvisionInput): Promise<string> {
    const stored = await this.options.secrets.getValues({ projectId: input.projectId });
    const existing = stored[LANGY_VK_SECRET_NAME];
    if (!existing) return this.mintFirst(input);

    const key = await this.options.gateway.findVirtualKeyBySecret(existing);
    if (servesTurns(key)) return existing;

    logger.warn(
      { projectId: input.projectId, virtualKeyId: key?.id ?? null, status: key?.status ?? null },
      "Langy's stored virtual key no longer serves; minting a replacement",
    );
    return this.replace(input);
  }

  private async mintFirst(input: ProvisionInput): Promise<string> {
    const minted = await this.mint(input);
    const { value } = await this.options.secrets.createReserved({
      projectId: input.projectId,
      name: LANGY_VK_SECRET_NAME,
      value: minted.secret,
      actorId: input.actorUserId,
    });

    return this.settle({ input, minted, stored: value });
  }

  private async replace(input: ProvisionInput): Promise<string> {
    const minted = await this.mint(input);
    await this.options.secrets.replaceReserved({
      projectId: input.projectId,
      name: LANGY_VK_SECRET_NAME,
      value: minted.secret,
      actorId: input.actorUserId,
    });
    const stored = await this.options.secrets.getValues({ projectId: input.projectId });

    return this.settle({ input, minted, stored: stored[LANGY_VK_SECRET_NAME] });
  }

  /** A racing caller's write won: revoke this call's key so no live key is left unstored. */
  private async settle({
    input,
    minted,
    stored,
  }: {
    input: ProvisionInput;
    minted: MintedKey;
    stored: string | undefined;
  }): Promise<string> {
    if (!stored || stored === minted.secret) return minted.secret;

    await this.options.gateway.revokeManagedVirtualKey({
      id: minted.id,
      organizationId: input.organizationId,
      actorUserId: input.actorUserId,
    });
    return stored;
  }

  private async mint(input: ProvisionInput): Promise<MintedKey> {
    const minted = await this.options.gateway.createVirtualKey({
      organizationId: input.organizationId,
      name: LANGY_VK_DISPLAY_NAME,
      description: LANGY_VK_DESCRIPTION,
      principalUserId: null,
      scopes: [{ scopeType: "PROJECT", scopeId: input.projectId }],
      actorUserId: input.actorUserId,
      purpose: "LANGY",
    });

    return { id: minted.virtualKey.id, secret: minted.secret };
  }
}

/** The gateway door's own refusals: revoked, disabled, expired, or a secret it no longer knows. */
function servesTurns(key: GatewayPresentedVirtualKey | null): boolean {
  if (!key || key.status !== "ACTIVE") return false;

  return !key.expiresAt || key.expiresAt.epochMilliseconds > nowInstant().epochMilliseconds;
}
