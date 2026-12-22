Feature: Bedrock Cohere embeddings carry an input type
  Bedrock refuses a Cohere embed call whose input_type is empty, and the OpenAI
  embeddings wire a caller speaks has no such field. The gateway fills it in
  with Cohere's own default, so topic clustering and other embedding callers
  reach Bedrock Cohere models without knowing about the field.

  Background:
    Given a Bedrock provider credential that can call Cohere embedding models

  @unit
  Scenario: A Bedrock Cohere embedding call with no input type is sent as search_document
    Given an embeddings request for a Bedrock Cohere model that names no input_type
    When the gateway builds the Bedrock request
    Then the request carries input_type search_document

  @unit
  Scenario: A Bedrock Cohere embedding call keeps the caller's input type
    Given an embeddings request for a Bedrock Cohere model with input_type search_query
    When the gateway builds the Bedrock request
    Then the request carries input_type search_query

  @unit
  Scenario: Other embedding models get no input type
    Given an embeddings request for a Bedrock Titan model or an OpenAI model that names no input_type
    When the gateway builds the provider request
    Then the request carries no input_type
