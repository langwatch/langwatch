from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..models.post_api_trace_import_response_200_results_item_status import (
    PostApiTraceImportResponse200ResultsItemStatus,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiTraceImportResponse200ResultsItem")


@_attrs_define
class PostApiTraceImportResponse200ResultsItem:
    """
    Attributes:
        trace_id (str):
        status (PostApiTraceImportResponse200ResultsItemStatus):
        counted (bool):
        error (str | Unset):
    """

    trace_id: str
    status: PostApiTraceImportResponse200ResultsItemStatus
    counted: bool
    error: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        trace_id = self.trace_id

        status = self.status.value

        counted = self.counted

        error = self.error

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "trace_id": trace_id,
                "status": status,
                "counted": counted,
            }
        )
        if error is not UNSET:
            field_dict["error"] = error

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        trace_id = d.pop("trace_id")

        status = PostApiTraceImportResponse200ResultsItemStatus(d.pop("status"))

        counted = d.pop("counted")

        error = d.pop("error", UNSET)

        post_api_trace_import_response_200_results_item = cls(
            trace_id=trace_id,
            status=status,
            counted=counted,
            error=error,
        )

        post_api_trace_import_response_200_results_item.additional_properties = d
        return post_api_trace_import_response_200_results_item

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
