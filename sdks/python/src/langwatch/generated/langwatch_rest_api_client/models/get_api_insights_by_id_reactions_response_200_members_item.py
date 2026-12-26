from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_insights_by_id_reactions_response_200_members_item_action_kind_type_0 import (
    GetApiInsightsByIdReactionsResponse200MembersItemActionKindType0,
)
from ..models.get_api_insights_by_id_reactions_response_200_members_item_reaction_type_0 import (
    GetApiInsightsByIdReactionsResponse200MembersItemReactionType0,
)

T = TypeVar("T", bound="GetApiInsightsByIdReactionsResponse200MembersItem")


@_attrs_define
class GetApiInsightsByIdReactionsResponse200MembersItem:
    """
    Attributes:
        user_id (str):
        opened_at (int | None):
        reaction (GetApiInsightsByIdReactionsResponse200MembersItemReactionType0 | None):
        reacted_at (int | None):
        postponed_until (int | None):
        acted_at (int | None):
        action_kind (GetApiInsightsByIdReactionsResponse200MembersItemActionKindType0 | None):
        action_id (None | str):
    """

    user_id: str
    opened_at: int | None
    reaction: GetApiInsightsByIdReactionsResponse200MembersItemReactionType0 | None
    reacted_at: int | None
    postponed_until: int | None
    acted_at: int | None
    action_kind: GetApiInsightsByIdReactionsResponse200MembersItemActionKindType0 | None
    action_id: None | str

    def to_dict(self) -> dict[str, Any]:
        user_id = self.user_id

        opened_at: int | None
        opened_at = self.opened_at

        reaction: None | str
        if isinstance(self.reaction, GetApiInsightsByIdReactionsResponse200MembersItemReactionType0):
            reaction = self.reaction.value
        else:
            reaction = self.reaction

        reacted_at: int | None
        reacted_at = self.reacted_at

        postponed_until: int | None
        postponed_until = self.postponed_until

        acted_at: int | None
        acted_at = self.acted_at

        action_kind: None | str
        if isinstance(self.action_kind, GetApiInsightsByIdReactionsResponse200MembersItemActionKindType0):
            action_kind = self.action_kind.value
        else:
            action_kind = self.action_kind

        action_id: None | str
        action_id = self.action_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "userId": user_id,
                "openedAt": opened_at,
                "reaction": reaction,
                "reactedAt": reacted_at,
                "postponedUntil": postponed_until,
                "actedAt": acted_at,
                "actionKind": action_kind,
                "actionId": action_id,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        user_id = d.pop("userId")

        def _parse_opened_at(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        opened_at = _parse_opened_at(d.pop("openedAt"))

        def _parse_reaction(data: object) -> GetApiInsightsByIdReactionsResponse200MembersItemReactionType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                reaction_type_0 = GetApiInsightsByIdReactionsResponse200MembersItemReactionType0(data)

                return reaction_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsByIdReactionsResponse200MembersItemReactionType0 | None, data)

        reaction = _parse_reaction(d.pop("reaction"))

        def _parse_reacted_at(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        reacted_at = _parse_reacted_at(d.pop("reactedAt"))

        def _parse_postponed_until(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        postponed_until = _parse_postponed_until(d.pop("postponedUntil"))

        def _parse_acted_at(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        acted_at = _parse_acted_at(d.pop("actedAt"))

        def _parse_action_kind(data: object) -> GetApiInsightsByIdReactionsResponse200MembersItemActionKindType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                action_kind_type_0 = GetApiInsightsByIdReactionsResponse200MembersItemActionKindType0(data)

                return action_kind_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsByIdReactionsResponse200MembersItemActionKindType0 | None, data)

        action_kind = _parse_action_kind(d.pop("actionKind"))

        def _parse_action_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        action_id = _parse_action_id(d.pop("actionId"))

        get_api_insights_by_id_reactions_response_200_members_item = cls(
            user_id=user_id,
            opened_at=opened_at,
            reaction=reaction,
            reacted_at=reacted_at,
            postponed_until=postponed_until,
            acted_at=acted_at,
            action_kind=action_kind,
            action_id=action_id,
        )

        return get_api_insights_by_id_reactions_response_200_members_item
