from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_insights_response_200_item_audience import GetApiInsightsResponse200ItemAudience
from ..models.get_api_insights_response_200_item_filed_via import GetApiInsightsResponse200ItemFiledVia
from ..models.get_api_insights_response_200_item_tone import GetApiInsightsResponse200ItemTone

if TYPE_CHECKING:
    from ..models.get_api_insights_response_200_item_actions_item import GetApiInsightsResponse200ItemActionsItem
    from ..models.get_api_insights_response_200_item_board_type_0 import GetApiInsightsResponse200ItemBoardType0
    from ..models.get_api_insights_response_200_item_draft_type_0 import GetApiInsightsResponse200ItemDraftType0
    from ..models.get_api_insights_response_200_item_replay_type_0 import GetApiInsightsResponse200ItemReplayType0
    from ..models.get_api_insights_response_200_item_source_type_0 import GetApiInsightsResponse200ItemSourceType0
    from ..models.get_api_insights_response_200_item_turn_source_type_0_type_0 import (
        GetApiInsightsResponse200ItemTurnSourceType0Type0,
    )


T = TypeVar("T", bound="GetApiInsightsResponse200Item")


@_attrs_define
class GetApiInsightsResponse200Item:
    """
    Attributes:
        id (str):
        title (str):
        body (str):
        tone (GetApiInsightsResponse200ItemTone):
        topic (None | str):
        valid_days (int):
        lwql (None | str):
        replay (GetApiInsightsResponse200ItemReplayType0 | None):
        source (GetApiInsightsResponse200ItemSourceType0 | None):
        turn_source (GetApiInsightsResponse200ItemTurnSourceType0Type0 | None):
        board (GetApiInsightsResponse200ItemBoardType0 | None):
        filed_via (GetApiInsightsResponse200ItemFiledVia):
        audience (GetApiInsightsResponse200ItemAudience):
        owner_user_id (None | str):
        filed_by_user_id (None | str):
        finding_key (None | str):
        actions (list[GetApiInsightsResponse200ItemActionsItem]):
        draft (GetApiInsightsResponse200ItemDraftType0 | None):
        filed_at (int):
        renewed_at (int | None):
        seen_at (int | None):
        archived_at (int | None):
        kept_at (int | None):
        postponed_until (int | None):
    """

    id: str
    title: str
    body: str
    tone: GetApiInsightsResponse200ItemTone
    topic: None | str
    valid_days: int
    lwql: None | str
    replay: GetApiInsightsResponse200ItemReplayType0 | None
    source: GetApiInsightsResponse200ItemSourceType0 | None
    turn_source: GetApiInsightsResponse200ItemTurnSourceType0Type0 | None
    board: GetApiInsightsResponse200ItemBoardType0 | None
    filed_via: GetApiInsightsResponse200ItemFiledVia
    audience: GetApiInsightsResponse200ItemAudience
    owner_user_id: None | str
    filed_by_user_id: None | str
    finding_key: None | str
    actions: list[GetApiInsightsResponse200ItemActionsItem]
    draft: GetApiInsightsResponse200ItemDraftType0 | None
    filed_at: int
    renewed_at: int | None
    seen_at: int | None
    archived_at: int | None
    kept_at: int | None
    postponed_until: int | None

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_insights_response_200_item_board_type_0 import GetApiInsightsResponse200ItemBoardType0
        from ..models.get_api_insights_response_200_item_draft_type_0 import GetApiInsightsResponse200ItemDraftType0
        from ..models.get_api_insights_response_200_item_replay_type_0 import GetApiInsightsResponse200ItemReplayType0
        from ..models.get_api_insights_response_200_item_source_type_0 import GetApiInsightsResponse200ItemSourceType0
        from ..models.get_api_insights_response_200_item_turn_source_type_0_type_0 import (
            GetApiInsightsResponse200ItemTurnSourceType0Type0,
        )

        id = self.id

        title = self.title

        body = self.body

        tone = self.tone.value

        topic: None | str
        topic = self.topic

        valid_days = self.valid_days

        lwql: None | str
        lwql = self.lwql

        replay: dict[str, Any] | None
        if isinstance(self.replay, GetApiInsightsResponse200ItemReplayType0):
            replay = self.replay.to_dict()
        else:
            replay = self.replay

        source: dict[str, Any] | None
        if isinstance(self.source, GetApiInsightsResponse200ItemSourceType0):
            source = self.source.to_dict()
        else:
            source = self.source

        turn_source: dict[str, Any] | None
        if isinstance(self.turn_source, GetApiInsightsResponse200ItemTurnSourceType0Type0):
            turn_source = self.turn_source.to_dict()
        else:
            turn_source = self.turn_source

        board: dict[str, Any] | None
        if isinstance(self.board, GetApiInsightsResponse200ItemBoardType0):
            board = self.board.to_dict()
        else:
            board = self.board

        filed_via = self.filed_via.value

        audience = self.audience.value

        owner_user_id: None | str
        owner_user_id = self.owner_user_id

        filed_by_user_id: None | str
        filed_by_user_id = self.filed_by_user_id

        finding_key: None | str
        finding_key = self.finding_key

        actions = []
        for actions_item_data in self.actions:
            actions_item = actions_item_data.to_dict()
            actions.append(actions_item)

        draft: dict[str, Any] | None
        if isinstance(self.draft, GetApiInsightsResponse200ItemDraftType0):
            draft = self.draft.to_dict()
        else:
            draft = self.draft

        filed_at = self.filed_at

        renewed_at: int | None
        renewed_at = self.renewed_at

        seen_at: int | None
        seen_at = self.seen_at

        archived_at: int | None
        archived_at = self.archived_at

        kept_at: int | None
        kept_at = self.kept_at

        postponed_until: int | None
        postponed_until = self.postponed_until

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "title": title,
                "body": body,
                "tone": tone,
                "topic": topic,
                "validDays": valid_days,
                "lwql": lwql,
                "replay": replay,
                "source": source,
                "turnSource": turn_source,
                "board": board,
                "filedVia": filed_via,
                "audience": audience,
                "ownerUserId": owner_user_id,
                "filedByUserId": filed_by_user_id,
                "findingKey": finding_key,
                "actions": actions,
                "draft": draft,
                "filedAt": filed_at,
                "renewedAt": renewed_at,
                "seenAt": seen_at,
                "archivedAt": archived_at,
                "keptAt": kept_at,
                "postponedUntil": postponed_until,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_insights_response_200_item_actions_item import GetApiInsightsResponse200ItemActionsItem
        from ..models.get_api_insights_response_200_item_board_type_0 import GetApiInsightsResponse200ItemBoardType0
        from ..models.get_api_insights_response_200_item_draft_type_0 import GetApiInsightsResponse200ItemDraftType0
        from ..models.get_api_insights_response_200_item_replay_type_0 import GetApiInsightsResponse200ItemReplayType0
        from ..models.get_api_insights_response_200_item_source_type_0 import GetApiInsightsResponse200ItemSourceType0
        from ..models.get_api_insights_response_200_item_turn_source_type_0_type_0 import (
            GetApiInsightsResponse200ItemTurnSourceType0Type0,
        )

        d = dict(src_dict)
        id = d.pop("id")

        title = d.pop("title")

        body = d.pop("body")

        tone = GetApiInsightsResponse200ItemTone(d.pop("tone"))

        def _parse_topic(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        topic = _parse_topic(d.pop("topic"))

        valid_days = d.pop("validDays")

        def _parse_lwql(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        lwql = _parse_lwql(d.pop("lwql"))

        def _parse_replay(data: object) -> GetApiInsightsResponse200ItemReplayType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                replay_type_0 = GetApiInsightsResponse200ItemReplayType0.from_dict(data)

                return replay_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsResponse200ItemReplayType0 | None, data)

        replay = _parse_replay(d.pop("replay"))

        def _parse_source(data: object) -> GetApiInsightsResponse200ItemSourceType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                source_type_0 = GetApiInsightsResponse200ItemSourceType0.from_dict(data)

                return source_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsResponse200ItemSourceType0 | None, data)

        source = _parse_source(d.pop("source"))

        def _parse_turn_source(data: object) -> GetApiInsightsResponse200ItemTurnSourceType0Type0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                turn_source_type_0_type_0 = GetApiInsightsResponse200ItemTurnSourceType0Type0.from_dict(data)

                return turn_source_type_0_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsResponse200ItemTurnSourceType0Type0 | None, data)

        turn_source = _parse_turn_source(d.pop("turnSource"))

        def _parse_board(data: object) -> GetApiInsightsResponse200ItemBoardType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                board_type_0 = GetApiInsightsResponse200ItemBoardType0.from_dict(data)

                return board_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsResponse200ItemBoardType0 | None, data)

        board = _parse_board(d.pop("board"))

        filed_via = GetApiInsightsResponse200ItemFiledVia(d.pop("filedVia"))

        audience = GetApiInsightsResponse200ItemAudience(d.pop("audience"))

        def _parse_owner_user_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        owner_user_id = _parse_owner_user_id(d.pop("ownerUserId"))

        def _parse_filed_by_user_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        filed_by_user_id = _parse_filed_by_user_id(d.pop("filedByUserId"))

        def _parse_finding_key(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        finding_key = _parse_finding_key(d.pop("findingKey"))

        actions = []
        _actions = d.pop("actions")
        for actions_item_data in _actions:
            actions_item = GetApiInsightsResponse200ItemActionsItem.from_dict(actions_item_data)

            actions.append(actions_item)

        def _parse_draft(data: object) -> GetApiInsightsResponse200ItemDraftType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                draft_type_0 = GetApiInsightsResponse200ItemDraftType0.from_dict(data)

                return draft_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsResponse200ItemDraftType0 | None, data)

        draft = _parse_draft(d.pop("draft"))

        filed_at = d.pop("filedAt")

        def _parse_renewed_at(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        renewed_at = _parse_renewed_at(d.pop("renewedAt"))

        def _parse_seen_at(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        seen_at = _parse_seen_at(d.pop("seenAt"))

        def _parse_archived_at(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        archived_at = _parse_archived_at(d.pop("archivedAt"))

        def _parse_kept_at(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        kept_at = _parse_kept_at(d.pop("keptAt"))

        def _parse_postponed_until(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        postponed_until = _parse_postponed_until(d.pop("postponedUntil"))

        get_api_insights_response_200_item = cls(
            id=id,
            title=title,
            body=body,
            tone=tone,
            topic=topic,
            valid_days=valid_days,
            lwql=lwql,
            replay=replay,
            source=source,
            turn_source=turn_source,
            board=board,
            filed_via=filed_via,
            audience=audience,
            owner_user_id=owner_user_id,
            filed_by_user_id=filed_by_user_id,
            finding_key=finding_key,
            actions=actions,
            draft=draft,
            filed_at=filed_at,
            renewed_at=renewed_at,
            seen_at=seen_at,
            archived_at=archived_at,
            kept_at=kept_at,
            postponed_until=postponed_until,
        )

        return get_api_insights_response_200_item
