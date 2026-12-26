Feature: Creating a dataset over REST refuses keys it does not know
  As an SDK or API caller creating a dataset
  I want a key the create body does not accept to be refused by name
  So that rows I sent under the wrong key are not silently dropped
  Rows sent at create time go under `entries`. Other REST coverage lives in
  specs/features/dataset-rest-api.feature.

  @unit
  Scenario: A create body with a key the API does not know is refused, naming it
    When I call POST /api/dataset with a name and a "datasetRecords" array
    Then the request fails with 422 Unprocessable Entity
    And the failure names "datasetRecords" as an unrecognized key
    And no dataset is created

  @unit
  Scenario: A create body with datasetRecords is pointed at where rows go
    When I call POST /api/dataset with a name and a "datasetRecords" array
    Then the failure message says to send rows as "entries"
    And it names POST /api/dataset/{slugOrId}/records for adding rows later
