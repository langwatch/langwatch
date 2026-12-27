from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_monitors_by_monitor_id_topics_response_200_outcome_type_0 import (
        GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0,
    )
    from ..models.get_api_monitors_by_monitor_id_topics_response_200_outcomes_item import (
        GetApiMonitorsByMonitorIdTopicsResponse200OutcomesItem,
    )
    from ..models.get_api_monitors_by_monitor_id_topics_response_200_topics_item import (
        GetApiMonitorsByMonitorIdTopicsResponse200TopicsItem,
    )


T = TypeVar("T", bound="GetApiMonitorsByMonitorIdTopicsResponse200")


@_attrs_define
class GetApiMonitorsByMonitorIdTopicsResponse200:
    """
    Attributes:
        monitor_id (str):
        total_items (int):
        conversation_items (int):
        topics (list[GetApiMonitorsByMonitorIdTopicsResponse200TopicsItem]):
        outcome (GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0 | None):
        outcomes (list[GetApiMonitorsByMonitorIdTopicsResponse200OutcomesItem]):
    """

    monitor_id: str
    total_items: int
    conversation_items: int
    topics: list[GetApiMonitorsByMonitorIdTopicsResponse200TopicsItem]
    outcome: GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0 | None
    outcomes: list[GetApiMonitorsByMonitorIdTopicsResponse200OutcomesItem]

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_monitors_by_monitor_id_topics_response_200_outcome_type_0 import (
            GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0,
        )

        monitor_id = self.monitor_id

        total_items = self.total_items

        conversation_items = self.conversation_items

        topics = []
        for topics_item_data in self.topics:
            topics_item = topics_item_data.to_dict()
            topics.append(topics_item)

        outcome: dict[str, Any] | None
        if isinstance(self.outcome, GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0):
            outcome = self.outcome.to_dict()
        else:
            outcome = self.outcome

        outcomes = []
        for outcomes_item_data in self.outcomes:
            outcomes_item = outcomes_item_data.to_dict()
            outcomes.append(outcomes_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "monitorId": monitor_id,
                "totalItems": total_items,
                "conversationItems": conversation_items,
                "topics": topics,
                "outcome": outcome,
                "outcomes": outcomes,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_by_monitor_id_topics_response_200_outcome_type_0 import (
            GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0,
        )
        from ..models.get_api_monitors_by_monitor_id_topics_response_200_outcomes_item import (
            GetApiMonitorsByMonitorIdTopicsResponse200OutcomesItem,
        )
        from ..models.get_api_monitors_by_monitor_id_topics_response_200_topics_item import (
            GetApiMonitorsByMonitorIdTopicsResponse200TopicsItem,
        )

        d = dict(src_dict)
        monitor_id = d.pop("monitorId")

        total_items = d.pop("totalItems")

        conversation_items = d.pop("conversationItems")

        topics = []
        _topics = d.pop("topics")
        for topics_item_data in _topics:
            topics_item = GetApiMonitorsByMonitorIdTopicsResponse200TopicsItem.from_dict(topics_item_data)

            topics.append(topics_item)

        def _parse_outcome(data: object) -> GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                outcome_type_0 = GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0.from_dict(data)

                return outcome_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiMonitorsByMonitorIdTopicsResponse200OutcomeType0 | None, data)

        outcome = _parse_outcome(d.pop("outcome"))

        outcomes = []
        _outcomes = d.pop("outcomes")
        for outcomes_item_data in _outcomes:
            outcomes_item = GetApiMonitorsByMonitorIdTopicsResponse200OutcomesItem.from_dict(outcomes_item_data)

            outcomes.append(outcomes_item)

        get_api_monitors_by_monitor_id_topics_response_200 = cls(
            monitor_id=monitor_id,
            total_items=total_items,
            conversation_items=conversation_items,
            topics=topics,
            outcome=outcome,
            outcomes=outcomes,
        )

        return get_api_monitors_by_monitor_id_topics_response_200
