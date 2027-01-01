from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiTriggersCheckQueryBody")


@_attrs_define
class PostApiTriggersCheckQueryBody:
    """
    Attributes:
        query (str): The LangWatchQL statement to check, as `query` takes it when an automation is created.
        monitor_id (str | Unset): The online evaluation it follows up on: the query must name it by EvaluatorId.
    """

    query: str
    monitor_id: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        query = self.query

        monitor_id = self.monitor_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "query": query,
            }
        )
        if monitor_id is not UNSET:
            field_dict["monitorId"] = monitor_id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        query = d.pop("query")

        monitor_id = d.pop("monitorId", UNSET)

        post_api_triggers_check_query_body = cls(
            query=query,
            monitor_id=monitor_id,
        )

        return post_api_triggers_check_query_body
