from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

T = TypeVar("T", bound="GetApiInsightsByIdResponse200ActionsItem")


@_attrs_define
class GetApiInsightsByIdResponse200ActionsItem:
    """
    Attributes:
        id (str):
        label (str):
        prompt (str):
    """

    id: str
    label: str
    prompt: str

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        label = self.label

        prompt = self.prompt

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "label": label,
                "prompt": prompt,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        id = d.pop("id")

        label = d.pop("label")

        prompt = d.pop("prompt")

        get_api_insights_by_id_response_200_actions_item = cls(
            id=id,
            label=label,
            prompt=prompt,
        )

        return get_api_insights_by_id_response_200_actions_item
