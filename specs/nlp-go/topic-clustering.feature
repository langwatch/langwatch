Feature: Topic clustering runs on langevals
  As a LangWatch operator
  I want topic clustering jobs to run on langevals for every project
  So that the langwatch_nlp service can be deleted without orphaning the clustering pipeline

  # _shared/contract.md §1 + §11. Topic clustering is not rewritten in Go
  # (sklearn + scipy + the per-cluster LLM naming step are heavy and
  # language-bound). It lives in langevals (the Python evaluator service that
  # stays). With langwatch_nlp removed, there is no host-selection flag left:
  # the TS app always routes topic clustering to langevals. The algorithm and
  # request/response shapes are unchanged.

  # All @unimplemented scenarios describe TS routing in
  # modules/topic/process/src/intents/topic-clustering-runner.intent.ts (always
  # langevals, warn-and-skip when unconfigured, engine attribution log).
  # Existing tests in
  # modules/topic/process/tests/topic-clustering.runner.unit.test.ts
  # plus fetchTracesFromClickHouse.integration.test.ts and
  # fetchCountsFromClickHouse.integration.test.ts cover ClickHouse query
  # behavior. Aspirational pending dedicated routing tests.

  Background:
    Given the langevals service is reachable at ${LANGEVALS_ENDPOINT}
    And langevals serves POST /topics/batch_clustering and POST /topics/incremental_clustering
    And a project "acme-api" exists with an embedding model + chat model configured

  # ============================================================================
  # Routing — always langevals, no flag, no langwatch_nlp
  # ============================================================================

  @integration @v1 @unimplemented
  Scenario: batch clustering routes to langevals for every project
    When the topic-clustering worker calls fetchTopicsBatchClustering for "acme-api"
    Then the request POSTs to "${LANGEVALS_ENDPOINT}/topics/batch_clustering"
    And the request body shape is unchanged (BatchClusteringParams)
    And the response shape is TopicClusteringResponse

  @integration @v1 @unimplemented
  Scenario: incremental clustering routes to langevals for every project
    When the topic-clustering worker calls fetchTopicsIncrementalClustering for "acme-api"
    Then the request POSTs to "${LANGEVALS_ENDPOINT}/topics/incremental_clustering"

  @integration @v1 @unimplemented
  Scenario: there is no langwatch_nlp fallback and no TOPIC_CLUSTERING_SERVICE
    When the topic-clustering worker resolves where to send a job
    Then it never considers langwatch_nlp or TOPIC_CLUSTERING_SERVICE
    And the only host it can target is langevals

  # ============================================================================
  # Configuration — what env var matters and how the worker degrades
  # ============================================================================

  @integration @v1 @unimplemented
  Scenario: missing LANGEVALS_ENDPOINT skips clustering with a warning, does not error
    Given the env var LANGEVALS_ENDPOINT is unset
    When the worker calls fetchTopicsBatchClustering for "acme-api"
    Then the function returns undefined
    And a warning is logged with projectId and the reason "service URL not set"
    And no exception is thrown to the worker queue

  # ============================================================================
  # Observability — operators can see the job ran on langevals
  # ============================================================================

  @integration @v1 @unimplemented
  Scenario: every clustering call logs the engine that served it
    When fetchTopicsBatchClustering completes for any project
    Then the access log line carries an "engine" field with value "langevals"
    And errors include the engine name so failures are attributable

  # ============================================================================
  # Provider credentials — the litellm_params payload travels with the request
  # ============================================================================

  @integration @v1 @unimplemented
  Scenario: the litellm_params payload is accepted by langevals
    Given a BatchClusteringParams with litellm_params for the project's chat model
    And embeddings_litellm_params for the project's embedding model
    When the request is sent to langevals
    Then langevals uses the embedded credentials to call the user's configured providers
    # The credentials envelope is unchanged. See _shared/contract.md §9.

  # ============================================================================
  # Deployment — langevals lambda runs the Python clustering code, sized for it
  # ============================================================================

  @integration @v1 @unimplemented
  Scenario: the langevals topic_clustering lambda has memory tier 3072MB
    When the operator inspects the deployed lambda
    Then aws_lambda_function for evaluator_package "topic_clustering" has memory_size 3072
    # sklearn + scipy + numpy + per-cluster LLM calls measured ~2.7GB peak
    # during a 5k-trace batch run; the default 256MB would OOM.

  @integration @v1 @unimplemented
  Scenario: the langevals package register_routes hook only mounts when installed
    Given a langevals lambda built without the topic_clustering extra
    When the FastAPI app starts up
    Then no routes for /topics/batch_clustering or /topics/incremental_clustering exist
    And per-evaluator routes (e.g. /langevals/basic/evaluate) work as today

  # Batch and incremental clustering used to answer every failure as one 500,
  # so a refused API key read the same as a crash of ours.
  @unit
  Scenario: A model provider refusal is answered as the customer's to fix
    Given a batch or incremental clustering run whose model provider refuses the configured key, rate limits it, does not offer it the model, or rejects the request
    And the same holds for a run with no model configured
    When langevals answers
    Then it answers with a 4xx carrying a stable code and fixed copy
    And the provider's own words, which can quote the key, are not in the answer

  # litellm raises a missing key as a server, connection or generic API error,
  # so a project whose provider had no key saved failed every run as ours, after
  # one embedding call per trace. No key is checked before a call: litellm finds
  # keys under several names and in cloud credentials, so only its own failure
  # says the key is missing.
  @unit
  Scenario: A model provider with no API key is answered as the customer's to fix
    Given a batch or incremental clustering run whose embeddings or naming model has no API key anywhere litellm looks
    When the run reaches the first call to that model
    Then langevals answers with a 422 carrying the model_provider_key_missing code
    And the embeddings step makes no per-trace calls after the first one fails for its key
    And the naming step makes no retries after its call fails for its key

  @unit
  Scenario: A model the provider refuses is called once
    Given a clustering run whose embeddings or naming model was shut down by its provider
    When the run reaches the first call to that model
    Then langevals answers with a 422 carrying the model_provider_model_unavailable code
    And the refused call is not sent again, and no batch after it is sent

  @unit
  Scenario: A wrong provider address reads like a model that is gone
    Given a provider address that answers every call with a 404 of its own
    When a clustering run calls its model
    Then langevals answers with a 422 carrying the model_provider_model_unavailable code after one call
    And the settings page asks to check the provider's address too

  @unit
  Scenario: A model the key has no access to is recognised in each provider's words
    Given OpenAI, Anthropic, Bedrock and Vertex each answer 403 in their own words for a model the key may not use
    When a clustering run receives one of those answers
    Then the run is refused for its model
    And a 403 about anything else is not

  @unit
  Scenario: A run that names no topic needs no key for the naming model
    Given an incremental run whose traces all match existing topics, or a batch run whose traces form no topic
    And the naming model has no API key
    When langevals answers
    Then it answers with the assignments and makes no naming call

  @unit
  Scenario: A key that arrives in the request is used, never refused
    Given langevals has no provider keys of its own
    And the request carries an API key, an endpoint with its key, or Bedrock or Vertex credentials for its models
    When langevals answers
    Then it runs, and each model call carries the credentials from the request

  @unit
  Scenario: A failure of ours is still answered as a server error
    Given a batch or incremental clustering run that fails for any other reason
    When langevals answers
    Then it answers with a 500 and logs the failure as an error

  # A page of ~2,000 inputs sent as 99 sequential calls to a provider that
  # takes ~2.5s a call ran past the gateway's 120s timeout every time.
  @unit
  Scenario: Embedding batches for one page are requested concurrently
    Given a page whose inputs split into more embedding batches than one call carries
    When langevals embeds the page
    Then several batches are in flight at once, never more than the concurrency bound
    And each input keeps its own embedding, in the order it was sent
    And the provider usage of every batch is counted for the request

  @unit
  Scenario: A rate-limited embedding batch is retried in place
    Given an embedding provider that rate limits a batch once, then answers
    When langevals embeds a page
    Then that batch is asked again and the page keeps every embedding
    And no per-input fallback calls are made

  @unit
  Scenario: A batch still rate limited after its retries is raised to the caller
    Given an embedding provider that rate limits a batch on every try
    When langevals embeds a page
    Then the rate limit is raised to the caller
    And no per-input fallback calls are made
    And the same holds when an earlier batch failed for another reason

  @unit
  Scenario: Any other failed embedding batch falls back to one call per input
    Given an embedding provider that fails a batch call for a reason other than auth or rate limits
    When langevals embeds a page
    Then the page is embedded again one input per call
    And no per-input call starts before every batch call in flight has returned

  @unit
  Scenario: Embedding a page stops at a provider auth refusal without retrying input by input
    Given an embedding provider that refuses the configured key
    When langevals embeds a page
    Then the refusal is raised to the caller
    And no per-input fallback calls are made

  # litellm prices no Cloudflare model, and the unpriced cost used to throw
  # away every topic name the model had already generated.
  @unit
  Scenario: Topic names from a model litellm cannot price are kept
    Given a naming model that answers with names but has no litellm price
    When langevals names the topics
    Then every topic keeps the name the model gave it
    And the naming cost counts that call as zero
    And the same holds when pricing the call raises instead
