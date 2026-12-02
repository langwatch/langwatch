import { readFile } from "node:fs/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request } from "node:https";
import { join } from "node:path";

import { GetFunctionCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { createLogger } from "@langwatch/observability";
import type { StaffAccessServerConfig } from "@langwatch/staff-access-contract";
import { z } from "zod";

import {
  kubernetesPodSchema,
  kubernetesReplicaSetSchema,
  kubernetesWorkloadSchema,
  type KubernetesClusterRead,
  type KubernetesNamespaceSnapshot,
  type LambdaFunctionImage,
  type LambdaFunctionsRead,
  type StaffAccessInfraChannel,
} from "../staff-access-infra.channel.ts";

const logger = createLogger("langwatch:staff-access:infra");

/** Where Kubernetes mounts the pod's service account token and the cluster's CA. */
export const SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
/** How long one Kubernetes or Lambda read may take, and how big one Kubernetes answer may be. */
export const INFRA_READ_LIMITS = { timeoutMs: 5_000, maxBodyBytes: 32 * 1024 * 1024 } as const;
/** The Lambda allowlist is config, so a few names; more than this are left out and logged. */
export const MAX_LAMBDA_FUNCTIONS = 50;
const NAMESPACE = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const LAMBDA_ARN =
  /^arn:aws[a-z-]*:lambda:([a-z0-9-]+):\d{12}:function:([A-Za-z0-9_-]{1,64})(?::[A-Za-z0-9_$-]{1,128})?$/;

/** One GET against the Kubernetes API: the status, and the parsed body on a 200. */
export type KubernetesGet = (path: string) => Promise<{ status: number; body: unknown }>;
/** One Lambda GetFunction; throws the SDK's error, whose `name` says why. */
export type LambdaGetFunction = (input: {
  arn: string;
  region: string;
}) => Promise<{ imageUri: string | null; lastModified: string | null }>;

class ClusterRefusal extends Error {
  constructor(readonly state: "forbidden" | "unavailable") {
    super(`kubernetes read ${state}`);
  }
}

/** Reads the cluster with the pod's own service account, and Lambda with the pod's own role. */
export class HttpStaffAccessInfraChannel implements StaffAccessInfraChannel {
  private constructor(
    private readonly deps: Readonly<{
      config: Pick<
        StaffAccessServerConfig,
        | "opsInfraNamespaces"
        | "opsInfraLambdaArns"
        | "kubernetesServiceHost"
        | "kubernetesServicePort"
      >;
      serviceAccountDir: string;
      limits: InfraReadLimits;
      kubernetesGet?: KubernetesGet;
      lambdaGetFunction: LambdaGetFunction;
    }>,
  ) {}

  static create({
    config,
    serviceAccountDir = SERVICE_ACCOUNT_DIR,
    limits = INFRA_READ_LIMITS,
    kubernetesGet,
    lambdaGetFunction = sdkGetFunction({ timeoutMs: limits.timeoutMs }),
  }: {
    config: HttpStaffAccessInfraChannel["deps"]["config"];
    serviceAccountDir?: string;
    limits?: InfraReadLimits;
    kubernetesGet?: KubernetesGet;
    lambdaGetFunction?: LambdaGetFunction;
  }): HttpStaffAccessInfraChannel {
    return new HttpStaffAccessInfraChannel({
      config,
      serviceAccountDir,
      limits,
      lambdaGetFunction,
      ...(kubernetesGet ? { kubernetesGet } : {}),
    });
  }

  async readCluster(): Promise<KubernetesClusterRead> {
    const namespaces = listOf(this.deps.config.opsInfraNamespaces).filter((ns) =>
      NAMESPACE.test(ns),
    );
    const host = this.deps.config.kubernetesServiceHost;
    if (namespaces.length === 0 || host === undefined) return { state: "not_configured" };
    const get = this.deps.kubernetesGet ?? (await this.serviceAccountGet({ host }));
    if (get === null) return { state: "not_configured" };
    try {
      const snapshots = await Promise.all(namespaces.map((ns) => namespaceOf({ get, ns })));
      return { state: "ok", namespaces: snapshots };
    } catch (error) {
      if (error instanceof ClusterRefusal) return { state: error.state };
      logger.warn({ error }, "Kubernetes read failed");
      return { state: "unavailable" };
    }
  }

  async readLambdaFunctions(): Promise<LambdaFunctionsRead> {
    const arns = listOf(this.deps.config.opsInfraLambdaArns);
    const targets = arns.flatMap((arn) => {
      const match = LAMBDA_ARN.exec(arn);
      if (match?.[1] === undefined || match[2] === undefined) {
        logger.error({ index: arns.indexOf(arn) }, "An ops infra Lambda ARN is unusable");
        return [];
      }
      return [{ arn, region: match[1], functionName: match[2] }];
    });
    if (targets.length === 0) return { state: "not_configured" };
    if (targets.length > MAX_LAMBDA_FUNCTIONS) {
      logger.error(
        { configured: targets.length },
        "Too many ops infra Lambda ARNs; reading the first",
      );
    }
    const functions = await Promise.all(
      targets
        .slice(0, MAX_LAMBDA_FUNCTIONS)
        .map(async ({ arn, region, functionName }): Promise<LambdaFunctionImage> => {
          try {
            const answer = await this.deps.lambdaGetFunction({ arn, region });
            return { functionArn: arn, functionName, state: "ok", ...answer };
          } catch (error) {
            return {
              functionArn: arn,
              functionName,
              state: lambdaFailureOf(error),
              imageUri: null,
              lastModified: null,
            };
          }
        }),
    );
    return { state: lambdaStateOf(functions), functions };
  }

  /** A GET signed with the mounted token; null when the pod has no service account mounted. */
  private async serviceAccountGet({ host }: { host: string }): Promise<KubernetesGet | null> {
    const port = Number(this.deps.config.kubernetesServicePort ?? "443");
    try {
      const [token, ca] = await Promise.all([
        readFile(join(this.deps.serviceAccountDir, "token"), "utf8"),
        readFile(join(this.deps.serviceAccountDir, "ca.crt"), "utf8"),
      ]);
      return httpsGet({ host, port, token: token.trim(), ca, limits: this.deps.limits });
    } catch {
      return null;
    }
  }
}

function listOf(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

async function namespaceOf({
  get,
  ns,
}: {
  get: KubernetesGet;
  ns: string;
}): Promise<KubernetesNamespaceSnapshot> {
  const apps = `/apis/apps/v1/namespaces/${ns}`;
  const [deployments, statefulSets, replicaSets, pods] = await Promise.all([
    listItems({ get, path: `${apps}/deployments`, schema: kubernetesWorkloadSchema }),
    listItems({ get, path: `${apps}/statefulsets`, schema: kubernetesWorkloadSchema }),
    listItems({ get, path: `${apps}/replicasets`, schema: kubernetesReplicaSetSchema }),
    listItems({
      get,
      path: `/api/v1/namespaces/${ns}/pods?fieldSelector=status.phase%3DRunning`,
      schema: kubernetesPodSchema,
    }),
  ]);
  return { namespace: ns, deployments, statefulSets, replicaSets, pods };
}

const listBody = z.object({ items: z.array(z.unknown()) });

/** The list's items that parse; an item that does not is left out, never the whole list. */
async function listItems<Item>({
  get,
  path,
  schema,
}: {
  get: KubernetesGet;
  path: string;
  schema: z.ZodType<Item>;
}): Promise<Item[]> {
  const answer = await get(path);
  if (answer.status === 401 || answer.status === 403) throw new ClusterRefusal("forbidden");
  const body = answer.status === 200 ? listBody.safeParse(answer.body) : null;
  if (!body?.success) throw new ClusterRefusal("unavailable");
  return body.data.items.flatMap((item) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

/** `forbidden` or `unavailable` when no function could be read for that reason; else `ok`. */
function lambdaStateOf(functions: readonly LambdaFunctionImage[]): LambdaFunctionsRead["state"] {
  if (functions.some((fn) => fn.state === "ok" || fn.state === "not_found")) return "ok";
  return functions.every((fn) => fn.state === "forbidden") ? "forbidden" : "unavailable";
}

type InfraReadLimits = Readonly<{ timeoutMs: number; maxBodyBytes: number }>;

function httpsGet({
  host,
  port,
  token,
  ca,
  limits,
}: {
  host: string;
  port: number;
  token: string;
  ca: string;
  limits: InfraReadLimits;
}): KubernetesGet {
  return (path) =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          host,
          port,
          path,
          method: "GET",
          ca,
          timeout: limits.timeoutMs,
          headers: { authorization: `Bearer ${token}`, accept: "application/json" },
        },
        (res) => collectJson({ res, req, maxBodyBytes: limits.maxBodyBytes, resolve, reject }),
      );
      req.on("timeout", () => req.destroy(new Error("Kubernetes read timed out")));
      req.on("error", reject);
      req.end();
    });
}

