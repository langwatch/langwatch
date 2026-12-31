/**
 * paymentsim, the local Stripe stand-in built from cmd/paymentsim, for a live worker suite: the
 * suite boots its worker on `environment`, then names what receives Stripe's signed deliveries.
 * @see specs/setup/payment-simulator.feature
 */
import { type ChildProcess, execFile, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { z } from "zod";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const CATALOG = join(REPO_ROOT, "enterprise/modules/billing/contract/src/stripe-catalog.json");
const SECRET_KEY = "sk_test_sim";
const WEBHOOK_SECRET = "whsec_paymentsim";
const START_TIMEOUT_MS = 15_000;

/** Whether paymentsim can be built here. */
export const goPresent = spawnSync("go", ["version"]).status === 0;

const stripeObject = z.looseObject({ id: z.string() });
export type StripeObject = z.infer<typeof stripeObject>;
const stripeEvent = z.looseObject({
  id: z.string(),
  type: z.string(),
  data: z.looseObject({
    object: z.looseObject({ id: z.string().optional(), customer: z.string().nullish() }),
  }),
});
export type StripeEvent = z.infer<typeof stripeEvent>;
const eventList = z.object({ events: z.array(z.object({ event: stripeEvent })) });

export type StripeDelivery = Readonly<{ rawBody: Uint8Array; signature: string }>;
type Receiver = (delivery: StripeDelivery) => Promise<unknown>;

async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await listening(probe);
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function listening(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/** Answers paymentsim as the mounted Stripe callback does: 200 once received, 500 on a refusal. */
function deliveryServer(receive: Receiver): Server {
  return createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const delivery = {
        rawBody: Buffer.concat(chunks),
        signature: String(request.headers["stripe-signature"] ?? ""),
      };
      void receive(delivery)
        .then(() => 200)
        .catch(() => 500)
        .then((status) => response.writeHead(status).end());
    });
  });
}

async function waitUntilUp({ base }: { base: string }): Promise<void> {
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (;;) {
    const up = await fetch(`${base}/healthz`).then(
      (answer) => answer.ok,
      () => false,
    );
    if (up) return;
    if (Date.now() > deadline) throw new Error("paymentsim did not answer in time");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export class LivePaymentsim {
  #receive: Receiver = async () => {
    throw new Error("nothing receives Stripe's deliveries yet");
  };

  private constructor(
    private readonly base: string,
    private readonly stop: { sim?: ChildProcess; server?: Server; buildDir: string },
  ) {}

  static async start(): Promise<LivePaymentsim> {
    const port = await freePort();
    const buildDir = mkdtempSync(join(tmpdir(), "paymentsim-"));
    const paymentsim = new LivePaymentsim(`http://127.0.0.1:${port}`, { buildDir });
    try {
      await paymentsim.#boot({ port, buildDir });
    } catch (error) {
      await paymentsim.close();
      throw error;
    }
    return paymentsim;
  }

  async #boot({ port, buildDir }: { port: number; buildDir: string }): Promise<void> {
    const binary = join(buildDir, "paymentsim");
    await promisify(execFile)("go", ["build", "-o", binary, "./cmd/paymentsim"], {
      cwd: REPO_ROOT,
      timeout: 280_000,
    });
    const server = deliveryServer((delivery) => this.#receive(delivery));
    this.stop.server = server;
    const receiverPort = await listening(server);
    this.stop.sim = spawn(binary, [], {
      cwd: REPO_ROOT,
      stdio: "ignore",
      env: {
        ...process.env,
        PAYMENTSIM_ADDR: `127.0.0.1:${port}`,
        PAYMENTSIM_PUBLIC_URL: this.base,
        PAYMENTSIM_WEBHOOK_URL: `http://127.0.0.1:${receiverPort}/api/webhooks/stripe`,
        PAYMENTSIM_WEBHOOK_SECRET: WEBHOOK_SECRET,
        PAYMENTSIM_CATALOG: CATALOG,
      },
    });
    await waitUntilUp({ base: this.base });
  }

  /** What a worker needs to bill through this paymentsim as LangWatch Cloud does. */
  get environment(): Readonly<Record<string, string>> {
    return {
      IS_SAAS: "true",
      STRIPE_SECRET_KEY: SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      STRIPE_API_BASE: this.base,
    };
  }

  deliverTo(receive: Receiver): void {
    this.#receive = receive;
  }

  /** Stripe's own API, form encoded. */
  async stripe(path: string, form?: Record<string, string>): Promise<StripeObject> {
    const response = await fetch(`${this.base}/v1${path}`, {
      method: form ? "POST" : "GET",
      headers: { authorization: `Bearer ${SECRET_KEY}` },
      ...(form ? { body: new URLSearchParams(form) } : {}),
    });
    return stripeObject.parse(await this.#answered(path, response));
  }

  /** The buyer pays the checkout behind this link. */
  async pay({ url }: { url: string }): Promise<void> {
    const sessionId = new URL(url).pathname.split("/").at(-1) ?? "";
    await this.#control(`/checkout/${sessionId}/complete`, {});
  }

  /** Moves Stripe's clock, which renews every subscription whose period ends on the way. */
  async passDays(days: number): Promise<void> {
    await this.#control("/clock/advance", { seconds: days * 24 * 60 * 60 });
  }

  /** While held, messages are kept for a test to hand over itself; lifting it delivers them. */
  async holdDeliveries(held: boolean): Promise<void> {
    await this.#control("/webhooks/hold", { held });
  }

  /** Every message Stripe has made about the customer, oldest first. */
  async eventsOf({ customerId }: { customerId: string }): Promise<StripeEvent[]> {
    const { events } = eventList.parse(await this.#control("/events"));
    return events
      .map(({ event }) => event)
      .filter((event) => event.data.object.customer === customerId);
  }

  async close(): Promise<void> {
    this.stop.sim?.kill();
    await new Promise<void>((resolve) => {
      if (!this.stop.server) return resolve();
      this.stop.server.close(() => resolve());
      this.stop.server.closeAllConnections();
    });
    rmSync(this.stop.buildDir, { recursive: true, force: true });
  }

  async #control(path: string, body?: unknown): Promise<unknown> {
    const response = await fetch(`${this.base}/_sim/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return this.#answered(path, response);
  }

  async #answered(path: string, response: Response): Promise<unknown> {
    if (!response.ok) {
      throw new Error(`paymentsim ${path} answered ${response.status}: ${await response.text()}`);
    }
    return response.json();
  }
}
