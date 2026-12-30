import type {
  GatewayApi,
  GatewayPresentedVirtualKey,
  GatewayVirtualKeyOpsFacts,
} from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import { LANGY_VK_SECRET_NAME, type SecretApi } from "@langwatch/secret-contract";
import { nowInstant } from "@langwatch/time";

import type { LangyVirtualKeyService } from "../../../services/langy-credential.service.ts";

const LANGY_VK_DISPLAY_NAME = "Langy";
const LANGY_VK_DESCRIPTION = "Auto-provisioned virtual key for the Langy in-product assistant.";

interface LangyVirtualKeyGatewayServiceOptions {
  secrets: Pick<SecretApi, "getReserved" | "createReserved" | "replaceReserved">;
  gateway: Pick<
    GatewayApi,
    | "createVirtualKey"
    | "findVirtualKeyBySecret"
    | "findVirtualKeysForProject"
    | "findVirtualKeyOpsFacts"
    | "revokeManagedVirtualKey"
  >;
  /** Where the replacement warnings go; the Langy virtual-key logger by default. */
  logger?: Pick<Logger, "warn">;
}

type ProvisionInput = {
  projectId: string;
  organizationId: string;
  actorUserId: string;
};

type MintedKey = { id: string; secret: string };

/** `won` is whether the stored value is this call's own minted secret. */
type StoredLangyKey = { secret: string; won: boolean };

/** The gateway verdict on the stored key; a dead one carries the key when the gateway knows it. */
type StoredKeyCheck =
  | { kind: "serving" }
  | { kind: "unknown" }
  | { kind: "dead"; key?: GatewayPresentedVirtualKey };

/**
 * One gateway key per project, stored under the reserved secret name and minted on first need.
 * A stored key the gateway no longer serves is replaced, so a revoked key cannot fail every turn.
 * A key this turn minted but did not store, or a replaced key not yet revoked, is revoked.
 */
export class LangyVirtualKeyGatewayService implements LangyVirtualKeyService {
  private constructor(
    private readonly options: LangyVirtualKeyGatewayServiceOptions,
    private readonly logger: Pick<Logger, "warn">,
  ) {}

  static create(options: LangyVirtualKeyGatewayServiceOptions): LangyVirtualKeyGatewayService {
    return new LangyVirtualKeyGatewayService(
      options,
      options.logger ?? createLogger("langwatch:langy:virtual-key"),
    );
  }

  /** Checked on every call: one indexed read, beside the session key every turn already mints. */
  async provision(input: ProvisionInput): Promise<string> {
    const reading = await this.options.secrets.getReserved({
      projectId: input.projectId,
      name: LANGY_VK_SECRET_NAME,
    });
    if (reading.state === "absent") return this.mintFirst(input);
    if (reading.state === "unreadable") return this.replaceUnreadable(input);

    const existing = reading.value;
    const check = await this.inspectStoredKey({ projectId: input.projectId, secret: existing });
    if (check.kind !== "dead") return existing;

    this.logger.warn(
      { projectId: input.projectId, virtualKeyId: check.key?.id, status: check.key?.status },
      "Langy's stored virtual key no longer serves; minting a replacement",
    );
    const { secret: replacement } = await this.replace({ input, replacing: existing });
    // A disabled or expired key is not revoked yet: close it so it cannot be re-enabled.
    if (check.key && check.key.status !== "REVOKED") {
      await this.revokeQuietly({
        input,
        id: check.key.id,
        because: "Could not revoke the Langy key this turn replaced",
      });
    }

    return replacement;
  }

  /** The old key cannot be found from an unreadable row, so the project's strays are swept. */
  private async replaceUnreadable(input: ProvisionInput): Promise<string> {
    this.logger.warn(
      { projectId: input.projectId },
      "Our encryption key cannot open the stored Langy key; minting a replacement",
    );
    const replacement = await this.replace({ input, replacing: null });
    // A losing turn's key is already revoked; the winner's own sweep covers the strays.
    if (replacement.won) await this.revokeOrphans({ input, keptSecret: replacement.secret });

    return replacement.secret;
  }

  /** Revokes the live Langy keys created at or before the stored one. Never fails the turn. */
  private async revokeOrphans({
    input,
    keptSecret,
  }: {
    input: ProvisionInput;
    keptSecret: string;
  }): Promise<void> {
    const { gateway } = this.options;
    try {
      const kept = await gateway.findVirtualKeyBySecret(keptSecret);
      if (!kept) {
        this.logger.warn(
          { projectId: input.projectId },
          "Could not find the stored Langy key to sweep",
        );
        return;
      }
      const refs = await gateway.findVirtualKeysForProject({
        organizationId: input.organizationId,
        projectId: input.projectId,
      });
      const keptRef = refs.find((ref) => ref.id === kept.id);
      if (!keptRef) {
        this.logger.warn(
          { projectId: input.projectId },
          "Could not find the stored Langy key to sweep",
        );
        return;
      }
      // A key newer than the stored one may have been stored by a later turn; ties are swept.
      const older = new Set(
        refs
          .filter((ref) => ref.id !== kept.id && ref.createdAt <= keptRef.createdAt)
          .map(({ id }) => id),
      );
      const facts = await gateway.findVirtualKeyOpsFacts({ ids: [...older] });
      const { organizationId, projectId } = input;
      const orphans = facts.filter(
        (key) =>
          isThisProjectsLangyKey({ key, organizationId, projectId }) && key.status !== "REVOKED",
      );
      for (const orphan of orphans) {
        await this.revokeQuietly({
          input,
          id: orphan.id,
          because: "Could not revoke a Langy key the unreadable row left behind",
        });
      }
    } catch (error) {
      this.logger.warn(
        { projectId: input.projectId, error },
        "Could not sweep the project's old Langy keys",
      );
    }
  }

