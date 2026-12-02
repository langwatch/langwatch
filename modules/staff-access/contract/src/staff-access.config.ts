import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { z } from "zod";

const blankIsUnset = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().optional(),
);

/**
 * Staff access's settings: the deployment origin approval links are built on, and what
 * `infra.deployments` may read. Unset namespaces or functions answer `not_configured`.
 */
export const staffAccessConfig = Config.define((c) => ({
  publicBaseUrl,
  /** Comma-separated namespaces whose Deployments and StatefulSets the api may list. */
  opsInfraNamespaces: c.env("LANGWATCH_OPS_INFRA_NAMESPACES", blankIsUnset),
  /** Comma-separated Lambda function ARNs whose image the api may read. */
  opsInfraLambdaArns: c.env("LANGWATCH_OPS_INFRA_LAMBDA_ARNS", blankIsUnset),
  /** Set by Kubernetes in every pod; absent outside a cluster. */
  kubernetesServiceHost: c.env("KUBERNETES_SERVICE_HOST", blankIsUnset),
  kubernetesServicePort: c.env("KUBERNETES_SERVICE_PORT", blankIsUnset),
}));

export type StaffAccessServerConfig = ConfigOf<typeof staffAccessConfig>;
