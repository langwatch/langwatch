"""
Unit tests for DatasetsFacade client-side validation logic.

Covers:
  - @unit Scenario: Create dataset validates that name is not empty
  - @unit Scenario: Create records validates entries is not empty
  - @unit Scenario: Delete records validates record_ids is not empty
  - @unit Scenario: Upload validates that file exists
  - @unit Scenario: Upload validates supported file extensions
"""

import os
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from unittest.mock import MagicMock

import pytest

pytestmark = pytest.mark.unit

from langwatch.dataset.dataset_facade import DatasetsFacade


@pytest.fixture
def facade():
    """Create a DatasetsFacade with a mocked REST API client."""
    mock_client = MagicMock()
    return DatasetsFacade(mock_client)


class TestDatasetsFacade:
    """DatasetsFacade"""

    class TestCreateDataset:
        """create_dataset()"""

        def test_raises_value_error_when_name_is_empty(self, facade):
            """@unit Scenario: Create dataset validates that name is not empty"""
            with pytest.raises(ValueError, match="name is required"):
                facade.create_dataset("")

        def test_raises_value_error_when_name_is_whitespace(self, facade):
            with pytest.raises(ValueError, match="name is required"):
                facade.create_dataset("   ")

    class TestCreateRecords:
        """create_records()"""

        def test_raises_value_error_when_entries_is_empty(self, facade):
            """@unit Scenario: Create records validates entries is not empty"""
            with pytest.raises(ValueError, match="Entries must not be empty"):
                facade.create_records("my-dataset", entries=[])

        def test_returns_list_of_dataset_records(self, facade):
            """create_records() returns created DatasetRecord objects"""
            facade._api.create_records = MagicMock(return_value=[
                {"id": "rec_1", "entry": {"input": "hello"}, "createdAt": "2026-01-01"},
                {"id": "rec_2", "entry": {"input": "world"}, "createdAt": "2026-01-01"},
            ])
            result = facade.create_records(
                "my-dataset", entries=[{"input": "hello"}, {"input": "world"}]
            )
            assert len(result) == 2
            assert result[0].id == "rec_1"
            assert result[1].id == "rec_2"
            assert result[0].entry == {"input": "hello"}

    class TestDeleteRecords:
        """delete_records()"""

        def test_raises_value_error_when_record_ids_is_empty(self, facade):
            """@unit Scenario: Delete records validates record_ids is not empty"""
            with pytest.raises(ValueError, match="record_ids must not be empty"):
                facade.delete_records("my-dataset", record_ids=[])

        def test_returns_deleted_count_as_int(self, facade):
            """delete_records() returns int (deleted count)"""
            facade._api.delete_records = MagicMock(return_value=3)
            result = facade.delete_records(
                "my-dataset", record_ids=["r1", "r2", "r3"]
            )
            assert result == 3
            assert isinstance(result, int)

    class TestUpload:
        """upload()"""

        def test_raises_file_not_found_when_file_missing(self, facade):
            """@unit Scenario: Upload validates that file exists"""
            with pytest.raises(FileNotFoundError):
                facade.upload("my-dataset", file_path="nonexistent.csv")

        def test_raises_value_error_for_unsupported_extension(self, facade):
            """@unit Scenario: Upload validates supported file extensions"""
            with tempfile.NamedTemporaryFile(suffix=".parquet", delete=False) as f:
                tmp_path = f.name
            try:
                with pytest.raises(ValueError, match="Unsupported file format"):
                    facade.upload("my-dataset", file_path=tmp_path)
            finally:
                os.unlink(tmp_path)

        def test_validates_if_exists_value(self, facade):
            """@unit Scenario: Upload validates if_exists parameter"""
            with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as f:
                tmp_path = f.name
            try:
                with pytest.raises(ValueError, match="Invalid if_exists value"):
                    facade.upload("my-dataset", file_path=tmp_path, if_exists="invalid")
            finally:
                os.unlink(tmp_path)

        def test_accepts_csv_extension(self, facade):
            """CSV files are accepted by validation."""
            with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as f:
                tmp_path = f.name
            try:
                facade._api.upload_to_existing = MagicMock(
                    return_value={"datasetId": "ds_1", "recordsCreated": 1}
                )
                result = facade.upload("my-dataset", file_path=tmp_path)
                assert result.recordsCreated == 1
            finally:
                os.unlink(tmp_path)

        def test_accepts_json_extension(self, facade, tmp_path):
            """JSON files are accepted by validation."""
            json_file = tmp_path / "data.json"
            json_file.write_text('[{"input": "hello"}]')
            facade._api.upload_to_existing = MagicMock(
                return_value={"datasetId": "ds_1", "recordsCreated": 1}
            )
            result = facade.upload("my-dataset", file_path=str(json_file))
            assert result.recordsCreated == 1

        def test_accepts_jsonl_extension(self, facade):
            """JSONL files are accepted by validation."""
            with tempfile.NamedTemporaryFile(suffix=".jsonl", delete=False) as f:
                tmp_path = f.name
            try:
                facade._api.upload_to_existing = MagicMock(
                    return_value={"datasetId": "ds_1", "recordsCreated": 2}
                )
                result = facade.upload("my-dataset", file_path=tmp_path)
                assert result.recordsCreated == 2
            finally:
                os.unlink(tmp_path)

        def test_append_creates_when_not_found(self, facade):
            """@integration Scenario: Upload creates dataset when it does not exist"""
            from langwatch.dataset.errors import DatasetNotFoundError

            with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as f:
                tmp_path = f.name
            try:
                facade._api.upload_to_existing = MagicMock(
                    side_effect=DatasetNotFoundError("Not found")
                )
                facade._api.create_from_file = MagicMock(
                    return_value={
                        "dataset": {
                            "id": "ds_new",
                            "name": "new-data",
                            "slug": "new-data",
                            "columnTypes": [],
                        },
                        "recordsCreated": 3,
                    }
                )
                result = facade.upload("new-data", file_path=tmp_path)
                assert result.recordsCreated == 3
                assert result.dataset is not None
                assert result.dataset.name == "new-data"
                facade._api.create_from_file.assert_called_once()
            finally:
                os.unlink(tmp_path)

        def test_append_uploads_to_existing(self, facade):
            """@integration Scenario: Upload appends to existing dataset by default"""
            with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as f:
                tmp_path = f.name
            try:
                facade._api.upload_to_existing = MagicMock(
                    return_value={"datasetId": "ds_1", "recordsCreated": 2}
                )
                result = facade.upload("my-dataset", file_path=tmp_path)
                assert result.recordsCreated == 2
                assert result.datasetId == "ds_1"
                facade._api.upload_to_existing.assert_called_once()
            finally:
                os.unlink(tmp_path)

        def test_replace_keeps_existing_records_when_upload_is_refused(self, facade):
            """@integration Scenario: Upload with if_exists=replace keeps the existing records when the file is refused"""
            from langwatch.dataset.errors import DatasetApiError

            store = _StoredDataset(facade, old_ids=["r1", "r2", "r3"], upload="refuse")
            with (
                _csv_file("id,output\nhello,world\n") as tmp_path,
                pytest.raises(DatasetApiError) as raised,
            ):
                facade.upload("my-dataset", file_path=tmp_path, if_exists="replace")

            assert raised.value.status_code == 422
            assert store.deleted == []
            assert store.row_ids() == ["r1", "r2", "r3"]

        def test_replace_leaves_only_the_new_records(self, facade):
            """@integration Scenario: Upload with if_exists=replace replaces every existing record with the file's rows"""
            old_ids = [f"r{i}" for i in range(1001)]
            store = _StoredDataset(facade, old_ids=old_ids, upload="accept")
            with _csv_file("input,output\nhello,world\n") as tmp_path:
                result = facade.upload("my-dataset", file_path=tmp_path, if_exists="replace")

            assert result.recordsCreated == 1
            assert [len(batch) for batch in store.deleted] == [1000, 1]
            assert store.row_ids() == ["new-1"]

        def test_replace_says_both_are_there_when_removing_old_records_fails(
            self, facade
        ):
            """@integration Scenario: Upload with if_exists=replace keeps both old and new records when the old ones cannot be removed"""
            from langwatch.dataset.errors import DatasetApiError

            store = _StoredDataset(
                facade, old_ids=["r1", "r2"], upload="accept", deletes_before_failure=0
            )
            with (
                _csv_file("input,output\nhello,world\n") as tmp_path,
                pytest.raises(DatasetApiError) as raised,
            ):
                facade.upload("my-dataset", file_path=tmp_path, if_exists="replace")

            assert raised.value.operation == "replace: remove old records"
            assert raised.value.status_code == 500
            assert store.row_ids() == ["r1", "r2", "new-1"]

        def test_replace_keeps_old_records_not_yet_removed_when_a_later_batch_fails(
            self, facade
        ):
            """A removal that fails after one batch keeps the rest and the new rows."""
            from langwatch.dataset.errors import DatasetApiError

            old_ids = [f"r{i}" for i in range(2000)]
            store = _StoredDataset(
                facade, old_ids=old_ids, upload="accept", deletes_before_failure=1
            )
            with (
                _csv_file("input,output\nhello,world\n") as tmp_path,
                pytest.raises(DatasetApiError) as raised,
            ):
                facade.upload("my-dataset", file_path=tmp_path, if_exists="replace")

            assert raised.value.operation == "replace: remove old records"
            assert store.deleted == [old_ids[:1000]]
            assert store.row_ids() == [*old_ids[1000:], "new-1"]

        def test_replace_creates_when_not_found(self, facade):
            """replace mode creates dataset when it does not exist"""
            with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as f:
                tmp_path = f.name
            try:
                facade._api.dataset_exists = MagicMock(return_value=False)
                facade._api.create_from_file = MagicMock(
                    return_value={
                        "dataset": {
                            "id": "ds_new",
                            "name": "my-dataset",
                            "slug": "my-dataset",
                            "columnTypes": [],
                        },
                        "recordsCreated": 3,
                    }
                )
                result = facade.upload("my-dataset", file_path=tmp_path, if_exists="replace")
                assert result.recordsCreated == 3
                assert result.dataset is not None
                facade._api.create_from_file.assert_called_once()
            finally:
                os.unlink(tmp_path)

        def test_error_raises_when_exists(self, facade):
            """@integration Scenario: Upload with if_exists=error raises when dataset exists"""
            from langwatch.dataset.errors import DatasetApiError

            with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as f:
                tmp_path = f.name
            try:
                facade._api.dataset_exists = MagicMock(return_value=True)
                with pytest.raises(DatasetApiError, match="Dataset already exists"):
                    facade.upload("my-dataset", file_path=tmp_path, if_exists="error")
            finally:
                os.unlink(tmp_path)

        def test_error_creates_when_not_found(self, facade):
            """error mode creates dataset when it does not exist"""
            with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as f:
                tmp_path = f.name
            try:
                facade._api.dataset_exists = MagicMock(return_value=False)
                facade._api.create_from_file = MagicMock(
                    return_value={
                        "dataset": {
                            "id": "ds_new",
                            "name": "my-dataset",
                            "slug": "my-dataset",
                            "columnTypes": [],
                        },
                        "recordsCreated": 1,
                    }
                )
                result = facade.upload("my-dataset", file_path=tmp_path, if_exists="error")
                assert result.recordsCreated == 1
                assert result.dataset is not None
                facade._api.create_from_file.assert_called_once()
            finally:
                os.unlink(tmp_path)

    class TestListDatasets:
        """list_datasets()"""

        def test_returns_paginated_result(self, facade):
            facade._api.list_datasets = MagicMock(
                return_value={
                    "data": [
                        {
                            "id": "ds_1",
                            "name": "Dataset 1",
                            "slug": "dataset-1",
                            "columnTypes": [],
                        }
                    ],
                    "pagination": {
                        "page": 1,
                        "limit": 10,
                        "total": 1,
                        "totalPages": 1,
                    },
                }
            )
            result = facade.list_datasets()
            assert len(result.data) == 1
            assert result.data[0].name == "Dataset 1"
            assert result.pagination.total == 1

        def test_returns_empty_result(self, facade):
            """list_datasets() returns empty .data and .pagination.total is 0"""
            facade._api.list_datasets = MagicMock(
                return_value={
                    "data": [],
                    "pagination": {
                        "page": 1,
                        "limit": 10,
                        "total": 0,
                        "totalPages": 0,
                    },
                }
            )
            result = facade.list_datasets()
            assert result.data == []
            assert result.pagination.total == 0

    class TestGetDataset:
        """get_dataset()"""

        def test_returns_dataset_with_entries(self, facade):
            facade._api.get_dataset = MagicMock(
                return_value={
                    "id": "ds_1",
                    "name": "My Dataset",
                    "slug": "my-dataset",
                    "data": [
                        {"id": "r1", "entry": {"input": "hello"}},
                        {"id": "r2", "entry": {"input": "bye"}},
                    ],
                }
            )
            ds = facade.get_dataset("my-dataset")
            assert len(ds.entries) == 2
            assert ds.entries[0].id == "r1"
            assert ds.entries[0].entry == {"input": "hello"}

        def test_gets_dataset_by_id(self, facade):
            """get_dataset() by ID works the same as by slug"""
            facade._api.get_dataset = MagicMock(
                return_value={
                    "id": "dataset_xyz",
                    "name": "my-data",
                    "slug": "my-data",
                    "data": [],
                }
            )
            ds = facade.get_dataset("dataset_xyz")
            assert ds.slug == "my-data"
            assert ds.id == "dataset_xyz"
            facade._api.get_dataset.assert_called_once_with("dataset_xyz", tracer=None)

        def test_forwards_ignore_tracing_as_noop_tracer(self, facade):
            """get_dataset(ignore_tracing=True) passes a NoOpTracer to the API service"""
            from opentelemetry.trace import NoOpTracer

            facade._api.get_dataset = MagicMock(
                return_value={
                    "id": "ds_1",
                    "name": "test",
                    "slug": "test",
                    "data": [],
                }
            )
            facade.get_dataset("test", ignore_tracing=True)
            call_kwargs = facade._api.get_dataset.call_args
            assert isinstance(call_kwargs.kwargs["tracer"], NoOpTracer)

    class TestUpdateDataset:
        """update_dataset()"""

        def test_returns_dataset_info(self, facade):
            facade._api.update_dataset = MagicMock(
                return_value={
                    "id": "ds_1",
                    "name": "New Name",
                    "slug": "new-name",
                    "columnTypes": [],
                }
            )
            info = facade.update_dataset("old-name", name="New Name")
            assert info.name == "New Name"
            assert info.slug == "new-name"

        def test_updates_column_types(self, facade):
            """update_dataset() with column types returns updated DatasetInfo"""
            facade._api.update_dataset = MagicMock(
                return_value={
                    "id": "ds_1",
                    "name": "my-dataset",
                    "slug": "my-dataset",
                    "columnTypes": [{"name": "question", "type": "string"}],
                }
            )
            info = facade.update_dataset(
                "my-dataset",
                columns=[{"name": "question", "type": "string"}],
            )
            assert len(info.columnTypes) == 1
            assert info.columnTypes[0].name == "question"
            assert info.columnTypes[0].type == "string"

    class TestDeleteDataset:
        """delete_dataset()"""

        def test_completes_without_error(self, facade):
            facade._api.delete_dataset = MagicMock(return_value=None)
            # Should not raise
            facade.delete_dataset("to-delete")
            facade._api.delete_dataset.assert_called_once_with("to-delete")

    class TestListRecords:
        """list_records()"""

        def test_returns_paginated_result_of_dataset_records(self, facade):
            """list_records() returns PaginatedResult[DatasetRecord]"""
            facade._api.list_records = MagicMock(
                return_value={
                    "data": [
                        {"id": "rec_1", "entry": {"input": "hello"}, "createdAt": "2026-01-01"},
                        {"id": "rec_2", "entry": {"input": "world"}, "createdAt": "2026-01-01"},
                    ],
                    "pagination": {
                        "page": 1,
                        "limit": 10,
                        "total": 2,
                        "totalPages": 1,
                    },
                }
            )
            result = facade.list_records("my-dataset")
            assert len(result.data) == 2
            assert result.data[0].id == "rec_1"
            assert result.data[0].entry == {"input": "hello"}
            assert result.data[1].id == "rec_2"
            assert result.pagination.total == 2
            assert result.pagination.page == 1

    class TestUpdateRecord:
        """update_record()"""

        def test_returns_dataset_record(self, facade):
            facade._api.update_record = MagicMock(
                return_value={
                    "id": "rec-1",
                    "datasetId": "ds_1",
                    "entry": {"input": "updated"},
                }
            )
            record = facade.update_record(
                "my-dataset", "rec-1", entry={"input": "updated"}
            )
            assert record.id == "rec-1"
            assert record.entry == {"input": "updated"}

        def test_upserts_non_existent_record(self, facade):
            """update_record() for non-existent record creates it (upsert)"""
            facade._api.update_record = MagicMock(
                return_value={
                    "id": "rec-new",
                    "datasetId": "ds_1",
                    "entry": {"input": "new"},
                }
            )
            record = facade.update_record(
                "my-dataset", "rec-new", entry={"input": "new"}
            )
            assert record.id == "rec-new"
            assert record.entry == {"input": "new"}


