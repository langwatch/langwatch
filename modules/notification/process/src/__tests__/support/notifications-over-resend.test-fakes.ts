/**
 * The real notification module over its memory repositories and its Resend gateway, for a peer's
 * suite that sends mail through `NotificationApi`. Only Resend's own HTTP answer is faked.
 */
import type { NotificationService as NotificationApi } from "@langwatch/notification-contract";
import { ResourceScope } from "@langwatch/process";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import {
  getGlobalDispatcher,
  Headers,
  type HeadersInit,
  MockAgent,
  setGlobalDispatcher,
} from "undici";
import { z } from "zod";

import { NotificationModule } from "../../app/notification.app.ts";
import { MemoryNotificationRepositories } from "../../repositories/memory/memory.notification.repositories.ts";

const resendRequestSchema = z.object({
  from: z.string(),
  to: z.array(z.string()),
  subject: z.string(),
  html: z.string(),
});

/** One email as Resend was asked to deliver it. */
export type DeliveredMail = z.infer<typeof resendRequestSchema>;

/**
 * `NotificationApi` as the notification module answers it, and what Resend delivered. As the
 * vendor does, a request repeating an earlier one's `Idempotency-Key` delivers nothing more.
 */
export async function notificationsOverResend(): Promise<{
  notifications: NotificationApi;
  delivered: readonly DeliveredMail[];
  stop: () => Promise<void>;
}> {
  const resend = resendStandIn();
  const resources = new ResourceScope();
  const secrets = SecretsResolver.over(
    SecretsChain.start({ environment: { RESEND_API_KEY: "re_test" } }).withEnv(),
  );
  const notifications = await NotificationModule.create({
    repositories: MemoryNotificationRepositories.create(),
    dependencies: {},
    config: {
      defaultFrom: "LangWatch <contact@langwatch.test>",
      provider: "resend",
      ses: { enabled: undefined, region: undefined, endpoint: undefined },
      smtp: { host: undefined, port: undefined, user: undefined, secure: undefined },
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
    resources,
    secrets: secrets.scopeTo("notification", Object.values(NotificationModule.secrets)),
  });
  return {
    notifications,
    delivered: resend.delivered,
    stop: async () => {
      await resources.close();
      await resend.stop();
    },
  };
}

/** Resend's send endpoint, answered in this process; any other outbound request is refused. */
function resendStandIn() {
  const delivered: DeliveredMail[] = [];
  const seenKeys = new Set<string>();
  const previous = getGlobalDispatcher();
  const agent = new MockAgent();
  agent.disableNetConnect();
  agent
    .get("https://api.resend.com")
    .intercept({ path: "/emails", method: "POST" })
    .reply(200, ({ headers, body }) => {
      if (typeof body !== "string") throw new TypeError("expected Resend to be sent a JSON body");
      const key = new Headers(headers as HeadersInit).get("idempotency-key");
      if (key === null || !seenKeys.has(key)) {
        delivered.push(resendRequestSchema.parse(JSON.parse(body)));
      }
      if (key !== null) seenKeys.add(key);
      return { id: `message-${delivered.length}` };
    })
    .persist();
  setGlobalDispatcher(agent);
  return {
    delivered,
    stop: async () => {
      setGlobalDispatcher(previous);
      await agent.close();
    },
  };
}
