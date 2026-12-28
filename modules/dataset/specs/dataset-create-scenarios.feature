Feature: Create scenarios from a dataset
  A dataset of conversation examples is a good start for agent tests. The
  dataset page offers "Create scenarios" next to "Run experiment": it opens
  Langy with the dataset attached and asks it to create scenarios from it.
  Langy decides with the reader whether the rows suit scenarios or an
  experiment (skills/scenarios/SKILL.mdx).

  @integration
  Scenario: The dataset page offers to create scenarios next to running an experiment
    Given a member with Langy opens a ready dataset
    Then "Create scenarios" sits in the header next to "Run experiment"

  @integration
  Scenario: Creating scenarios opens Langy with the dataset and the request
    Given a member with Langy opens a ready dataset
    When they choose "Create scenarios"
    Then Langy opens on a question asking it to create scenarios from the dataset
    And the dataset is attached as context under the page's own dataset chip

  @integration
  Scenario: A reader without Langy is not offered to create scenarios
    Given a member who cannot start a Langy conversation opens a ready dataset
    Then "Create scenarios" is not offered

  @unit
  Scenario: Langy reads one page of the dataset's rows, never the whole dataset
    Given the scenarios skill Langy follows when it creates scenarios from a dataset
    Then it samples the rows with "langwatch dataset records list" and a row limit
    And it does not read the dataset with "langwatch dataset get", which returns every row
