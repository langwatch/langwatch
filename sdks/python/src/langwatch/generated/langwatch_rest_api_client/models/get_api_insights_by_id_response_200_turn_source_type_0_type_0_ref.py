from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiInsightsByIdResponse200TurnSourceType0Type0Ref")


@_attrs_define
class GetApiInsightsByIdResponse200TurnSourceType0Type0Ref:
    """
    Attributes:
        monitor_id (str):
        idempotency_key (str):
    """

    monitor_id: str
    idempotency_key: str

    def to_dict(self) -> dict[str, Any]:
        monitor_id = self.monitor_id

        idempotency_key = self.idempotency_key

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "monitorId": monitor_id,
                "idempotencyKey": idempotency_key,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        monitor_id = d.pop("monitorId")

        idempotency_key = d.pop("idempotencyKey")

        get_api_insights_by_id_response_200_turn_source_type_0_type_0_ref = cls(
            monitor_id=monitor_id,
            idempotency_key=idempotency_key,
        )

        return get_api_insights_by_id_response_200_turn_source_type_0_type_0_ref
