from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_insights_by_id_response_200_filed_via import GetApiInsightsByIdResponse200FiledVia
from ..models.get_api_insights_by_id_response_200_tone import GetApiInsightsByIdResponse200Tone

if TYPE_CHECKING:
    from ..models.get_api_insights_by_id_response_200_actions_item import GetApiInsightsByIdResponse200ActionsItem
    from ..models.get_api_insights_by_id_response_200_board_type_0 import GetApiInsightsByIdResponse200BoardType0
    from ..models.get_api_insights_by_id_response_200_draft_type_0 import GetApiInsightsByIdResponse200DraftType0
    from ..models.get_api_insights_by_id_response_200_replay_type_0 import GetApiInsightsByIdResponse200ReplayType0
    from ..models.get_api_insights_by_id_response_200_source_type_0 import GetApiInsightsByIdResponse200SourceType0


T = TypeVar("T", bound="GetApiInsightsByIdResponse200")


@_attrs_define
class GetApiInsightsByIdResponse200:
    """
    Attributes:
        id (str):
        title (str):
        body (str):
        tone (GetApiInsightsByIdResponse200Tone):
        topic (None | str):
        valid_days (int):
        lwql (None | str):
        replay (GetApiInsightsByIdResponse200ReplayType0 | None):
        source (GetApiInsightsByIdResponse200SourceType0 | None):
        board (GetApiInsightsByIdResponse200BoardType0 | None):
        filed_via (GetApiInsightsByIdResponse200FiledVia):
        owner_user_id (None | str):
        filed_by_user_id (None | str):
        finding_key (None | str):
        actions (list[GetApiInsightsByIdResponse200ActionsItem]):
        draft (GetApiInsightsByIdResponse200DraftType0 | None):
        filed_at (float):
        renewed_at (float | None):
        seen_at (float | None):
        archived_at (float | None):
        kept_at (float | None):
        postponed_until (float | None):
    """

    id: str
    title: str
    body: str
    tone: GetApiInsightsByIdResponse200Tone
    topic: None | str
    valid_days: int
    lwql: None | str
    replay: GetApiInsightsByIdResponse200ReplayType0 | None
    source: GetApiInsightsByIdResponse200SourceType0 | None
    board: GetApiInsightsByIdResponse200BoardType0 | None
    filed_via: GetApiInsightsByIdResponse200FiledVia
    owner_user_id: None | str
    filed_by_user_id: None | str
    finding_key: None | str
    actions: list[GetApiInsightsByIdResponse200ActionsItem]
    draft: GetApiInsightsByIdResponse200DraftType0 | None
    filed_at: float
    renewed_at: float | None
    seen_at: float | None
    archived_at: float | None
    kept_at: float | None
    postponed_until: float | None

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_insights_by_id_response_200_board_type_0 import GetApiInsightsByIdResponse200BoardType0
        from ..models.get_api_insights_by_id_response_200_draft_type_0 import GetApiInsightsByIdResponse200DraftType0
        from ..models.get_api_insights_by_id_response_200_replay_type_0 import GetApiInsightsByIdResponse200ReplayType0
        from ..models.get_api_insights_by_id_response_200_source_type_0 import GetApiInsightsByIdResponse200SourceType0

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
        if isinstance(self.replay, GetApiInsightsByIdResponse200ReplayType0):
            replay = self.replay.to_dict()
        else:
            replay = self.replay

        source: dict[str, Any] | None
        if isinstance(self.source, GetApiInsightsByIdResponse200SourceType0):
            source = self.source.to_dict()
        else:
            source = self.source

        board: dict[str, Any] | None
        if isinstance(self.board, GetApiInsightsByIdResponse200BoardType0):
            board = self.board.to_dict()
        else:
            board = self.board

        filed_via = self.filed_via.value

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
        if isinstance(self.draft, GetApiInsightsByIdResponse200DraftType0):
            draft = self.draft.to_dict()
        else:
            draft = self.draft

        filed_at = self.filed_at

        renewed_at: float | None
        renewed_at = self.renewed_at

        seen_at: float | None
        seen_at = self.seen_at

        archived_at: float | None
        archived_at = self.archived_at

        kept_at: float | None
        kept_at = self.kept_at

        postponed_until: float | None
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
                "board": board,
                "filedVia": filed_via,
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
        from ..models.get_api_insights_by_id_response_200_actions_item import GetApiInsightsByIdResponse200ActionsItem
        from ..models.get_api_insights_by_id_response_200_board_type_0 import GetApiInsightsByIdResponse200BoardType0
        from ..models.get_api_insights_by_id_response_200_draft_type_0 import GetApiInsightsByIdResponse200DraftType0
        from ..models.get_api_insights_by_id_response_200_replay_type_0 import GetApiInsightsByIdResponse200ReplayType0
        from ..models.get_api_insights_by_id_response_200_source_type_0 import GetApiInsightsByIdResponse200SourceType0

        d = dict(src_dict)
        id = d.pop("id")

        title = d.pop("title")

        body = d.pop("body")

        tone = GetApiInsightsByIdResponse200Tone(d.pop("tone"))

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

        def _parse_replay(data: object) -> GetApiInsightsByIdResponse200ReplayType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                replay_type_0 = GetApiInsightsByIdResponse200ReplayType0.from_dict(data)

                return replay_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsByIdResponse200ReplayType0 | None, data)

        replay = _parse_replay(d.pop("replay"))

        def _parse_source(data: object) -> GetApiInsightsByIdResponse200SourceType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                source_type_0 = GetApiInsightsByIdResponse200SourceType0.from_dict(data)

                return source_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsByIdResponse200SourceType0 | None, data)

        source = _parse_source(d.pop("source"))

        def _parse_board(data: object) -> GetApiInsightsByIdResponse200BoardType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                board_type_0 = GetApiInsightsByIdResponse200BoardType0.from_dict(data)

                return board_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsByIdResponse200BoardType0 | None, data)

        board = _parse_board(d.pop("board"))

        filed_via = GetApiInsightsByIdResponse200FiledVia(d.pop("filedVia"))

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
            actions_item = GetApiInsightsByIdResponse200ActionsItem.from_dict(actions_item_data)

            actions.append(actions_item)

        def _parse_draft(data: object) -> GetApiInsightsByIdResponse200DraftType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                draft_type_0 = GetApiInsightsByIdResponse200DraftType0.from_dict(data)

                return draft_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiInsightsByIdResponse200DraftType0 | None, data)

        draft = _parse_draft(d.pop("draft"))

        filed_at = d.pop("filedAt")

        def _parse_renewed_at(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        renewed_at = _parse_renewed_at(d.pop("renewedAt"))

        def _parse_seen_at(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        seen_at = _parse_seen_at(d.pop("seenAt"))

        def _parse_archived_at(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        archived_at = _parse_archived_at(d.pop("archivedAt"))

        def _parse_kept_at(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        kept_at = _parse_kept_at(d.pop("keptAt"))

        def _parse_postponed_until(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        postponed_until = _parse_postponed_until(d.pop("postponedUntil"))

        get_api_insights_by_id_response_200 = cls(
            id=id,
            title=title,
            body=body,
            tone=tone,
            topic=topic,
            valid_days=valid_days,
            lwql=lwql,
            replay=replay,
            source=source,
            board=board,
            filed_via=filed_via,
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

        return get_api_insights_by_id_response_200
