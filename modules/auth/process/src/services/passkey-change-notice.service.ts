import type { Logger } from "@langwatch/observability";
import type { UserApi } from "@langwatch/user-contract";

import type { PasskeyChangeMailChannel } from "../channels/passkey-change-mail.channel.ts";
import type { PasskeyRepository } from "../repositories/passkey.repository.ts";

/** Where the notice sends the reader, under the install's public address. */
const SECURITY_SETTINGS_PATH = "/settings/security";

type PasskeyChangeNoticeDeps = {
  mail: PasskeyChangeMailChannel;
  users: Pick<UserApi, "findById">;
  passkeys: Pick<PasskeyRepository, "findById">;
  publicBaseUrl: string | undefined;
  logger: Logger;
};

/**
 * Emails the account owner when a passkey is added to or removed from their account, whoever
 * asked for the change. The change has already happened, so a notice that cannot be sent is
 * logged and never fails it. specs: modules/auth/specs/recent-sign-in.feature
 */
export class PasskeyChangeNoticeService {
  static create(deps: PasskeyChangeNoticeDeps): PasskeyChangeNoticeService {
    return new PasskeyChangeNoticeService(deps);
  }

  private constructor(private readonly deps: PasskeyChangeNoticeDeps) {}

  /** The passkey with this id and its name, read before it is removed; empty when it is gone. */
  async findPasskeys({ passkeyId }: { passkeyId: string }): Promise<{ name: string | null }[]> {
    const passkeys = await this.deps.passkeys.findById({ id: passkeyId });
    return passkeys.map(({ name }) => ({ name }));
  }

  async notify({
    userId,
    change,
    passkeyName,
  }: {
    userId: string;
    change: "added" | "removed";
    passkeyName: string | null;
  }): Promise<void> {
    try {
      const user = await this.deps.users.findById({ id: userId });
      if (!user?.email) {
        this.deps.logger.warn(
          { change },
          "a passkey changed on an account with no address to tell",
        );
        return;
      }
      await this.deps.mail.sendPasskeyChange({
        email: user.email,
        change,
        passkeyName,
        securityUrl: this.securityUrl(),
      });
    } catch (error) {
      this.deps.logger.error(
        { error, change },
        "could not email the account owner about a passkey change; the change itself stands",
      );
    }
  }

  private securityUrl(): string | null {
    const base = this.deps.publicBaseUrl;
    return base ? new URL(SECURITY_SETTINGS_PATH, base).toString() : null;
  }
}
