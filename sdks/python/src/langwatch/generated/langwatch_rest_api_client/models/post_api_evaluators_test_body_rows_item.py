from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_evaluators_test_body_rows_item_variables import PostApiEvaluatorsTestBodyRowsItemVariables


T = TypeVar("T", bound="PostApiEvaluatorsTestBodyRowsItem")


@_attrs_define
class PostApiEvaluatorsTestBodyRowsItem:
    """
    Attributes:
        variables (PostApiEvaluatorsTestBodyRowsItemVariables): What the evaluator reads, by name, e.g.
            {"input":"...","output":"..."}.
        id (str | Unset): Names the row in the answer. Default: its place, from 1.
        expected (str | Unset): The answer you expect, such as true, false, a label or a score.
        trace_id (str | Unset): The trace the row came from: an LLM judge also gets the files of that trace.
    """

    variables: PostApiEvaluatorsTestBodyRowsItemVariables
    id: str | Unset = UNSET
    expected: str | Unset = UNSET
    trace_id: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        variables = self.variables.to_dict()

        id = self.id

        expected = self.expected

        trace_id = self.trace_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "variables": variables,
            }
        )
        if id is not UNSET:
            field_dict["id"] = id
        if expected is not UNSET:
            field_dict["expected"] = expected
        if trace_id is not UNSET:
            field_dict["traceId"] = trace_id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_evaluators_test_body_rows_item_variables import (
            PostApiEvaluatorsTestBodyRowsItemVariables,
        )

        d = dict(src_dict)
        variables = PostApiEvaluatorsTestBodyRowsItemVariables.from_dict(d.pop("variables"))

        id = d.pop("id", UNSET)

        expected = d.pop("expected", UNSET)

        trace_id = d.pop("traceId", UNSET)

        post_api_evaluators_test_body_rows_item = cls(
            variables=variables,
            id=id,
            expected=expected,
            trace_id=trace_id,
        )

        return post_api_evaluators_test_body_rows_item
