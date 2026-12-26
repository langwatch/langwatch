Feature: The worker starts with an NLP service
  As someone who runs LangWatch
  I want the worker to start whether or not the NLP service has an internal secret
  So that setting the service up never stops the queues

  @integration
  Scenario: The worker starts with an NLP service, with and without the internal secret
    Given an NLP service is configured
    When the worker boots over live stores
    Then it starts, whether or not the internal secret is set
