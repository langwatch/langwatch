from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiTriggersCheckQueryResponse200Type0SelectionsItem")


@_attrs_define
class PostApiTriggersCheckQueryResponse200Type0SelectionsItem:
    """
    Attributes:
        text (str):
        alias (None | str):
    """

    text: str
    alias: None | str

    def to_dict(self) -> dict[str, Any]:
        text = self.text

        alias: None | str
        alias = self.alias

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "text": text,
                "alias": alias,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        text = d.pop("text")

        def _parse_alias(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        alias = _parse_alias(d.pop("alias"))

        post_api_triggers_check_query_response_200_type_0_selections_item = cls(
            text=text,
            alias=alias,
        )

        return post_api_triggers_check_query_response_200_type_0_selections_item
