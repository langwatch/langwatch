from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_evaluators_test_body_evaluator import PostApiEvaluatorsTestBodyEvaluator
    from ..models.post_api_evaluators_test_body_rows_item import PostApiEvaluatorsTestBodyRowsItem


T = TypeVar("T", bound="PostApiEvaluatorsTestBody")


@_attrs_define
class PostApiEvaluatorsTestBody:
    """
    Attributes:
        rows (list[PostApiEvaluatorsTestBodyRowsItem]): The rows to judge, 1 to 50.
        evaluator_id (str | Unset): A saved evaluator.
        evaluator_label (str | Unset): The evaluator's deploy label to run. Default: its latest version.
        evaluator_version (int | Unset): The evaluator's version to run, in place of a label.
        evaluator (PostApiEvaluatorsTestBodyEvaluator | Unset): An evaluator that is not saved, in place of evaluatorId.
        limit_usd (float | Unset): The spending limit of this request, in USD. Needed for every evaluator that can cost
            money. No judge call starts once the calls made and running are expected to go over it. A call can cost more
            than its estimate, and the first call on a dataset or on rows you send has no estimate, so the total can end
            above the limit. It cannot stop a topic evaluation, which groups up to 100 texts in one go, nor calls whose cost
            LangWatch cannot read, such as a workflow's, custom code's, the organization's own decision model's or a model's
            with no known price: there the number of rows is the only cap.
    """

    rows: list[PostApiEvaluatorsTestBodyRowsItem]
    evaluator_id: str | Unset = UNSET
    evaluator_label: str | Unset = UNSET
    evaluator_version: int | Unset = UNSET
    evaluator: PostApiEvaluatorsTestBodyEvaluator | Unset = UNSET
    limit_usd: float | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        rows = []
        for rows_item_data in self.rows:
            rows_item = rows_item_data.to_dict()
            rows.append(rows_item)

        evaluator_id = self.evaluator_id

        evaluator_label = self.evaluator_label

        evaluator_version = self.evaluator_version

        evaluator: dict[str, Any] | Unset = UNSET
        if not isinstance(self.evaluator, Unset):
            evaluator = self.evaluator.to_dict()

        limit_usd = self.limit_usd

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "rows": rows,
            }
        )
        if evaluator_id is not UNSET:
            field_dict["evaluatorId"] = evaluator_id
        if evaluator_label is not UNSET:
            field_dict["evaluatorLabel"] = evaluator_label
        if evaluator_version is not UNSET:
            field_dict["evaluatorVersion"] = evaluator_version
        if evaluator is not UNSET:
            field_dict["evaluator"] = evaluator
        if limit_usd is not UNSET:
            field_dict["limitUsd"] = limit_usd

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_evaluators_test_body_evaluator import PostApiEvaluatorsTestBodyEvaluator
        from ..models.post_api_evaluators_test_body_rows_item import PostApiEvaluatorsTestBodyRowsItem

        d = dict(src_dict)
        rows = []
        _rows = d.pop("rows")
        for rows_item_data in _rows:
            rows_item = PostApiEvaluatorsTestBodyRowsItem.from_dict(rows_item_data)

            rows.append(rows_item)

        evaluator_id = d.pop("evaluatorId", UNSET)

        evaluator_label = d.pop("evaluatorLabel", UNSET)

        evaluator_version = d.pop("evaluatorVersion", UNSET)

        _evaluator = d.pop("evaluator", UNSET)
        evaluator: PostApiEvaluatorsTestBodyEvaluator | Unset
        if isinstance(_evaluator, Unset):
            evaluator = UNSET
        else:
            evaluator = PostApiEvaluatorsTestBodyEvaluator.from_dict(_evaluator)

        limit_usd = d.pop("limitUsd", UNSET)

        post_api_evaluators_test_body = cls(
            rows=rows,
            evaluator_id=evaluator_id,
            evaluator_label=evaluator_label,
            evaluator_version=evaluator_version,
            evaluator=evaluator,
            limit_usd=limit_usd,
        )

        return post_api_evaluators_test_body
