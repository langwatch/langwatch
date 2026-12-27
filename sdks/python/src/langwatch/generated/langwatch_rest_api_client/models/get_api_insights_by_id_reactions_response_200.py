from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_insights_by_id_reactions_response_200_members_item import (
        GetApiInsightsByIdReactionsResponse200MembersItem,
    )


T = TypeVar("T", bound="GetApiInsightsByIdReactionsResponse200")


@_attrs_define
class GetApiInsightsByIdReactionsResponse200:
    """
    Attributes:
        insight_id (str):
        members (list[GetApiInsightsByIdReactionsResponse200MembersItem]):
    """

    insight_id: str
    members: list[GetApiInsightsByIdReactionsResponse200MembersItem]

    def to_dict(self) -> dict[str, Any]:
        insight_id = self.insight_id

        members = []
        for members_item_data in self.members:
            members_item = members_item_data.to_dict()
            members.append(members_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "insightId": insight_id,
                "members": members,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_insights_by_id_reactions_response_200_members_item import (
            GetApiInsightsByIdReactionsResponse200MembersItem,
        )

        d = dict(src_dict)
        insight_id = d.pop("insightId")

        members = []
        _members = d.pop("members")
        for members_item_data in _members:
            members_item = GetApiInsightsByIdReactionsResponse200MembersItem.from_dict(members_item_data)

            members.append(members_item)

        get_api_insights_by_id_reactions_response_200 = cls(
            insight_id=insight_id,
            members=members,
        )

        return get_api_insights_by_id_reactions_response_200
