Feature: The NLP service address the Helm chart gives the app

  The app reads LANGWATCH_NLP_SERVICE to know whether an NLP service exists. With none, LLM judges
  answer with an error that says so and topic clustering stays on LangEvals. So the chart names an
  address only when a service answers there: its own, or one the operator points app.upstreams.nlp at.

  # Bindings: charts/langwatch/tests/nlp-service-address.sh (the
  # "render + assertions" job in .github/workflows/langwatch-chart.yml).

  @unit
  Scenario: the default install gives every caller the chart's NLP address
    Given the default values
    When the chart renders
    Then the app, the workers and langevals carry the chart's NLP service address

  @unit
  Scenario: an install without the NLP service names no address
    Given langwatch_nlp is disabled and app.upstreams.nlp is not changed
    When the chart renders
    Then no container carries LANGWATCH_NLP_SERVICE

  @unit
  Scenario: an NLP service run outside the chart keeps its address
    Given langwatch_nlp is disabled and app.upstreams.nlp names another service
    When the chart renders
    Then the app, the workers and langevals carry that service's address