/** The answer's status, and its JSON body on a 200; a body over the cap aborts the read. */
function collectJson({
  res,
  req,
  maxBodyBytes,
  resolve,
  reject,
}: {
  res: IncomingMessage;
  req: ClientRequest;
  maxBodyBytes: number;
  resolve: (answer: { status: number; body: unknown }) => void;
  reject: (error: unknown) => void;
}): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let oversized = false;
  res.on("data", (chunk: Buffer) => {
    if (oversized) return;
    size += chunk.length;
    if (size <= maxBodyBytes) return void chunks.push(chunk);
    oversized = true;
    reject(new Error("Kubernetes answer too large"));
    req.destroy();
  });
  res.on("end", () => {
    if (oversized) return;
    const status = res.statusCode ?? 0;
    if (status !== 200) return resolve({ status, body: null });
    try {
      resolve({ status, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
    } catch (error) {
      reject(error);
    }
  });
  res.on("error", reject);
}

/** GetFunction through the SDK's default credential chain: the pod's own role (IRSA). */
function sdkGetFunction({ timeoutMs }: { timeoutMs: number }): LambdaGetFunction {
  const clients = new Map<string, LambdaClient>();
  return async ({ arn, region }) => {
    const client = clients.get(region) ?? new LambdaClient({ region, maxAttempts: 2 });
    clients.set(region, client);
    const answer = await client.send(new GetFunctionCommand({ FunctionName: arn }), {
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
    return {
      imageUri: answer.Code?.ImageUri ?? null,
      lastModified: answer.Configuration?.LastModified ?? null,
    };
  };
}

function lambdaFailureOf(error: unknown): LambdaFunctionImage["state"] {
  const name = error instanceof Error ? error.name : "";
  if (name === "ResourceNotFoundException") return "not_found";
  if (name === "AccessDeniedException" || name === "AccessDenied") return "forbidden";
  logger.warn({ error }, "Lambda GetFunction failed");
  return "unavailable";
}
