import type { StaffAccessFunctionOutput } from "@langwatch/staff-access-contract";
import { Temporal } from "@langwatch/time";

import type {
  KubernetesNamespaceSnapshot,
  KubernetesPod,
  KubernetesReplicaSet,
  KubernetesWorkload,
  LambdaFunctionImage,
} from "../channels/staff-access-infra.channel.ts";
import { isoText } from "./staff-access.rules.ts";

type Output = StaffAccessFunctionOutput<"infra.deployments">;
export type InfraWorkloadRow = Output["workloads"]["items"][number];
export type InfraLambdaRow = Output["lambdaFunctions"]["items"][number];
/** A row and its page key, built from the raw names so two rows never share one. */
export type InfraWorkloadEntry = Readonly<{ key: string; row: InfraWorkloadRow }>;

const REVISION = "deployment.kubernetes.io/revision";
const HELM_RELEASE = "meta.helm.sh/release-name";
const MANAGED_BY = "app.kubernetes.io/managed-by";
const IMAGE_REFERENCE = /^[a-z0-9][a-z0-9._/:@-]*$/i;
const PLAIN_NAME = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i;
const DIGEST = /sha256:[0-9a-f]{64}/;
const LAMBDA_ARN_TEXT = /^arn:aws[a-z-]*:lambda:[a-z0-9-]+:\d{12}:function:[A-Za-z0-9_:$-]+$/;

/** A value of at most `max` characters matching `pattern`, else "other"; never free text. */
function plainOf({
  value,
  pattern = PLAIN_NAME,
  max = 100,
}: {
  value: string;
  pattern?: RegExp;
  max?: number;
}): string {
  return value.length <= max && pattern.test(value) ? value : "other";
}

function imageOf(value: string): string {
  return plainOf({ value, pattern: IMAGE_REFERENCE, max: 300 });
}

/** `repository:tag@sha256:...`: the spec image with the digest a running pod pulled. */
function runningImageOf({ image, imageId }: { image: string; imageId: string | undefined }) {
  const digest = imageId === undefined ? null : DIGEST.exec(imageId)?.[0];
  const base = image.split("@")[0] ?? image;
  return imageOf(digest ? `${base}@${digest}` : image);
}

function ownerOf(workload: KubernetesWorkload): InfraWorkloadRow["owner"] {
  const managedBy = workload.metadata.labels?.[MANAGED_BY]?.toLowerCase();
  if (managedBy === "helm") return "helm";
  if (managedBy === "terraform") return "terraform";
  return workload.metadata.annotations?.[HELM_RELEASE] === undefined ? "unknown" : "helm";
}

/** Lambda writes offsets as `+0000`; Temporal reads only `+00:00`. */
function instantTextOf(value: string): string {
  return value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
}

function isInstantText(value: string | null | undefined): value is string {
  if (value === null || value === undefined) return false;
  try {
    Temporal.Instant.from(instantTextOf(value));
    return true;
  } catch {
    return false;
  }
}

/** `value` as an ISO instant in milliseconds; only for a value `isInstantText` accepted. */
function isoTextOf(value: string): string {
  return isoText(Temporal.Instant.from(instantTextOf(value)));
}

function revisionOf(object: { metadata: { annotations?: Record<string, string> } }) {
  const value = Number(object.metadata.annotations?.[REVISION]);
  return Number.isInteger(value) && value > 0 ? value : null;
}

const ownedBy = (uid: string | undefined) => (object: KubernetesPod | KubernetesReplicaSet) =>
  uid !== undefined && (object.metadata.ownerReferences ?? []).some((ref) => ref.uid === uid);

function containersOf(template: KubernetesWorkload["spec"]) {
  return template?.template?.spec?.containers ?? [];
}

