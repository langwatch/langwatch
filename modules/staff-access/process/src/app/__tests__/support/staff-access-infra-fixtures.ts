import type {
  KubernetesNamespaceSnapshot,
  KubernetesPod,
  KubernetesReplicaSet,
  KubernetesWorkload,
} from "../../../channels/staff-access-infra.channel.ts";

export const DIGEST_NEW = `sha256:${"a".repeat(64)}`;
export const DIGEST_OLD = `sha256:${"b".repeat(64)}`;
export const DIGEST_CH = `sha256:${"c".repeat(64)}`;
export const APP_IMAGE = "langwatch/langwatch:3.24.0";
export const APP_IMAGE_PREVIOUS = "langwatch/langwatch:3.23.0";
/** When the Deployment's Progressing condition says its revision finished rolling out. */
export const ROLLED_OUT_AT = "2026-11-30T10:05:00Z";

function replicaSet({
  uid,
  revision,
  image,
  createdAt,
}: {
  uid: string;
  revision: number;
  image: string;
  createdAt: string;
}): KubernetesReplicaSet {
  return {
    metadata: {
      name: `langwatch-app-${uid}`,
      uid,
      creationTimestamp: createdAt,
      annotations: { "deployment.kubernetes.io/revision": String(revision) },
      ownerReferences: [{ kind: "Deployment", uid: "deploy-app" }],
    },
    spec: { template: { spec: { containers: [{ name: "app", image }] } } },
  };
}

function pod({
  owner,
  imageId,
  labels,
  createdAt = "2026-11-30T10:01:00Z",
}: {
  owner: string;
  imageId: string;
  labels?: Record<string, string>;
  createdAt?: string;
}): KubernetesPod {
  return {
    metadata: {
      name: `pod-${owner}`,
      uid: `pod-${owner}`,
      creationTimestamp: createdAt,
      ...(labels ? { labels } : {}),
      ownerReferences: [{ kind: "ReplicaSet", uid: owner }],
    },
    status: { containerStatuses: [{ name: "app", imageID: imageId }] },
  };
}

/** A Helm Deployment mid-rollout at revision 7 over 6, and a Terraform ClickHouse StatefulSet. */
export function langwatchNamespace({
  revision = 7,
}: { revision?: number } = {}): KubernetesNamespaceSnapshot {
  const app: KubernetesWorkload = {
    metadata: {
      name: "langwatch-app",
      uid: "deploy-app",
      labels: { "app.kubernetes.io/managed-by": "Helm" },
      annotations: {
        "deployment.kubernetes.io/revision": String(revision),
        "meta.helm.sh/release-name": "langwatch",
      },
    },
    spec: {
      replicas: 3,
      template: { spec: { containers: [{ name: "app", image: APP_IMAGE }] } },
    },
    status: {
      readyReplicas: 2,
      conditions: [
        { type: "Available", reason: "MinimumReplicasAvailable", lastUpdateTime: ROLLED_OUT_AT },
        { type: "Progressing", reason: "NewReplicaSetAvailable", lastUpdateTime: ROLLED_OUT_AT },
      ],
    },
  };
  const clickhouse: KubernetesWorkload = {
    metadata: {
      name: "clickhouse",
      uid: "sts-ch",
      labels: { "app.kubernetes.io/managed-by": "terraform" },
    },
    spec: {
      replicas: 1,
      template: {
        spec: { containers: [{ name: "clickhouse", image: "clickhouse/clickhouse-server:25.8" }] },
      },
    },
    status: { readyReplicas: 1, updateRevision: "clickhouse-5d8f6c" },
  };
  const chPod: KubernetesPod = {
    metadata: {
      name: "clickhouse-0",
      creationTimestamp: "2026-11-20T08:00:00Z",
      labels: { "controller-revision-hash": "clickhouse-5d8f6c" },
      ownerReferences: [{ kind: "StatefulSet", uid: "sts-ch" }],
    },
    status: {
      containerStatuses: [
        { name: "clickhouse", imageID: `docker.io/clickhouse/clickhouse-server@${DIGEST_CH}` },
      ],
    },
  };
  return {
    namespace: "langwatch",
    deployments: [app],
    statefulSets: [clickhouse],
    replicaSets: [
      replicaSet({
        uid: "rs-5",
        revision: 5,
        image: "langwatch/langwatch:3.22.0",
        createdAt: "2026-11-01T10:00:00Z",
      }),
      replicaSet({
        uid: "rs-6",
        revision: 6,
        image: APP_IMAGE_PREVIOUS,
        createdAt: "2026-11-15T10:00:00Z",
      }),
      replicaSet({ uid: "rs-7", revision: 7, image: APP_IMAGE, createdAt: "2026-11-30T10:00:00Z" }),
    ],
    pods: [
      pod({ owner: "rs-6", imageId: `docker.io/langwatch/langwatch@${DIGEST_OLD}` }),
      pod({ owner: "rs-7", imageId: `docker.io/langwatch/langwatch@${DIGEST_NEW}` }),
      chPod,
    ],
  };
}
