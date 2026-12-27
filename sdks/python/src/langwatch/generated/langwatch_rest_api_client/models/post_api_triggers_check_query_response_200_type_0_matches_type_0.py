from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

T = TypeVar("T", bound="PostApiTriggersCheckQueryResponse200Type0MatchesType0")


@_attrs_define
class PostApiTriggersCheckQueryResponse200Type0MatchesType0:
    """
    Attributes:
        from_ (str): The start of the time read, 7 days back, in ISO 8601.
        to (str): The end of the time read, in ISO 8601.
        trace_ids (list[str]): The newest matched traces, 5 at most.
        has_more (bool): Whether more traces matched.
    """

    from_: str
    to: str
    trace_ids: list[str]
    has_more: bool

    def to_dict(self) -> dict[str, Any]:
        from_ = self.from_

        to = self.to

        trace_ids = self.trace_ids

        has_more = self.has_more

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "from": from_,
                "to": to,
                "traceIds": trace_ids,
                "hasMore": has_more,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        from_ = d.pop("from")

        to = d.pop("to")

        trace_ids = cast(list[str], d.pop("traceIds"))

        has_more = d.pop("hasMore")

        post_api_triggers_check_query_response_200_type_0_matches_type_0 = cls(
            from_=from_,
            to=to,
            trace_ids=trace_ids,
            has_more=has_more,
        )

        return post_api_triggers_check_query_response_200_type_0_matches_type_0