/** One entry per container of each Deployment and StatefulSet, folded from one namespace. */
export function workloadEntriesOf(snapshot: KubernetesNamespaceSnapshot): InfraWorkloadEntry[] {
  const deployments = snapshot.deployments.flatMap((deployment) => {
    const revision = revisionOf(deployment);
    const owned = snapshot.replicaSets.filter(ownedBy(deployment.metadata.uid));
    const current = owned.find((rs) => revision !== null && revisionOf(rs) === revision);
    const previous = owned
      .filter((rs) => revision !== null && (revisionOf(rs) ?? 0) < revision)
      .toSorted((a, b) => (revisionOf(b) ?? 0) - (revisionOf(a) ?? 0))[0];
    const pods = snapshot.pods.filter(ownedBy(current?.metadata.uid));
    // The Progressing condition's last update, once the new ReplicaSet is available; a reused
    // ReplicaSet's creation time would name an older rollout.
    const rolledOutAt = deployment.status?.conditions?.find(
      (condition) =>
        condition.type === "Progressing" && condition.reason === "NewReplicaSetAvailable",
    )?.lastUpdateTime;
    return rowsOf({
      workload: deployment,
      kind: "Deployment",
      namespace: snapshot.namespace,
      pods,
      revision: revision === null ? null : String(revision),
      lastRolloutAt: isInstantText(rolledOutAt) ? isoTextOf(rolledOutAt) : null,
      rollbackImages: new Map(
        containersOf(previous?.spec).map((container) => [container.name, container.image]),
      ),
    });
  });
  const statefulSets = snapshot.statefulSets.flatMap((set) => {
    const updateRevision = set.status?.updateRevision;
    const pods = snapshot.pods
      .filter(ownedBy(set.metadata.uid))
      .filter((pod) => pod.metadata.labels?.["controller-revision-hash"] === updateRevision);
    const started = pods
      .map((pod) => pod.metadata.creationTimestamp)
      .filter(isInstantText)
      .map(isoTextOf)
      .toSorted();
    return rowsOf({
      workload: set,
      kind: "StatefulSet",
      namespace: snapshot.namespace,
      pods,
      revision: updateRevision === undefined ? null : plainOf({ value: updateRevision }),
      lastRolloutAt: started[0] ?? null,
      rollbackImages: new Map(),
    });
  });
  return [...deployments, ...statefulSets];
}

function rowsOf({
  workload,
  kind,
  namespace,
  pods,
  revision,
  lastRolloutAt,
  rollbackImages,
}: {
  workload: KubernetesWorkload;
  kind: InfraWorkloadRow["kind"];
  namespace: string;
  pods: readonly KubernetesPod[];
  revision: string | null;
  lastRolloutAt: string | null;
  rollbackImages: ReadonlyMap<string, string | undefined>;
}): InfraWorkloadEntry[] {
  const release = workload.metadata.annotations?.[HELM_RELEASE];
  return containersOf(workload.spec).map((container) => {
    const imageId = pods
      .flatMap((pod) => pod.status?.containerStatuses ?? [])
      .find((status) => status.name === container.name && status.imageID)?.imageID;
    const rollback = rollbackImages.get(container.name);
    const key = [namespace, kind, workload.metadata.name, container.name].join("/");
    const row: InfraWorkloadRow = {
      workload: plainOf({ value: workload.metadata.name }),
      namespace: plainOf({ value: namespace }),
      kind,
      container: plainOf({ value: container.name }),
      image: runningImageOf({ image: container.image ?? "", imageId }),
      rollbackImage: rollback === undefined ? null : imageOf(rollback),
      readyReplicas: workload.status?.readyReplicas ?? 0,
      desiredReplicas: workload.spec?.replicas ?? 1,
      revision,
      lastRolloutAt,
      owner: ownerOf(workload),
      helmRelease: release === undefined ? null : plainOf({ value: release }),
    };
    return { key, row };
  });
}

export function lambdaRowOf(image: LambdaFunctionImage): InfraLambdaRow {
  return {
    functionArn: plainOf({ value: image.functionArn, pattern: LAMBDA_ARN_TEXT, max: 300 }),
    functionName: plainOf({ value: image.functionName }),
    imageUri: image.imageUri === null ? null : imageOf(image.imageUri),
    lastModifiedAt: isInstantText(image.lastModified) ? isoTextOf(image.lastModified) : null,
    state: image.state,
  };
}
