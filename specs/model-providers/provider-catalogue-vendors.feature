Feature: A provider lists the catalogue models filed under its vendor's id
  As someone who switched on a model provider
  I want its catalogue models in every model picker and in the provider's own list
  So that I can pick them without typing each one in as a custom model

  # The catalogue files a model under its vendor's id, which is not always the
  # provider's id: Mistral's models sit under "mistralai", Voyage's under
  # "voyageai" and "voyage". A call still names the model by the provider id,
  # "mistral/mistral-5-nano", which is what the gateway routes on. One map in
  # the model-provider contract says which vendor ids belong to which provider.

  @unit
  Scenario: A Mistral provider lists its catalogue chat models
    Given the catalogue files Mistral 5 Nano and Mistral 5 Flash under "mistralai"
    When the Mistral provider's chat models are listed
    Then Mistral 5 Nano and Mistral 5 Flash are listed by their bare ids

  @unit
  Scenario: A Voyage provider lists the embedding models of both its vendor ids
    Given the catalogue files Voyage models under "voyageai" and under "voyage"
    When the Voyage provider's embedding models are listed
    Then the models of both vendor ids are listed once each

  @unit
  Scenario: A chat model picker offers an enabled Mistral provider's catalogue models
    Given an enabled Mistral provider with no custom models
    When a chat model picker is opened
    Then it offers "mistral/mistral-5-nano" and "mistral/mistral-5-flash"
    And it offers no "mistralai/" id

  # The catalogue's base comes from an aggregator, which names some models its own
  # way: Mistral serves "mistral-nemo" as "open-mistral-nemo". A picker leaves those
  # names out, and a key's own model list narrows the rest, as for every provider.

  @unit
  Scenario: A picker offers no aggregator name the provider's own API does not serve
    Given an enabled Mistral provider with no custom models
    When a chat model picker is opened
    Then it offers "mistral/mistral-large-2512"
    And it offers neither "mistral/mistral-nemo" nor "mistral/mixtral-8x22b-instruct"

  @unit
  Scenario: The provider's own model list narrows the catalogue's Mistral models
    Given an enabled Mistral provider whose key lists "mistral-5-nano", "mistral-large-2512" and "open-mistral-nemo"
    When a chat model picker is opened
    Then its Mistral models are "mistral/mistral-5-nano" and "mistral/mistral-large-2512"

  @unit
  Scenario: An embeddings picker offers an enabled Voyage provider's catalogue models
    Given an enabled Voyage provider with no custom models
    When an embeddings model picker is opened
    Then it offers "voyage/voyage-4" and "voyage/voyage-3.5" once each
    And it does not offer "voyage/voyage-multimodal-3.5", which the embeddings endpoint refuses

  @unit
  Scenario: The models Mistral and Voyage pickers offer are a reviewed set
    Given the catalogue as synced
    When the Mistral and Voyage pickers' catalogue models are listed
    Then they are exactly the ids checked against the providers' own model lists

  @unit
  Scenario: A chat picker reads a mapped provider's entry and no other provider's
    Given "openai/gpt-audio" answers in audio
    When a chat picker judges "azure/gpt-audio" and "mistral/mistral-5-nano"
    Then both are offered, and "openai/gpt-audio" is not

  @unit
  Scenario: A Mistral connection test pings a model Mistral's own API serves
    Given a Mistral provider with no custom models
    When the connection test picks a model to ping
    Then it is a catalogue model Mistral serves, never an aggregator name

  @unit
  Scenario: A custom model with a catalogue model's id is offered once
    Given an enabled Mistral provider with "mistral-5-nano" saved as a custom model
    When a chat model picker is opened
    Then "mistral/mistral-5-nano" is offered once, as the custom model

  @unit
  Scenario: A model picked from a provider's list reads its catalogue entry
    Given a model picked as "mistral/mistral-5-nano"
    When its catalogue metadata is read
    Then the entry filed under "mistralai/mistral-5-nano" answers

  @unit
  Scenario: A provider's onboarding default embedding model is a callable id
    Given a Voyage provider being switched on
    When its default embedding model is chosen
    Then it is named under the provider id "voyage", never a catalogue vendor id

  @unit
  Scenario: Every provider lists the catalogue models filed under a vendor id like its own
    Given each provider in the registry
    When a catalogue vendor id names the same company as the provider
    Then the provider lists that vendor's models

  @unit
  Scenario: The gateway declares a provider's models from the same map
    Given a virtual key holding a Voyage credential
    When the gateway configuration is built
    Then the Voyage slot declares the models of both its vendor ids by their bare ids

  # The provider's list shows a few rows and scrolls; its heading counts the
  # rows, so a person sees there are more than the box shows.

  @integration
  Scenario: A provider's model list says how many models it holds
    Given an enabled Mistral provider
    When its list of available models is opened
    Then the chat and embedding headings each give the number of models listed

  @integration
  Scenario: A Mistral provider's model list finds Mistral 5 Nano and Flash by search
    Given an enabled Mistral provider's list of available models
    When "mistral-5" is searched
    Then Mistral 5 Nano and Mistral 5 Flash are listed, and the heading counts 2
