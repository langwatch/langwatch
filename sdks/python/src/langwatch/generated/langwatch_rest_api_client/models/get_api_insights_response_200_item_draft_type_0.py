from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiInsightsResponse200ItemDraftType0")


@_attrs_define
class GetApiInsightsResponse200ItemDraftType0:
    """
    Attributes:
        body (str):
        header (None | str):
    """

    body: str
    header: None | str

    def to_dict(self) -> dict[str, Any]:
        body = self.body

        header: None | str
        header = self.header

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "body": body,
                "header": header,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        body = d.pop("body")

        def _parse_header(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        header = _parse_header(d.pop("header"))

        get_api_insights_response_200_item_draft_type_0 = cls(
            body=body,
            header=header,
        )

        return get_api_insights_response_200_item_draft_type_0
