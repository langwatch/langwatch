from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_backtest_dataset_body_columns import PostApiMonitorsBacktestDatasetBodyColumns
    from ..models.post_api_monitors_backtest_dataset_body_evaluator import PostApiMonitorsBacktestDatasetBodyEvaluator


T = TypeVar("T", bound="PostApiMonitorsBacktestDatasetBody")


@_attrs_define
class PostApiMonitorsBacktestDatasetBody:
    """
    Attributes:
        dataset_id (str): The dataset's id or slug.
        columns (PostApiMonitorsBacktestDatasetBodyColumns): The dataset column each of the evaluator's variables reads,
            by variable name.
        monitor_id (str | Unset): A saved online evaluation, as GET /api/v1/monitors lists it. The other fields change
            what is tested; nothing is saved.
        evaluator_id (str | Unset): A saved evaluator, in place of the online evaluation's own.
        evaluator_label (str | Unset): The evaluator's deploy label to run. Default: its latest version.
        evaluator_version (int | Unset): The evaluator's version to run, in place of a label.
        evaluator (PostApiMonitorsBacktestDatasetBodyEvaluator | Unset): An evaluator that is not saved, in place of
            evaluatorId.
        expected_column (None | str | Unset): The column with the expected answer. Left out, nothing is compared.
        limit_usd (float | Unset): The spending limit of this request, in USD. Needed for every evaluator that can cost
            money. No judge call starts once the calls made and running are expected to go over it. A call can cost more
            than its estimate, and the first call on a dataset or on rows you send has no estimate, so the total can end
            above the limit. It cannot stop calls whose cost LangWatch cannot read, such as a workflow's, custom code's, the
            organization's own decision model's or a model's with no known price: there the number of rows is the only cap.
        limit (int | Unset): How many rows to judge, from the first, 1 to 50. Default: 20.
    """

    dataset_id: str
    columns: PostApiMonitorsBacktestDatasetBodyColumns
    monitor_id: str | Unset = UNSET
    evaluator_id: str | Unset = UNSET
    evaluator_label: str | Unset = UNSET
    evaluator_version: int | Unset = UNSET
    evaluator: PostApiMonitorsBacktestDatasetBodyEvaluator | Unset = UNSET
    expected_column: None | str | Unset = UNSET
    limit_usd: float | Unset = UNSET
    limit: int | Unset = 20

    def to_dict(self) -> dict[str, Any]:
        dataset_id = self.dataset_id

        columns = self.columns.to_dict()

        monitor_id = self.monitor_id

        evaluator_id = self.evaluator_id

        evaluator_label = self.evaluator_label

        evaluator_version = self.evaluator_version

        evaluator: dict[str, Any] | Unset = UNSET
        if not isinstance(self.evaluator, Unset):
            evaluator = self.evaluator.to_dict()

        expected_column: None | str | Unset
        if isinstance(self.expected_column, Unset):
            expected_column = UNSET
        else:
            expected_column = self.expected_column

        limit_usd = self.limit_usd

        limit = self.limit

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "datasetId": dataset_id,
                "columns": columns,
            }
        )
        if monitor_id is not UNSET:
            field_dict["monitorId"] = monitor_id
        if evaluator_id is not UNSET:
            field_dict["evaluatorId"] = evaluator_id
        if evaluator_label is not UNSET:
            field_dict["evaluatorLabel"] = evaluator_label
        if evaluator_version is not UNSET:
            field_dict["evaluatorVersion"] = evaluator_version
        if evaluator is not UNSET:
            field_dict["evaluator"] = evaluator
        if expected_column is not UNSET:
            field_dict["expectedColumn"] = expected_column
        if limit_usd is not UNSET:
            field_dict["limitUsd"] = limit_usd
        if limit is not UNSET:
            field_dict["limit"] = limit

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_backtest_dataset_body_columns import PostApiMonitorsBacktestDatasetBodyColumns
        from ..models.post_api_monitors_backtest_dataset_body_evaluator import (
            PostApiMonitorsBacktestDatasetBodyEvaluator,
        )

        d = dict(src_dict)
        dataset_id = d.pop("datasetId")

        columns = PostApiMonitorsBacktestDatasetBodyColumns.from_dict(d.pop("columns"))

        monitor_id = d.pop("monitorId", UNSET)

        evaluator_id = d.pop("evaluatorId", UNSET)

        evaluator_label = d.pop("evaluatorLabel", UNSET)

        evaluator_version = d.pop("evaluatorVersion", UNSET)

        _evaluator = d.pop("evaluator", UNSET)
        evaluator: PostApiMonitorsBacktestDatasetBodyEvaluator | Unset
        if isinstance(_evaluator, Unset):
            evaluator = UNSET
        else:
            evaluator = PostApiMonitorsBacktestDatasetBodyEvaluator.from_dict(_evaluator)

        def _parse_expected_column(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        expected_column = _parse_expected_column(d.pop("expectedColumn", UNSET))

        limit_usd = d.pop("limitUsd", UNSET)

        limit = d.pop("limit", UNSET)

        post_api_monitors_backtest_dataset_body = cls(
            dataset_id=dataset_id,
            columns=columns,
            monitor_id=monitor_id,
            evaluator_id=evaluator_id,
            evaluator_label=evaluator_label,
            evaluator_version=evaluator_version,
            evaluator=evaluator,
            expected_column=expected_column,
            limit_usd=limit_usd,
            limit=limit,
        )

        return post_api_monitors_backtest_dataset_body
