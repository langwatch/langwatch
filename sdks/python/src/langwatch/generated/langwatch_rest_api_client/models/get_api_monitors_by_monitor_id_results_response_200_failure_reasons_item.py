from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..models.get_api_monitors_by_monitor_id_results_response_200_failure_reasons_item_status import (
    GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItemStatus,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItem")


@_attrs_define
class GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItem:
    """
    Attributes:
        status (GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItemStatus):
        message (str):
        count (int):
        skip_code (str | Unset):
    """

    status: GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItemStatus
    message: str
    count: int
    skip_code: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        status = self.status.value

        message = self.message

        count = self.count

        skip_code = self.skip_code

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "status": status,
                "message": message,
                "count": count,
            }
        )
        if skip_code is not UNSET:
            field_dict["skipCode"] = skip_code

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        status = GetApiMonitorsByMonitorIdResultsResponse200FailureReasonsItemStatus(d.pop("status"))

        message = d.pop("message")

        count = d.pop("count")

        skip_code = d.pop("skipCode", UNSET)

        get_api_monitors_by_monitor_id_results_response_200_failure_reasons_item = cls(
            status=status,
            message=message,
            count=count,
            skip_code=skip_code,
        )

        return get_api_monitors_by_monitor_id_results_response_200_failure_reasons_item
