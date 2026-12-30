Feature: Topic clustering groups one batch window's texts into named topics
  Behind release_online_evaluations_editor, an online evaluation at batch level can run the topic
  clustering engine. The topic module embeds the window's texts with the project's own embeddings
  model, groups them with Ward linkage as scipy does, names the topics with the project's topic
  model and keeps the topics per evaluation, so the next window reuses them. ADR-262
  (dev/docs/adr/262-online-evaluation-topic-clustering.md).

  # --- The numerics match scipy ---

  @unit
  Scenario: Ward linkage reproduces scipy's merge order, heights and cluster ids
    Given vectors recorded with scipy's linkage(X, "ward")
    When the same vectors are linked
    Then every merge joins the same two clusters with the same size
    And every merge height is within 1e-12 of scipy's

  @unit
  Scenario: Flat clusters at distance 4 and 2 match scipy's labels
    Given a linkage recorded with scipy
    When it is cut with fcluster at distance 4 and at distance 2
    Then every item gets the same cluster number scipy gave it

  @unit
  Scenario: Centroids, cosine distances and the 95th percentile match numpy
    Given vectors and their centroid and p95 recorded with numpy and scipy
    When the centroid and the p95 cosine distance to it are computed
    Then both are within 1e-12 of the recorded values

  @unit
  Scenario: Linking fewer than two items is refused
    When one item is linked
    Then it is refused as too few items, as scipy refuses it

  # --- The hierarchy ---

  @unit
  Scenario: A cluster with fewer than 5 distinct texts, a p95 over the ceiling or no subtopic is dropped
    Given clusters at distance 4 where one has 4 distinct texts, one has a p95 above the ceiling and one splits into no subtopic of 5 distinct texts
    When the hierarchy is built
    Then those clusters are not topics
    And their items fit no topic

  @unit
  Scenario: A topic's items are the items of its subtopics
    Given a cluster at distance 4 whose split at distance 2 drops a subtopic of 3 texts
    When the hierarchy is built
    Then the topic holds only the items of its kept subtopics

  # --- One window ---

  @unit
  Scenario: A first window finds topics, names them and keeps them for the evaluation
    Given an evaluation with no topics yet and 40 texts about 3 subjects
    When its window is clustered
    Then each text is embedded with the project's embeddings model
    And the topics are named with one forced topicNames call per split of at most 150 samples
    And each text gets its topic's name
    And the topics are stored for the evaluation with their centroid, p95 and the embeddings model

  @unit
  Scenario: A later window assigns texts to the stored topics within 1.1 times their p95
    Given an evaluation with stored topics made with the same embeddings model
    When a window of texts is clustered
    Then a text within 1.1 times the p95 distance of its nearest topic gets that topic
    And a text farther from every topic fits no topic

  @unit
  Scenario: More than 100 texts that fit no stored topic become new topics
    Given an evaluation with stored topics and a window where 120 texts fit none of them
    When the window is clustered
    Then the 120 texts are clustered with the stored topics' mean p95 as the ceiling
    And the new topics are named away from the stored names and stored beside them

  @unit
  Scenario: A new topic whose centroid sits close to a stored topic keeps the stored name
    Given an evaluation with stored topics and a window where 120 texts drift just past one topic's p95
    When the window is clustered
    Then the texts become a topic whose centroid is within 1.5 times the wider p95 of the stored one
    And that topic takes the stored topic's name without a naming call, so no name appears twice

  @unit
  Scenario: A new topic named like a stored topic takes the stored name
    Given an evaluation with stored topics and a window where 120 texts fit none of them
    When the naming answers a stored topic's name in other letter case
    Then the new topic is stored under the stored topic's exact name
    And the window's topics list that name once

  @unit
  Scenario: A changed embeddings model keeps the topic names
    Given an evaluation whose stored topics were made with another embeddings model
    When a window is clustered
    Then the stored names are embedded with the new model
    And each name takes the centroid and p95 of the window's texts that match it, with at least 5
    And a name no text matches keeps its name vector and its old p95
    And the window assigns its texts to those topics and stores them with the new model

  @unit
  Scenario: Ward runs on an even spread of at most 2,000 texts and the rest are assigned
    Given a window of 5,000 texts
    When it is clustered
    Then Ward linkage runs on 2,000 texts spread evenly across the window
    And the other 3,000 are assigned to the nearest topic within 1.1 times its p95

  @unit
  Scenario: A first window with fewer than 10 texts finds no topics
    Given an evaluation with no topics and a window of 6 texts
    When it is clustered
    Then it answers too few texts, with the count, and calls no model

  @unit
  Scenario: A test window finds topics from scratch and keeps none
    Given an evaluation that already keeps topics
    When a test of an unsaved evaluation clusters 40 texts for it
    Then the topics are found from scratch, as a first window finds them
    And the evaluation's kept topics are neither read nor changed

  @unit
  Scenario: Similar names are told apart at most three times
    Given two topics whose names are 0.6 or less apart by cosine distance
    When the topics are named
    Then the closest pair is renamed with one topicNames call for topic_a and topic_b
    And no more than three such calls are made

  @unit
  Scenario: A first window whose naming fails every time fails with the naming error
    Given an evaluation with no topics yet
    And the topic model fails twice on the window's only naming split
    When the window is clustered
    Then it reports a failure carrying the embeddings' cost and the topic model's error
    And no topic is kept, so the window never reads as a success with no topics

  @unit
  Scenario: Naming asks for a deterministic answer, never a fixed temperature
    When the topics are named
    Then each naming call asks for a deterministic answer and sends no temperature of its own
    And a reasoning model that refuses a temperature still names the topics

  @unit
  Scenario: The cost is the naming calls plus the embeddings at the model's input rate
    When a window is clustered
    Then its cost is the priced naming calls plus the embedded tokens at the embeddings model's input rate

  @unit
  Scenario: Every model call of a window names the online evaluation it is made for
    When a window is clustered
    Then each embedding and naming call carries the evaluation's id and name, so its spend is charged to it

  @unit
  Scenario: Embeddings a provider reports no usage for are counted from their text
    Given an embeddings model whose answer carries no token count, as Gemini's does
    When texts are embedded
    Then about four bytes of text count as one token, in the cost and on the spend ledger

  @unit
  Scenario: Embedding spend names the provider row only when that row lists the model
    Given two rows of one provider, and only the second lists the embeddings model
    When the embeddings are metered
    Then the spend carries no row of its own and the ledger names the row execution picked

  @unit
  Scenario: A failure after the embeddings returns what they cost with the error
    Given a window's embeddings were bought
    And keeping its topics then fails
    When the window is clustered
    Then it reports a failure carrying the embeddings' cost and the error

  @unit
  Scenario: An embeddings call that fails partway returns what its answered calls cost
    Given 4 of a window's embedding calls answered and were metered
    And the 5th call fails
    When the window is clustered
    Then it reports a failure carrying the answered calls' cost and the provider's error

  @unit
  Scenario: A topics evaluation on a server without the NLP service fails with the reason
    Given a self-hosted server that names no NLP service
    When a window of a topic clustering evaluation is clustered
    Then it fails before any text is sent, as an evaluator configuration error
    And the error says the NLP service is needed for topic clustering

  @unit
  Scenario: No embeddings model configured fails the window by name
    Given the project has no embeddings model for topic clustering
    When a window is clustered
    Then it fails with the model-provider error that names the missing model
