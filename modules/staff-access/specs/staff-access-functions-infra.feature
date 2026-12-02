Feature: Infra ops function
  infra.deployments answers what really runs in a LangWatch Cloud cluster: one row per
  container of each Deployment and StatefulSet in the configured namespaces, and the image of
  each configured Lambda function. It reads the Kubernetes API with the api pod's own service
  account, which may only get and list deployments, statefulsets, replicasets and pods. The
  rollback image comes from the previous ReplicaSet, never from Helm release history: Helm keeps
  releases in Secrets, and the api never reads Secrets. ADR-202, amendment 2026-12-02 (infra).

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey

  @integration
  Scenario: infra.deployments answers each workload's live image, replicas and owner
    Given a redeemed "ops:read" session naming "infra.deployments"
    And the namespace "langwatch" runs the Deployment "langwatch-app" at revision 7 from Helm
    And the StatefulSet "clickhouse" managed by Terraform
    When the agent calls "infra.deployments"
    Then each container row carries its workload, namespace, kind, image with the running digest, ready and desired replicas, revision, last rollout time, owner and Helm release
    And the Deployment row carries the image of revision 6 as its rollback image
    And no environment variable, argument or command of any container

  @integration
  Scenario: infra.deployments answers the image of each configured Lambda function
    Given a redeemed "ops:read" session naming "infra.deployments"
    And the Lambda function "langwatch-nlp" is configured and runs an image
    When the agent calls "infra.deployments"
    Then the Lambda page holds "langwatch-nlp" with its configured ARN, image URI and last modified time
    And every configured function is on that one page, with no cursor to follow

  @integration
  Scenario: infra.deployments says when the deployment has no cluster or Lambda access
    Given a redeemed "ops:read" session naming "infra.deployments"
    And the deployment names no namespaces and no Lambda functions, as a self-hosted install
    When the agent calls "infra.deployments"
    Then the cluster and Lambda states read "not_configured" and both pages are empty

  @unit
  Scenario: No service account token reads as not configured
    Given namespaces are configured but the pod has no service account token
    When the cluster is read
    Then the cluster state reads "not_configured" and no request is sent

  @unit
  Scenario: The cluster is read with the mounted token over HTTPS
    Given the service account token and the cluster CA are mounted
    When the cluster is read
    Then each request carries the trimmed token as a Bearer header, over TLS checked against that CA
    And only the configured namespace is listed

  @unit
  Scenario: A cluster that refuses the service account reads as forbidden
    Given the Kubernetes API answers 401 or 403 to the deployment list
    When the cluster is read
    Then the cluster state reads "forbidden"

  @unit
  Scenario: A cluster that does not answer reads as unavailable
    Given the Kubernetes API fails or answers something that is not a list
    When the cluster is read
    Then the cluster state reads "unavailable"

  @unit
  Scenario: A cluster answer that is slow, too big or not JSON reads as unavailable
    Given the Kubernetes API answers after the timeout, over the size cap, with a 5xx or with broken JSON
    When the cluster is read
    Then the cluster state reads "unavailable"

  @unit
  Scenario: A cluster answer that keeps dripping past the deadline reads as unavailable
    Given the Kubernetes API sends a small chunk every 100 ms and never finishes
    When the cluster is read with a 300 ms deadline
    Then the cluster state reads "unavailable" once the deadline passes

  @unit
  Scenario: A Lambda allowlist over 50 functions refuses the configuration
    Given LANGWATCH_OPS_INFRA_LAMBDA_ARNS names 51 functions
    When the staff access configuration is parsed
    Then it is refused with a message naming the 50 function cap
    And a list of 50 functions is accepted

  @unit
  Scenario: Lambda reads as forbidden or unavailable when no function could be read
    Given every configured function refuses the api role, or fails
    When the Lambda functions are read
    Then the Lambda state reads "forbidden" when all refused, else "unavailable"

  @unit
  Scenario: A Lambda function that cannot be read carries its own error code
    Given one configured function is missing and another refuses the api role
    When the Lambda functions are read
    Then the missing one reads "not_found", the refused one "forbidden", and the rest still answer

  @unit
  Scenario: The running digest comes from the current revision's pods only
    Given a Deployment mid-rollout with pods of the old and the new ReplicaSet
    When its rows are folded
    Then the image carries the digest of a pod of the current ReplicaSet

  @unit
  Scenario: The last rollout time comes from the Deployment's Progressing condition
    Given a rollback that reused the ReplicaSet of an older revision
    When its rows are folded
    Then the last rollout time is the Progressing condition's "NewReplicaSetAvailable" update, not the ReplicaSet's creation
    And it is null while that condition is not reported

  @unit
  Scenario: Two workloads whose names read as other still page apart
    Given two Deployments whose names are too long and both read as "other"
    When their rows are keyed for paging
    Then each key is built from the raw name, so no row is skipped across pages

  @unit
  Scenario: A workload with no earlier revision has no rollback image
    Given a Deployment at revision 1 and a StatefulSet
    When their rows are folded
    Then neither carries a rollback image

  @unit
  Scenario: An image or release name that is not a plain reference reads as other
    Given a container image holding spaces or a Helm release name over 100 characters
    When its row is folded
    Then the value reads as "other"
