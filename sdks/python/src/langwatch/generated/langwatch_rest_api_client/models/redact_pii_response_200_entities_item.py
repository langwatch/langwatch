from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="RedactPiiResponse200EntitiesItem")


@_attrs_define
class RedactPiiResponse200EntitiesItem:
    """
    Attributes:
        placeholder (str):
        type_ (str):
        index (int):
        start (int):
        end (int):
        path (str | Unset):
    """

    placeholder: str
    type_: str
    index: int
    start: int
    end: int
    path: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        placeholder = self.placeholder

        type_ = self.type_

        index = self.index

        start = self.start

        end = self.end

        path = self.path

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "placeholder": placeholder,
                "type": type_,
                "index": index,
                "start": start,
                "end": end,
            }
        )
        if path is not UNSET:
            field_dict["path"] = path

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        placeholder = d.pop("placeholder")

        type_ = d.pop("type")

        index = d.pop("index")

        start = d.pop("start")

        end = d.pop("end")

        path = d.pop("path", UNSET)

        redact_pii_response_200_entities_item = cls(
            placeholder=placeholder,
            type_=type_,
            index=index,
            start=start,
            end=end,
            path=path,
        )

        return redact_pii_response_200_entities_item
