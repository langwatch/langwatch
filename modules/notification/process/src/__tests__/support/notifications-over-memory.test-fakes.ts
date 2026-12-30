/**
 * The real notification module over its memory repositories, for a peer's suite: an installation
 * that names an SMTP server, or one that names no way to send mail. Nothing here sends; a suite
 * reads how the installation delivers mail as the module answers it.
 */
import type { NotificationService } from "@langwatch/notification-contract";
import { ResourceScope } from "@langwatch/process";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";

import { NotificationModule } from "../../app/notification.app.ts";
import { MemoryNotificationRepositories } from "../../repositories/memory/memory.notification.repositories.ts";

/** The SMTP server a sending installation names; SMTP is never inferred. Nothing connects. */
const SMTP_SERVER = { provider: "smtp", host: "smtp.mail.test", port: "2525" };

export type NotificationsOverMemory = { notifications: NotificationService };

/** `NotificationService` as the notification module answers it, with or without SMTP. */
export async function notificationsOverMemory({
  sendsEmail,
}: {
  sendsEmail: boolean;
}): Promise<NotificationsOverMemory> {
  const secrets = SecretsResolver.over(SecretsChain.start({ environment: {} })).scopeTo(
    "notification",
    Object.values(NotificationModule.secrets),
  );
  const notifications = await NotificationModule.create({
    repositories: MemoryNotificationRepositories.create(),
    dependencies: {},
    config: {
      defaultFrom: undefined,
      provider: sendsEmail ? SMTP_SERVER.provider : undefined,
      ses: { enabled: undefined, region: undefined, endpoint: undefined },
      smtp: {
        host: sendsEmail ? SMTP_SERVER.host : undefined,
        port: sendsEmail ? SMTP_SERVER.port : undefined,
        user: undefined,
        secure: undefined,
      },
      publicBaseUrl: undefined,
      webPushServiceBase: undefined,
      outboundProxy: {
        HTTPS_PROXY: undefined,
        https_proxy: undefined,
        HTTP_PROXY: undefined,
        http_proxy: undefined,
        NO_PROXY: undefined,
        no_proxy: undefined,
      },
    },
    resources: new ResourceScope(),
    secrets,
  });

  return { notifications };
}
