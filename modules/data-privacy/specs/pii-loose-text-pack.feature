Feature: Short texts with no field rule share one PII model text
  The model runs its whole pipeline once per text it is sent, so a batch of many short texts
  takes several times the work the same characters take together. Short texts of one call go
  as one text of at most 1,000 characters, each apart from the next by a line of dashes, and a
  name found in one is not masked in another.
  ADR-207 decision 19.

  @unit
  Scenario: Short texts with no field rule reach the model as one text
    Given a trace whose spans hold several short texts and no field rule
    When a process redacts them in one call
    Then the model receives one text with each of them on lines of its own
    And each is stored with its own findings masked in place

  @unit
  Scenario: A text alone in its call is sent as it was
    Given a batch with one short text
    When a process redacts it
    Then the model receives that text and nothing else

  @unit
  Scenario: Listed values and unlisted texts are never packed together
    Given a batch with listed field values and texts with no field
    When a process redacts it
    Then the listed values go in one text after their keys and the others in another

  @unit
  Scenario: A name found in one text does not mask the same word in an unrelated one
    Given "Grace Hopper ordered a sofa" and "Is there a Grace period?" packed as one text
    When the model finds "Grace Hopper" and its name rule repeats "Grace" in the second text
    Then "Grace" is masked in the first text only

  @unit
  Scenario: A repeated name stays masked everywhere in its own text
    Given a packed text that names "Grace Hopper" and later "Grace" alone
    When the model's name rule finds the second "Grace"
    Then both are masked in that text

  @unit
  Scenario: A surname before a comma keeps its mask in a packed text
    Given a packed text "Moreau, Lucie" beside another that names "Lucie Moreau"
    When the model's name rule answers "Moreau, Lucie" in place of the "Lucie" it found
    Then both texts are masked

  @unit
  Scenario: A joined surname keeps its mask in a packed text
    Given a packed text with "Tarn-Veldt" beside another that names "Ilse Tarn-Veldt"
    When the model's name rule answers "Tarn-Veldt" in place of the "Veldt" it found
    Then the whole "Tarn-Veldt" is masked in both texts
    And a repeated "Tarn" inside "Tarn-Veldt" keeps its mask too

  @unit
  Scenario: A name written without letter case keeps its mask in a packed text
    Given two packed texts that hold the same Chinese name
    When the model's name rule repeats the name in the second text
    Then both texts are masked

  @unit
  Scenario: A finding of the model across two packed texts masks both
    Given two texts packed one after the other
    When a finding that is not a repeated name starts in the first and ends in the second
    Then each text is masked over its own part of the finding

  @unit
  Scenario: A JSON text the model would unfold is sent by itself
    Given a text that is JSON with escapes and two plain texts
    When a process redacts them
    Then the JSON text goes alone and the plain ones as one text

  @unit
  Scenario: Packing does not change what a span is billed
    Given several spans whose texts are packed as one model text
    When they are redacted together and each by itself
    Then each span is billed the same characters, price and request id
