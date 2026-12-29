from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_triggers_check_query_response_200_type_0_kind import (
    PostApiTriggersCheckQueryResponse200Type0Kind,
)
from ..models.post_api_triggers_check_query_response_200_type_0_matches_unavailable_type_0 import (
    PostApiTriggersCheckQueryResponse200Type0MatchesUnavailableType0,
)
from ..models.post_api_triggers_check_query_response_200_type_0_subject import (
    PostApiTriggersCheckQueryResponse200Type0Subject,
)

if TYPE_CHECKING:
    from ..models.post_api_triggers_check_query_response_200_type_0_matches_type_0 import (
        PostApiTriggersCheckQueryResponse200Type0MatchesType0,
    )
    from ..models.post_api_triggers_check_query_response_200_type_0_selections_item import (
        PostApiTriggersCheckQueryResponse200Type0SelectionsItem,
    )


T = TypeVar("T", bound="PostApiTriggersCheckQueryResponse200Type0")


@_attrs_define
class PostApiTriggersCheckQueryResponse200Type0:
    """
    Attributes:
        valid (bool):
        kind (PostApiTriggersCheckQueryResponse200Type0Kind): AUTOMATION fires for each match; ALERT compares the one
            value the query reads.
        subject (PostApiTriggersCheckQueryResponse200Type0Subject): What the query reads.
        selections (list[PostApiTriggersCheckQueryResponse200Type0SelectionsItem]): What the query selects.
        matches (None | PostApiTriggersCheckQueryResponse200Type0MatchesType0): What it matched in the last 7 days; null
            when it lists no traces.
        matches_unavailable (None | PostApiTriggersCheckQueryResponse200Type0MatchesUnavailableType0): Why it lists no
            traces: `value` for an alert on one value, `trace_id` when it does not select TraceId as it stands, `permission`
            when this API key may not read what the query reads.
    """

    valid: bool
    kind: PostApiTriggersCheckQueryResponse200Type0Kind
    subject: PostApiTriggersCheckQueryResponse200Type0Subject
    selections: list[PostApiTriggersCheckQueryResponse200Type0SelectionsItem]
    matches: None | PostApiTriggersCheckQueryResponse200Type0MatchesType0
    matches_unavailable: None | PostApiTriggersCheckQueryResponse200Type0MatchesUnavailableType0

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_triggers_check_query_response_200_type_0_matches_type_0 import (
            PostApiTriggersCheckQueryResponse200Type0MatchesType0,
        )

        valid = self.valid

        kind = self.kind.value

        subject = self.subject.value

        selections = []
        for selections_item_data in self.selections:
            selections_item = selections_item_data.to_dict()
            selections.append(selections_item)

        matches: dict[str, Any] | None
        if isinstance(self.matches, PostApiTriggersCheckQueryResponse200Type0MatchesType0):
            matches = self.matches.to_dict()
        else:
            matches = self.matches

        matches_unavailable: None | str
        if isinstance(self.matches_unavailable, PostApiTriggersCheckQueryResponse200Type0MatchesUnavailableType0):
            matches_unavailable = self.matches_unavailable.value
        else:
            matches_unavailable = self.matches_unavailable

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "valid": valid,
                "kind": kind,
                "subject": subject,
                "selections": selections,
                "matches": matches,
                "matchesUnavailable": matches_unavailable,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_triggers_check_query_response_200_type_0_matches_type_0 import (
            PostApiTriggersCheckQueryResponse200Type0MatchesType0,
        )
        from ..models.post_api_triggers_check_query_response_200_type_0_selections_item import (
            PostApiTriggersCheckQueryResponse200Type0SelectionsItem,
        )

        d = dict(src_dict)
        valid = d.pop("valid")

        kind = PostApiTriggersCheckQueryResponse200Type0Kind(d.pop("kind"))

        subject = PostApiTriggersCheckQueryResponse200Type0Subject(d.pop("subject"))

        selections = []
        _selections = d.pop("selections")
        for selections_item_data in _selections:
            selections_item = PostApiTriggersCheckQueryResponse200Type0SelectionsItem.from_dict(selections_item_data)

            selections.append(selections_item)

        def _parse_matches(data: object) -> None | PostApiTriggersCheckQueryResponse200Type0MatchesType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                matches_type_0 = PostApiTriggersCheckQueryResponse200Type0MatchesType0.from_dict(data)

                return matches_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiTriggersCheckQueryResponse200Type0MatchesType0, data)

        matches = _parse_matches(d.pop("matches"))

        def _parse_matches_unavailable(
            data: object,
        ) -> None | PostApiTriggersCheckQueryResponse200Type0MatchesUnavailableType0:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                matches_unavailable_type_0 = PostApiTriggersCheckQueryResponse200Type0MatchesUnavailableType0(data)

                return matches_unavailable_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiTriggersCheckQueryResponse200Type0MatchesUnavailableType0, data)

        matches_unavailable = _parse_matches_unavailable(d.pop("matchesUnavailable"))

        post_api_triggers_check_query_response_200_type_0 = cls(
            valid=valid,
            kind=kind,
            subject=subject,
            selections=selections,
            matches=matches,
            matches_unavailable=matches_unavailable,
        )

        return post_api_triggers_check_query_response_200_type_0
