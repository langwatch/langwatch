from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define
from attrs import field as _attrs_field

T = TypeVar("T", bound="GetApiTraceImportResponse200")


@_attrs_define
class GetApiTraceImportResponse200:
    """
    Attributes:
        project_id (str):
        max_past_days (int):
        retention_days (int):
        max_traces (int):
        max_body_bytes (int):
    """

    project_id: str
    max_past_days: int
    retention_days: int
    max_traces: int
    max_body_bytes: int
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        project_id = self.project_id

        max_past_days = self.max_past_days

        retention_days = self.retention_days

        max_traces = self.max_traces

        max_body_bytes = self.max_body_bytes

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "project_id": project_id,
                "max_past_days": max_past_days,
                "retention_days": retention_days,
                "max_traces": max_traces,
                "max_body_bytes": max_body_bytes,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        project_id = d.pop("project_id")

        max_past_days = d.pop("max_past_days")

        retention_days = d.pop("retention_days")

        max_traces = d.pop("max_traces")

        max_body_bytes = d.pop("max_body_bytes")

        get_api_trace_import_response_200 = cls(
            project_id=project_id,
            max_past_days=max_past_days,
            retention_days=retention_days,
            max_traces=max_traces,
            max_body_bytes=max_body_bytes,
        )

        get_api_trace_import_response_200.additional_properties = d
        return get_api_trace_import_response_200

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
