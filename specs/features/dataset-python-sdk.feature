Feature: Dataset Python SDK
  As a Python developer using the LangWatch SDK
  I want CRUD methods for datasets and records in the Python SDK
  So that I can manage datasets programmatically without using the UI or raw HTTP calls

  # All scenarios remain @unimplemented because parity bindings (`/** @scenario */`
  # JSDoc) only resolve in TypeScript test roots scanned by
  # packages/architecture-enforcer/src/check-feature-parity.ts: [gone] src, [gone] ee,
  # mcp/typescript/src, sdks/typescript/src, sdks/python/src — but `sdks/python/src`
  # has no `.test.ts` files; Python tests live in `sdks/python/tests/*.py`.
  # The scenarios below are AUDIT_MANIFEST KEEP-class — covered by
  # sdks/python/tests/dataset/test_dataset_api_service_integration.py and
  # sdks/python/tests/dataset/test_dataset_facade_unit.py — but cannot bind via
  # the TS-only parity checker. Aspirational pending a Python-side parity
  # mechanism. Tracked under #3458.

  Background:
    Given the LangWatch SDK is initialized with a valid API key

  # ── Design Decisions ─────────────────────────────────────────
  #
  # Architecture: Follows the prompts module 3-layer pattern:
  #   DatasetsFacade  → high-level coordination, error handling
  #   DatasetApiService → pure HTTP operations (hand-rolled httpx)
  #   Domain models   → Dataset, DatasetInfo, DatasetEntry, DatasetRecord (Pydantic)
  #
  # HTTP calls: Hand-rolled httpx via rest_api_client.get_httpx_client()
  # (like experiment module), since the generated OpenAPI client only
  # covers 2 of 9 dataset endpoints. DatasetApiService encapsulates all
  # raw HTTP calls using _raise_for_api_status() for error surfacing.
  #
  # Error handling: Custom error hierarchy (mirrors TypeScript SDK):
  #   - DatasetNotFoundError for 404
  #   - DatasetPlanLimitError for 403 (resourceLimitMiddleware)
  #   - DatasetApiError for 400/401/403/409/422/5xx (HTTP errors)
  #   - ValueError / FileNotFoundError for client-side validation
  #
  # Initialization: from_global() classmethod + ensure_setup() pattern
  # (like PromptsFacade.from_global). Module-level __getattr__ exposes
  # a cached DatasetsFacade instance for langwatch.dataset.method() usage.
  #
  # Pydantic models: BaseModel with ConfigDict(extra="ignore") for
  # response types. TypedDict for column type inputs.
  #
  # Tracing: OpenTelemetry decorators on DatasetApiService methods.
  #
  # Pagination: list_datasets() accepts optional page/limit params and
  # returns a PaginatedResult with .data and .pagination. No auto-
  # pagination — users paginate explicitly.
  #
  # Async: Deferred to a future issue. All methods are synchronous.
  #
  # pandas: Lazy import inside to_pandas() only.

  # ── List Datasets ──────────────────────────────────────────────

  @integration @unimplemented
  Scenario: List datasets returns first page for the project
    Given the project has 3 datasets
    When I call langwatch.dataset.list_datasets()
    Then I receive a result with 3 DatasetInfo objects in .data
    And each DatasetInfo includes id, name, slug, and columnTypes
    And the result includes .pagination with total, page, limit, and totalPages

  @integration @unimplemented
  Scenario: List datasets with explicit pagination
    Given the project has 15 datasets
    When I call langwatch.dataset.list_datasets(page=2, limit=5)
    Then I receive 5 DatasetInfo objects from the second page
    And .pagination.total is 15

  @integration @unimplemented
  Scenario: List datasets returns empty result when project has no datasets
    Given the project has no datasets
    When I call langwatch.dataset.list_datasets()
    Then .data is an empty list
    And .pagination.total is 0

  @integration @unimplemented
  Scenario: List datasets propagates authentication errors
    Given the SDK is initialized with an invalid API key
    When I call langwatch.dataset.list_datasets()
    Then a DatasetApiError is raised indicating authentication failed

  # ── Create Dataset ─────────────────────────────────────────────

  @integration @unimplemented
  Scenario: Create a dataset with name and column types
    When I call langwatch.dataset.create_dataset(name="User Feedback", columns=[{"name": "input", "type": "string"}, {"name": "output", "type": "string"}])
    Then a DatasetInfo is returned with name "User Feedback" and slug "user-feedback"
    And the DatasetInfo has the specified column types

  @integration @unimplemented
  Scenario: Create a dataset with only a name returns no column types
    When I call langwatch.dataset.create_dataset(name="Simple Dataset")
    Then a DatasetInfo is returned with name "Simple Dataset"
    And columnTypes is an empty list

  @integration @unimplemented
  Scenario: Create a dataset with a conflicting name raises an error
    Given a dataset named "Existing" already exists
    When I call langwatch.dataset.create_dataset(name="Existing")
    Then a DatasetApiError is raised indicating a conflict

  @unit @unimplemented
  Scenario: Create dataset validates that name is not empty
    When I call langwatch.dataset.create_dataset(name="")
    Then a ValueError is raised indicating name is required

  # ── Get Dataset (existing) ─────────────────────────────────────

  @integration @unimplemented
  Scenario: Get dataset returns dataset with entries
    Given a dataset "my-dataset" exists with 5 records
    When I call langwatch.dataset.get_dataset("my-dataset")
    Then a Dataset object is returned with 5 entries
    And each entry has an id and an entry dict

  @integration @unimplemented
  Scenario: Get dataset by ID works the same as by slug
    Given a dataset with slug "my-data" and id "dataset_xyz" exists
    When I call langwatch.dataset.get_dataset("dataset_xyz")
    Then a Dataset object for "my-data" is returned

  @integration @unimplemented
  Scenario: Get non-existent dataset raises an error
    When I call langwatch.dataset.get_dataset("does-not-exist")
    Then a DatasetNotFoundError is raised

  # The paged read behind get_dataset() is specified in
  # specs/python-sdk/dataset-paged-read.feature.

  # ── Update Dataset ─────────────────────────────────────────────

  @integration @unimplemented
  Scenario: Update a dataset name
    Given a dataset with slug "old-name" exists
    When I call langwatch.dataset.update_dataset("old-name", name="New Name")
    Then the returned DatasetInfo has name "New Name" and slug "new-name"

  @integration @unimplemented
  Scenario: Update a dataset column types
    Given a dataset "my-dataset" exists
    When I call langwatch.dataset.update_dataset("my-dataset", columns=[{"name": "question", "type": "string"}])
    Then the returned DatasetInfo has the updated column types

  @integration @unimplemented
  Scenario: Update a non-existent dataset raises an error
    When I call langwatch.dataset.update_dataset("ghost", name="Whatever")
    Then a DatasetNotFoundError is raised

  # ── Delete Dataset ─────────────────────────────────────────────

  @integration @unimplemented
  Scenario: Delete a dataset archives it
    Given a dataset "to-delete" exists
    When I call langwatch.dataset.delete_dataset("to-delete")
    Then the operation completes without error

  @integration @unimplemented
  Scenario: Delete a non-existent dataset raises an error
    When I call langwatch.dataset.delete_dataset("nope")
    Then a DatasetNotFoundError is raised

  # ── List Records ──────────────────────────────────────────────

  @integration @unimplemented
  Scenario: List records returns paginated records for a dataset
    Given a dataset "my-dataset" exists with 10 records
    When I call langwatch.dataset.list_records("my-dataset")
    Then I receive a PaginatedResult with DatasetRecord items in .data
    And the result includes .pagination with total, page, limit, and totalPages

  @integration @unimplemented
  Scenario: List records with explicit pagination
    Given a dataset "my-dataset" exists with 100 records
    When I call langwatch.dataset.list_records("my-dataset", page=2, limit=20)
    Then I receive 20 DatasetRecord items from the second page

  @integration @unimplemented
  Scenario: List records for non-existent dataset raises an error
    When I call langwatch.dataset.list_records("ghost")
    Then a DatasetNotFoundError is raised

  # ── Create Records (Batch Add) ─────────────────────────────────

  @integration @unimplemented
  Scenario: Add records to an existing dataset
    Given a dataset "my-dataset" exists with columns [{"name": "input", "type": "string"}, {"name": "output", "type": "string"}]
    When I call langwatch.dataset.create_records("my-dataset", entries=[{"input": "hello", "output": "hi"}, {"input": "bye", "output": "goodbye"}])
    Then a list of 2 DatasetRecord objects is returned with generated IDs

  @integration @unimplemented
  Scenario: Add records to a non-existent dataset raises an error
    When I call langwatch.dataset.create_records("ghost", entries=[{"input": "x"}])
    Then a DatasetNotFoundError is raised

  @unit @unimplemented
  Scenario: Create records validates entries is not empty
    When I call langwatch.dataset.create_records("my-dataset", entries=[])
    Then a ValueError is raised indicating entries must not be empty

  # ── Update Record ───────────────────────────────────────────────

  @integration @unimplemented
  Scenario: Update a single record
    Given a dataset "my-dataset" has a record "rec-1" with entry {"input": "old"}
    When I call langwatch.dataset.update_record("my-dataset", "rec-1", entry={"input": "updated"})
    Then the returned DatasetRecord has entry {"input": "updated"}

  @integration @unimplemented
  Scenario: Update a non-existent record creates it
    Given a dataset "my-dataset" exists
    When I call langwatch.dataset.update_record("my-dataset", "rec-new", entry={"input": "new"})
    Then a DatasetRecord is returned with id "rec-new" and the given entry

  @integration @unimplemented
  Scenario: Update a record for non-existent dataset raises an error
    When I call langwatch.dataset.update_record("ghost", "rec-1", entry={"input": "x"})
    Then a DatasetNotFoundError is raised

  # ── Delete Records (Batch) ─────────────────────────────────────

  @integration @unimplemented
  Scenario: Delete records by IDs
    Given a dataset "my-dataset" has records "rec-1", "rec-2", "rec-3"
    When I call langwatch.dataset.delete_records("my-dataset", record_ids=["rec-1", "rec-2"])
    Then the result indicates 2 records were deleted

  @integration @unimplemented
  Scenario: Delete records for non-existent dataset raises an error
    When I call langwatch.dataset.delete_records("ghost", record_ids=["rec-1"])
    Then a DatasetNotFoundError is raised

  @unit @unimplemented
  Scenario: Delete records validates record_ids is not empty
    When I call langwatch.dataset.delete_records("my-dataset", record_ids=[])
    Then a ValueError is raised indicating record_ids must not be empty

  # ── Upload File ─────────────────────────────────────────────────

  @integration @unimplemented
  Scenario: Upload creates dataset when it does not exist
    Given no dataset "new-data" exists
    And a local CSV file "data.csv" with 3 rows
    When I call langwatch.dataset.upload("new-data", file_path="data.csv")
    Then a new dataset "new-data" is created with the file contents
    And the result indicates 3 records were created

  @integration @unimplemented
  Scenario: Upload appends to existing dataset by default
    Given a dataset "my-dataset" exists with 5 records
    And a local CSV file "more.csv" with 2 rows
    When I call langwatch.dataset.upload("my-dataset", file_path="more.csv")
    Then the 2 rows are appended to the existing 5 records

  @integration @unimplemented
  Scenario: Upload with if_exists=replace replaces every existing record with the file's rows
    Given a dataset "my-dataset" exists with 5 records
    And a local CSV file "fresh.csv" with 3 rows
    When I call langwatch.dataset.upload("my-dataset", file_path="fresh.csv", if_exists="replace")
    Then the 3 new rows are uploaded first
    And the 5 records that were there before are removed after the upload succeeded
    And the dataset now has only the 3 new records

  @integration @unimplemented
  Scenario: Upload with if_exists=replace keeps the existing records when the file is refused
    Given a dataset "my-dataset" exists with 5 records
    And a local CSV file "wrong.csv" whose columns do not match the dataset's
    When I call langwatch.dataset.upload("my-dataset", file_path="wrong.csv", if_exists="replace")
    Then a DatasetApiError is raised with the server's refusal
    And the dataset still has its 5 records

  @integration @unimplemented
  Scenario: Upload with if_exists=replace keeps both old and new records when the old ones cannot be removed
    Given a dataset "my-dataset" exists with 5 records
    And removing records fails after the file was uploaded
    When I call langwatch.dataset.upload("my-dataset", file_path="fresh.csv", if_exists="replace")
    Then a DatasetApiError is raised whose operation is "replace: remove old records"
    And the dataset has both the 5 old records and the new ones, never fewer than before

  @integration @unimplemented
  Scenario: Upload with if_exists=error raises when dataset exists
    Given a dataset "my-dataset" exists
    And a local CSV file "data.csv" with 1 row
    When I call langwatch.dataset.upload("my-dataset", file_path="data.csv", if_exists="error")
    Then a DatasetApiError is raised indicating the dataset already exists

  @integration @unimplemented
  Scenario: Upload supports JSON files
    Given a dataset "my-dataset" exists
    And a local JSON file "data.json" with 2 records
    When I call langwatch.dataset.upload("my-dataset", file_path="data.json")
    Then the result indicates records were created

  @integration @unimplemented
  Scenario: Upload supports JSONL files
    Given a dataset "my-dataset" exists
    And a local JSONL file "data.jsonl" with 2 records
    When I call langwatch.dataset.upload("my-dataset", file_path="data.jsonl")
    Then the result indicates records were created

  @unit @unimplemented
  Scenario: Upload validates that file exists
    When I call langwatch.dataset.upload("my-dataset", file_path="nonexistent.csv")
    Then a FileNotFoundError is raised

  @unit @unimplemented
  Scenario: Upload validates supported file extensions
    Given a local file "data.parquet" exists
    When I call langwatch.dataset.upload("my-dataset", file_path="data.parquet")
    Then a ValueError is raised indicating the file format is not supported

  @unit @unimplemented
  Scenario: Upload validates if_exists parameter
    When I call langwatch.dataset.upload("my-dataset", file_path="data.csv", if_exists="invalid")
    Then a ValueError is raised indicating invalid if_exists value

  # ── SDK Initialization ──────────────────────────────────────────

  @integration @unimplemented
  Scenario: SDK auto-initializes from environment variables
    Given LANGWATCH_API_KEY is set in the environment
    And the SDK has not been explicitly initialized
    When I call any dataset method
    Then the SDK initializes automatically using the environment API key
    And the method executes successfully

  @integration @unimplemented
  Scenario: SDK raises error when no API key is available
    Given LANGWATCH_API_KEY is not set in the environment
    And the SDK has not been explicitly initialized
    When I call any dataset method
    Then a RuntimeError is raised indicating the API key is missing

  # ── Return Types ────────────────────────────────────────────────

  @unit @unimplemented
  Scenario: Dataset object exposes entries as list of DatasetEntry
    Given a raw API response with 3 records
    When the response is converted to a Dataset object
    Then the Dataset has 3 DatasetEntry items
    And each DatasetEntry has id and entry attributes

  @unit @unimplemented
  Scenario: Dataset.to_pandas converts entries to a DataFrame
    Given a Dataset object with 2 entries having keys "input" and "output"
    When I call dataset.to_pandas()
    Then I receive a pandas DataFrame with 2 rows and columns "input" and "output"

  @unit @unimplemented
  Scenario: DatasetInfo object exposes dataset metadata without records
    Given a raw list/create/update API response
    When the response is converted to a DatasetInfo object
    Then it has id, name, slug, and columnTypes attributes
    And it does not contain record entries

  @unit @unimplemented
  Scenario: PaginatedResult exposes data list and pagination metadata
    Given a raw paginated API response with 3 items and total 10
    When the response is converted to a PaginatedResult
    Then .data contains 3 DatasetInfo items
    And .pagination.total is 10
    And .pagination.page, .limit, and .totalPages are present