  /** A throwing lookup is not a dead key: keep the stored one; the door refuses it if dead. */
  private async inspectStoredKey({
    projectId,
    secret,
  }: {
    projectId: string;
    secret: string;
  }): Promise<StoredKeyCheck> {
    try {
      const key = await this.options.gateway.findVirtualKeyBySecret(secret);
      if (key && servesTurns({ key })) return { kind: "serving" };

      return key ? { kind: "dead", key } : { kind: "dead" };
    } catch (error) {
      this.logger.warn(
        { projectId, error },
        "Could not check Langy's stored virtual key; keeping it",
      );
      return { kind: "unknown" };
    }
  }

  private async mintFirst(input: ProvisionInput): Promise<string> {
    const { secret } = await this.mintAndStore({
      input,
      write: (value) =>
        this.options.secrets.createReserved({
          projectId: input.projectId,
          name: LANGY_VK_SECRET_NAME,
          value,
          actorId: input.actorUserId,
        }),
    });

    return secret;
  }

  private replace({
    input,
    replacing,
  }: {
    input: ProvisionInput;
    replacing: string | null;
  }): Promise<StoredLangyKey> {
    return this.mintAndStore({
      input,
      write: (value) =>
        this.options.secrets.replaceReserved({
          projectId: input.projectId,
          name: LANGY_VK_SECRET_NAME,
          value,
          replacing,
          actorId: input.actorUserId,
        }),
    });
  }

  /** A key whose store failed is revoked, unless the write landed or that cannot be told. */
  private async mintAndStore({
    input,
    write,
  }: {
    input: ProvisionInput;
    write: (value: string) => Promise<{ value: string }>;
  }): Promise<StoredLangyKey> {
    const minted = await this.mint(input);
    let stored: string;
    try {
      stored = (await write(minted.secret)).value;
    } catch (error) {
      if (await this.landedDespite({ input, minted, error })) {
        return { secret: minted.secret, won: true };
      }
      await this.revokeQuietly({
        input,
        id: minted.id,
        because: "Could not revoke the Langy key this turn minted and failed to store",
      });
      throw error;
    }
    if (stored === minted.secret) return { secret: stored, won: true };

    // A racing caller's write won: revoke this call's key so no live key is left unstored.
    await this.revokeQuietly({
      input,
      id: minted.id,
      because: "Could not revoke the Langy key this turn minted and did not store",
    });
    return { secret: stored, won: false };
  }

  /**
   * A write can commit and then throw. True when the row holds the minted secret; a re-read
   * that fails rethrows the original error with the key left live, as a stray beats a dead key.
   */
  private async landedDespite({
    input,
    minted,
    error,
  }: {
    input: ProvisionInput;
    minted: MintedKey;
    error: unknown;
  }): Promise<boolean> {
    const fields = { projectId: input.projectId, virtualKeyId: minted.id, error };
    let landed: boolean;
    try {
      const reading = await this.options.secrets.getReserved({
        projectId: input.projectId,
        name: LANGY_VK_SECRET_NAME,
      });
      landed = reading.state === "readable" && reading.value === minted.secret;
    } catch {
      this.logger.warn(fields, "Could not tell whether the Langy key was stored; leaving it live");
      throw error;
    }
    if (landed) this.logger.warn(fields, "A Langy key write threw after it was stored; keeping it");

    return landed;
  }

  private async revokeQuietly({
    input,
    id,
    because,
  }: {
    input: ProvisionInput;
    id: string;
    because: string;
  }): Promise<void> {
    try {
      await this.options.gateway.revokeManagedVirtualKey({
        id,
        organizationId: input.organizationId,
        actorUserId: input.actorUserId,
      });
    } catch (error) {
      this.logger.warn({ projectId: input.projectId, virtualKeyId: id, error }, because);
    }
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

/**
 * The slot `mint` fills: no user, one PROJECT scope. The gateway lists other organisations'
 * keys and keys that only trace into the project, so every field is load-bearing.
 */
function isThisProjectsLangyKey({
  key,
  organizationId,
  projectId,
}: {
  key: GatewayVirtualKeyOpsFacts;
  organizationId: string;
  projectId: string;
}): boolean {
  const [scope, ...extra] = key.scopes;

  return (
    key.organizationId === organizationId &&
    key.purpose === "LANGY" &&
    key.principalUserId === null &&
    extra.length === 0 &&
    scope?.scopeType === "PROJECT" &&
    scope.scopeId === projectId
  );
}

/** The gateway door's own refusals: revoked, disabled, expired, or a secret it no longer knows. */
function servesTurns({ key }: { key: GatewayPresentedVirtualKey }): boolean {
  if (key.status !== "ACTIVE") return false;

  return !key.expiresAt || key.expiresAt.epochMilliseconds > nowInstant().epochMilliseconds;
}
