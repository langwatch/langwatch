/**
 * The errors our client libraries throw, with `text` where the library puts what it sent or read.
 * Each is made by the library's own class, loaded from the package that depends on it, or by the
 * library against a local server. `shapedLike` builds the ones whose class is not exported.
 */
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { type AddressInfo, createServer as createTcpServer, type Server } from "node:net";

type Loaded = Record<string, any>;

function loaderOf(folder: string): NodeJS.Require {
  return createRequire(new URL(`../../../../${folder}/package.json`, import.meta.url));
}

/** A module a library depends on, resolved from where the library is. */
function under({ from, path }: { from: NodeJS.Require; path: string[] }): Loaded {
  const [name = "", ...rest] = path;
  return rest.length === 0
    ? from(name)
    : under({ from: createRequire(from.resolve(name)), path: rest });
}

const notification = loaderOf("modules/notification/process");
const prisma = loaderOf("packages/prisma-client");
const scenarioChild = loaderOf("apps/scenario-child");

/** An error built by hand, with the fields the library gives its own. */
function shapedLike(message: string, fields: Loaded): Error {
  return Object.assign(new Error(message), fields);
}

/** Whatever a call throws or rejects with. */
async function thrownBy(call: () => unknown): Promise<Error> {
  try {
    await call();
  } catch (error) {
    return error as Error;
  }
  throw new Error("The call did not fail");
}

async function against<T>(input: {
  server: Server;
  call: (port: number) => Promise<T>;
}): Promise<T> {
  const { server, call } = input;
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  try {
    return await call((server.address() as AddressInfo).port);
  } finally {
    await new Promise<void>((closed) => server.close(() => closed()));
  }
}

/** What nodemailer rejects with when the mail server refuses the only recipient. */
export function refusedRecipient(address: string): Promise<Error> {
  const server = createTcpServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.write("220 mail.example.test ESMTP\r\n");
    socket.on("data", (chunk) => {
      const isRecipient = String(chunk).startsWith("RCPT TO");
      const answer = isRecipient ? `550 5.1.1 <${address}> is unknown here` : "250 OK";
      socket.write(`${answer}\r\n`);
    });
  });
  const call = (port: number) =>
    thrownBy(() =>
      notification("nodemailer")
        .createTransport({ host: "127.0.0.1", port, secure: false })
        .sendMail({ from: "alerts@example.test", to: address, subject: "Alert", text: address }),
    );
  return against({ server, call });
}

/** What Slack's webhook client rejects with when Slack answers 404. */
export function refusedWebhook(text: string): Promise<Error> {
  const server = createHttpServer((_request, response) => response.writeHead(404).end(text));
  const { IncomingWebhook } = loaderOf("modules/automation/process")("@slack/webhook") as Loaded;
  return against({
    server,
    call: (port) =>
      thrownBy(() => new IncomingWebhook(`http://127.0.0.1:${port}/${text}`).send({ text })),
  });
}

function mailErrors(text: string): [string, Error][] {
  const { MessageRejected } = notification("@aws-sdk/client-ses") as Loaded;
  const { classes } = under({
    from: notification,
    path: ["@sendgrid/mail", "@sendgrid/client", "@sendgrid/helpers"],
  });
  const { WebPushError } = notification("web-push") as Loaded;
  return [
    [
      "SES",
      new MessageRejected({
        message: `Email address is not verified: ${text}@example.test`,
        $metadata: { httpStatusCode: 400, requestId: "req-1" },
      }),
    ],
    [
      "SendGrid",
      new classes.ResponseError({
        status: 400,
        statusText: "Bad Request",
        headers: {},
        data: { errors: [{ message: text }] },
      }),
    ],
    ["web push", new WebPushError(text, 410, {}, text, `https://push.example.test/${text}`)],
  ];
}

async function fetchErrors(text: string): Promise<[string, Error][]> {
  const { errors, Headers: UndiciHeaders } = notification("undici") as Loaded;
  const mark = { body: text, headers: { "x-echo": text } };
  return [
    ["undici, an answer", new errors.ResponseError(`Refused: ${text}`, 400, mark)],
    ["undici, a header", await thrownBy(() => new UndiciHeaders({ key: `${text}\nend` }))],
    ["fetch, a header", await thrownBy(() => new Headers({ key: `${text}\nend` }))],
    ["fetch, an address", await thrownBy(() => fetch(`//${text}`))],
    ["fetch, a password", await thrownBy(() => new Request(`https://u:${text}@example.test`))],
  ];
}

/** What Prisma's driver throws for Postgres, with the code Postgres gave. */
function driverError(cause: Loaded): Error {
  const { DriverAdapterError } = under({
    from: prisma,
    path: ["@prisma/adapter-pg", "@prisma/driver-adapter-utils"],
  });
  return new DriverAdapterError(cause);
}

/** What Prisma throws around its driver's error. */
export function refusedByPostgres({ code, cause }: { code: string; cause: Loaded }): Error {
  const { PrismaClientKnownRequestError } = prisma("@prisma/client/runtime/client") as Loaded;
  return new PrismaClientKnownRequestError(`The query failed: ${cause.originalMessage}`, {
    code,
    clientVersion: "7.10.0",
    meta: {
      modelName: "Project",
      target: ["projectId", "slug"],
      driverAdapterError: driverError(cause),
    },
  });
}

