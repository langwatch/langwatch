from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_test_response_200_traces_item_previous_type_0_status import (
    PostApiMonitorsTestResponse200TracesItemPreviousType0Status,
)

T = TypeVar("T", bound="PostApiMonitorsTestResponse200TracesItemPreviousType0")


@_attrs_define
class PostApiMonitorsTestResponse200TracesItemPreviousType0:
    """
    Attributes:
        status (PostApiMonitorsTestResponse200TracesItemPreviousType0Status):
        passed (bool | None):
        score (float | None):
        label (None | str):
    """

    status: PostApiMonitorsTestResponse200TracesItemPreviousType0Status
    passed: bool | None
    score: float | None
    label: None | str

    def to_dict(self) -> dict[str, Any]:
        status = self.status.value

        passed: bool | None
        passed = self.passed

        score: float | None
        score = self.score

        label: None | str
        label = self.label

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "status": status,
                "passed": passed,
                "score": score,
                "label": label,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        status = PostApiMonitorsTestResponse200TracesItemPreviousType0Status(d.pop("status"))

        def _parse_passed(data: object) -> bool | None:
            if data is None:
                return data
            return cast(bool | None, data)

        passed = _parse_passed(d.pop("passed"))

        def _parse_score(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        score = _parse_score(d.pop("score"))

        def _parse_label(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        label = _parse_label(d.pop("label"))

        post_api_monitors_test_response_200_traces_item_previous_type_0 = cls(
            status=status,
            passed=passed,
            score=score,
            label=label,
        )

        return post_api_monitors_test_response_200_traces_item_previous_type_0
