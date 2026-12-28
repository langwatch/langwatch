import type { AppPage, SignUpBlockedEventData } from "@langwatch/auth-contract";
import { PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import type { EventingCommandSender } from "@langwatch/eventing";
import type { OrganizationUserRole } from "@langwatch/organization-contract";
import { nowInstant } from "@langwatch/time";

import type {
  RecordAppPageOpenedCommandData,
  RecordSessionRenewedCommandData,
  RecordSessionStartedCommandData,
  RecordSignedUpCommandData,
  RecordSignUpBlockedCommandData,
  RecordSsoAutoAddedCommandData,
} from "../eventing/auth-lifecycle.events.ts";

type Sender<Data> = Pick<EventingCommandSender<Data>, "send">;

export type AuthLifecycleSenders = Readonly<{
  recordSessionStarted: Sender<RecordSessionStartedCommandData>;
  recordSsoAutoAdded: Sender<RecordSsoAutoAddedCommandData>;
  recordSignedUp: Sender<RecordSignedUpCommandData>;
  recordAppPageOpened: Sender<RecordAppPageOpenedCommandData>;
  recordSignUpBlocked: Sender<RecordSignUpBlockedCommandData>;
  recordSessionRenewed: Sender<RecordSessionRenewedCommandData>;
}>;

/**
 * Records sign-ups, sessions minted or renewed and domain auto-joins as auth events the worker
 * hands to nurturing (§9). Senders arrive once the pipeline registers; a failed record is
 * reported, never thrown, so a sign-in never fails for want of an announcement.
 */
export class AuthLifecycleNoticeService {
  static create(dependencies: {
    reportError: (error: unknown) => void;
  }): AuthLifecycleNoticeService {
    return new AuthLifecycleNoticeService(dependencies);
  }

  #senders: AuthLifecycleSenders | undefined;

  private constructor(private readonly dependencies: { reportError: (error: unknown) => void }) {}

  connect(senders: AuthLifecycleSenders): void {
    this.#senders = senders;
  }

  /** A new person, for nurturing's PostHog signed_up; auth never holds an analytics client. */
  signedUp(input: Readonly<{ userId: string }>): void {
    this.#send(this.#senders?.recordSignedUp, {
      tenantId: input.userId,
      occurredAt: this.#now(),
      userId: input.userId,
    });
  }

  sessionStarted(input: Readonly<{ userId: string }>): void {
    this.#send(this.#senders?.recordSessionStarted, {
      tenantId: input.userId,
      occurredAt: this.#now(),
      userId: input.userId,
    });
  }

  /** A member used a session Better Auth renewed: their use of the app, at most daily. */
  sessionRenewed(input: Readonly<{ userId: string }>): void {
    this.#send(this.#senders?.recordSessionRenewed, {
      tenantId: input.userId,
      occurredAt: this.#now(),
      userId: input.userId,
    });
  }

  /** A person opened an app page in the browser; ids and the page only. */
  appPageOpened(input: Readonly<{ userId: string; page: AppPage }>): void {
    this.#send(this.#senders?.recordAppPageOpened, {
      tenantId: input.userId,
      occurredAt: this.#now(),
      userId: input.userId,
      page: input.page,
    });
  }

  /** A sign-up auth refused as abuse: ids and enums, never the address (ADR-228). */
  signUpBlocked(input: SignUpBlockedEventData): void {
    this.#send(this.#senders?.recordSignUpBlocked, { tenantId: PLATFORM_TENANT_ID, ...input });
  }

  ssoAutoAdded(
    input: Readonly<{
      userId: string;
      organizationId: string;
      organizationName: string;
      role: OrganizationUserRole;
    }>,
  ): void {
    this.#send(this.#senders?.recordSsoAutoAdded, {
      tenantId: input.organizationId,
      occurredAt: this.#now(),
      userId: input.userId,
      organizationId: input.organizationId,
      organizationName: input.organizationName,
      role: input.role,
    });
  }

  #now(): number {
    return nowInstant().epochMilliseconds;
  }

  #send<Data extends Record<string, unknown>>(sender: Sender<Data> | undefined, data: Data): void {
    if (!sender) {
      this.dependencies.reportError(new Error("auth_lifecycle is not registered in this process"));
      return;
    }
    void Promise.resolve()
      .then(() => sender.send(data))
      .catch((failure: unknown) => this.dependencies.reportError(failure));
  }
}
