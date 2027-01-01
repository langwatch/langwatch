from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0")


@_attrs_define
class GetApiMonitorsByMonitorIdTopicsResponse200TopicsItemResolvedType0:
    """
    Attributes:
        share (float):
        passed (int):
        judged (int):
    """

    share: float
    passed: int
    judged: int

    def to_dict(self) -> dict[str, Any]:
        share = self.share

        passed = self.passed

        judged = self.judged

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "share": share,
                "passed": passed,
                "judged": judged,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        share = d.pop("share")

        passed = d.pop("passed")

        judged = d.pop("judged")

        get_api_monitors_by_monitor_id_topics_response_200_topics_item_resolved_type_0 = cls(
            share=share,
            passed=passed,
            judged=judged,
        )

        return get_api_monitors_by_monitor_id_topics_response_200_topics_item_resolved_type_0