function storeErrors(text: string): [string, Error][] {
  const { ClickHouseError } = loaderOf("packages/clickhouse-client")(
    "@clickhouse/client",
  ) as Loaded;
  const runtime = prisma("@prisma/client/runtime/client") as Loaded;
  const { DatabaseError } = prisma("pg") as Loaded;
  const sentence = `invalid input syntax for type uuid: "${text}"`;
  const clientVersion = "7.10.0";
  return [
    [
      "ClickHouse",
      new ClickHouseError({ message: sentence, code: "47", type: "UNKNOWN_IDENTIFIER" }),
    ],
    [
      "Prisma, a raw query",
      new runtime.PrismaClientKnownRequestError(sentence, {
        code: "P2010",
        clientVersion,
        meta: { modelName: "Project", target: ["projectId", "slug"], field_value: text },
      }),
    ],
    ["Prisma, an argument", new runtime.PrismaClientValidationError(sentence, { clientVersion })],
    ["Prisma, unknown", new runtime.PrismaClientUnknownRequestError(sentence, { clientVersion })],
    ["Prisma, a panic", new runtime.PrismaClientRustPanicError(sentence, clientVersion)],
    [
      "Prisma's driver, a value out of range",
      driverError({
        originalCode: "22003",
        originalMessage: `value "${text}" is out of range for type integer`,
        kind: "ValueOutOfRange",
      }),
    ],
    [
      "Prisma's driver",
      driverError({
        kind: "postgres",
        code: "22P02",
        severity: "ERROR",
        message: sentence,
      }),
    ],
    [
      "Postgres",
      Object.assign(new DatabaseError(sentence, sentence.length, "error"), {
        severity: "ERROR",
        code: "22P02",
        detail: `Key (email)=(${text}@example.test) already exists.`,
      }),
    ],
  ];
}

async function modelErrors(text: string): Promise<[string, Error][]> {
  const { APICallError } = scenarioChild("@ai-sdk/provider") as Loaded;
  const { ElevenLabsError } = scenarioChild("@elevenlabs/elevenlabs-js") as Loaded;
  const openRouter = loaderOf("modules/model-provider/process").resolve(
    "@openrouter/sdk/models/errors",
  );
  const { OpenRouterDefaultError } = (await import(openRouter)) as Loaded;
  return [
    [
      "the AI SDK",
      new APICallError({
        message: text,
        url: "https://provider.example.test/v1",
        requestBodyValues: { prompt: text },
        statusCode: 400,
        responseHeaders: {},
        responseBody: text,
      }),
    ],
    ["ElevenLabs", new ElevenLabsError({ message: text, statusCode: 422, body: { detail: text } })],
    [
      "OpenRouter",
      new OpenRouterDefaultError(text, {
        response: new Response(text, { status: 400 }),
        request: new Request("https://provider.example.test"),
        body: text,
      }),
    ],
    [
      "OpenAI and Anthropic, in a stream",
      shapedLike(text, {
        status: undefined,
        headers: new Headers({ "x-echo": text }),
        error: { message: text },
        type: "invalid_request_error",
      }),
    ],
    ["Google", shapedLike(JSON.stringify({ error: text }), { name: "ApiError", status: 400 })],
  ];
}

function serviceErrors(text: string): [string, Error][] {
  const { StripeInvalidRequestError } = (
    loaderOf("enterprise/modules/billing/process")("stripe") as Loaded
  ).errors;
  const { GoogleError } = under({
    from: loaderOf("modules/data-privacy/process"),
    path: ["@google-cloud/dlp", "google-gax"],
  });
  const { AuthenticationError } = loaderOf("modules/stored-object/process")(
    "@azure/identity",
  ) as Loaded;
  return [
    [
      "Stripe",
      new StripeInvalidRequestError({
        message: `Invalid email address: ${text}`,
        type: "invalid_request_error",
        code: "email_invalid",
        param: "email",
        statusCode: 400,
        requestId: "req_1",
        headers: {},
      }),
    ],
    [
      "PostHog",
      shapedLike("HTTP error while fetching PostHog: status=400", {
        name: "PostHogFetchHttpError",
        response: new Response(text, { status: 400 }),
      }),
    ],
    [
      "Google Cloud",
      Object.assign(new GoogleError(`3 INVALID_ARGUMENT: ${text}`), { code: 3, details: text }),
    ],
    [
      "Azure",
      new AuthenticationError(
        400,
        JSON.stringify({ error: "invalid_client", error_description: text }),
      ),
    ],
    [
      "node-fetch",
      shapedLike(`request to https://example.test/${text} failed`, {
        name: "FetchError",
        type: "system",
        code: "ECONNRESET",
      }),
    ],
    ["an MCP server", shapedLike(text, { name: "McpError", code: -32_602 })],
  ];
}

/** One error of every client library that sends for us, by the library's name. */
export async function libraryErrors(text: string): Promise<[string, Error][]> {
  return [
    ["nodemailer", await refusedRecipient(`${text}@example.test`)],
    ["Slack", await refusedWebhook(text)],
    ...mailErrors(text),
    ...(await fetchErrors(text)),
    ...storeErrors(text),
    ...(await modelErrors(text)),
    ...serviceErrors(text),
  ];
}

/** Errors of the same libraries about a server or a rule, whose sentences quote nothing sent. */
export function libraryErrorsAboutTheServer(): Error[] {
  const { ReplyError } = loaderOf("packages/redis-client")("ioredis") as Loaded;
  const { PrismaClientKnownRequestError } = prisma("@prisma/client/runtime/client") as Loaded;
  const driverAdapterError = driverError({
    kind: "UniqueConstraintViolation",
    constraint: { fields: ["slug"] },
  });
  return [
    new ReplyError("READONLY You can't write against a read only replica."),
    new PrismaClientKnownRequestError("Unique constraint failed on the fields: (`slug`)", {
      code: "P2002",
      clientVersion: "7.10.0",
      meta: { modelName: "Project", driverAdapterError },
    }),
    new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" }),
    }),
  ];
}
