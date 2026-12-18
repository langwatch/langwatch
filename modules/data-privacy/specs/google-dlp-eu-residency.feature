Feature: Google DLP inspects text in the EU under EU residency

  As the operator of LangWatch Cloud
  I want the Google DLP fallback to process trace text in an EU location
  So that redaction never sends customer text to Google's global location

  MODEL_DATA_RESIDENCY is an operator setting, "any" by default. With "eu" every DLP inspection
  names the europe-west4 location and goes to that region's endpoint, so the text stays in the
  region in transit too; otherwise it names "global", as before.

  @unit
  Scenario: Under EU residency DLP inspects in europe-west4
    Given MODEL_DATA_RESIDENCY is "eu"
    When a text is inspected with Google DLP
    Then the inspection's parent is projects/{project}/locations/europe-west4
    And it is sent to the regional endpoint dlp.europe-west4.rep.googleapis.com

  @unit
  Scenario: Without a residency setting DLP keeps the global location
    Given MODEL_DATA_RESIDENCY is unset
    When a text is inspected with Google DLP
    Then the inspection's parent is projects/{project}/locations/global