@contextmanager
def _csv_file(content: str) -> Iterator[str]:
    with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False) as f:
        f.write(content)
        tmp_path = f.name
    try:
        yield tmp_path
    finally:
        os.unlink(tmp_path)


class _StoredDataset:
    """A dataset held by a fake API: rows by id, paged like the server."""

    def __init__(self, facade, *, old_ids, upload, deletes_before_failure=None):
        from langwatch.dataset.errors import DatasetApiError

        self.rows = dict.fromkeys(old_ids)
        self.deleted: list = []

        def list_records(slug_or_id, *, page=1, limit=50):
            ids = list(self.rows)
            return {"data": [{"id": i} for i in ids[(page - 1) * limit : page * limit]]}

        def delete_records(slug_or_id, *, record_ids):
            if (
                deletes_before_failure is not None
                and len(self.deleted) >= deletes_before_failure
            ):
                raise DatasetApiError(
                    "Internal", status_code=500, operation="delete_records"
                )
            self.deleted.append(record_ids)
            for record_id in record_ids:
                self.rows.pop(record_id, None)
            return len(record_ids)

        def upload_to_existing(slug_or_id, *, file_path):
            if upload == "refuse":
                raise DatasetApiError(
                    "column_mismatch", status_code=422, operation="upload_to_existing"
                )
            self.rows["new-1"] = None
            return {"datasetId": "ds_1", "recordsCreated": 1}

        facade._api.dataset_exists = MagicMock(return_value=True)
        facade._api.list_records = MagicMock(side_effect=list_records)
        facade._api.list_all_record_ids = MagicMock(
            side_effect=lambda _slug: list(self.rows)
        )
        facade._api.delete_records = MagicMock(side_effect=delete_records)
        facade._api.upload_to_existing = MagicMock(side_effect=upload_to_existing)

    def row_ids(self) -> list:
        return list(self.rows)
