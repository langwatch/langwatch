/**
 * What `infra.deployments` reads from outside LangWatch: the Kubernetes API with the api pod's
 * own service account, and Lambda's GetFunction. The schemas keep only the fields the function
 * answers from, so a container's environment, arguments and command are dropped at the edge.
 */
import { z } from "zod";

const metadata = z.object({
  name: z.string(),
  namespace: z.string().optional(),
  uid: z.string().optional(),
  creationTimestamp: z.string().optional(),
  labels: z.record(z.string(), z.string()).optional(),
  annotations: z.record(z.string(), z.string()).optional(),
  ownerReferences: z.array(z.object({ kind: z.string(), uid: z.string() })).optional(),
});

const containers = z.array(z.object({ name: z.string(), image: z.string().optional() }));
const podTemplate = z.object({ spec: z.object({ containers }).optional() }).optional();

export const kubernetesWorkloadSchema = z.object({
  metadata,
  spec: z.object({ replicas: z.number().int().optional(), template: podTemplate }).optional(),
  status: z
    .object({
      readyReplicas: z.number().int().optional(),
      updateRevision: z.string().optional(),
      conditions: z
        .array(
          z.object({
            type: z.string(),
            reason: z.string().optional(),
            lastUpdateTime: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});
export type KubernetesWorkload = z.infer<typeof kubernetesWorkloadSchema>;

export const kubernetesReplicaSetSchema = z.object({
  metadata,
  spec: z.object({ template: podTemplate }).optional(),
});
export type KubernetesReplicaSet = z.infer<typeof kubernetesReplicaSetSchema>;

export const kubernetesPodSchema = z.object({
  metadata,
  status: z
    .object({
      containerStatuses: z
        .array(z.object({ name: z.string(), imageID: z.string().optional() }))
        .optional(),
    })
    .optional(),
});
export type KubernetesPod = z.infer<typeof kubernetesPodSchema>;

/** One namespace's workloads and what their rows are folded from. */
export type KubernetesNamespaceSnapshot = Readonly<{
  namespace: string;
  deployments: readonly KubernetesWorkload[];
  statefulSets: readonly KubernetesWorkload[];
  replicaSets: readonly KubernetesReplicaSet[];
  pods: readonly KubernetesPod[];
}>;

export type KubernetesClusterRead =
  | Readonly<{ state: "not_configured" | "forbidden" | "unavailable" }>
  | Readonly<{ state: "ok"; namespaces: readonly KubernetesNamespaceSnapshot[] }>;

export type LambdaFunctionImage = Readonly<{
  /** The configured ARN, as the allowlist names it. */
  functionArn: string;
  functionName: string;
  state: "ok" | "not_found" | "forbidden" | "unavailable";
  imageUri: string | null;
  lastModified: string | null;
}>;

export type LambdaFunctionsRead =
  | Readonly<{ state: "not_configured" }>
  | Readonly<{
      /** `forbidden` or `unavailable` when no configured function could be read for that reason. */
      state: "ok" | "forbidden" | "unavailable";
      functions: readonly LambdaFunctionImage[];
    }>;

export interface StaffAccessInfraChannel {
  /** Every configured namespace's workloads, or why the cluster could not be read. */
  readCluster(): Promise<KubernetesClusterRead>;
  /** Each configured Lambda function's image, one failure never hiding the others. */
  readLambdaFunctions(): Promise<LambdaFunctionsRead>;
}
