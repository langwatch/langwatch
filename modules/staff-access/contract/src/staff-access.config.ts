import { Config, type ConfigOf, publicBaseUrl } from "@langwatch/config";
import { z } from "zod";

const blankIsUnset = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().optional(),
);

/** The Lambda allowlist is answered on one page, so it stays small. */
export const OPS_INFRA_MAX_LAMBDA_ARNS = 50;

/** Comma-separated ARNs; a list over the cap refuses to boot rather than being cut. */
export const opsInfraLambdaArnsSchema = blankIsUnset.refine(
  (value) =>
    value === undefined ||
    value.split(",").filter((part) => part.trim().length > 0).length <= OPS_INFRA_MAX_LAMBDA_ARNS,
  {
    message: `LANGWATCH_OPS_INFRA_LAMBDA_ARNS names more than ${OPS_INFRA_MAX_LAMBDA_ARNS} functions`,
  },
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
  opsInfraLambdaArns: c.env("LANGWATCH_OPS_INFRA_LAMBDA_ARNS", opsInfraLambdaArnsSchema),
  /** Set by Kubernetes in every pod; absent outside a cluster. */
  kubernetesServiceHost: c.env("KUBERNETES_SERVICE_HOST", blankIsUnset),
  kubernetesServicePort: c.env("KUBERNETES_SERVICE_PORT", blankIsUnset),
}));

export type StaffAccessServerConfig = ConfigOf<typeof staffAccessConfig>;
