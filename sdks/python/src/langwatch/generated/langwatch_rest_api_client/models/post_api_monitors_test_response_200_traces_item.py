from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_monitors_test_response_200_traces_item_status import (
    PostApiMonitorsTestResponse200TracesItemStatus,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_monitors_test_response_200_traces_item_previous_type_0 import (
        PostApiMonitorsTestResponse200TracesItemPreviousType0,
    )
    from ..models.post_api_monitors_test_response_200_traces_item_variables import (
        PostApiMonitorsTestResponse200TracesItemVariables,
    )


T = TypeVar("T", bound="PostApiMonitorsTestResponse200TracesItem")


@_attrs_define
class PostApiMonitorsTestResponse200TracesItem:
    """
    Attributes:
        trace_id (str):
        variables (PostApiMonitorsTestResponse200TracesItemVariables):
        status (PostApiMonitorsTestResponse200TracesItemStatus):
        passed (bool | None):
        score (float | None):
        label (None | str):
        details (None | str):
        cost_usd (float | None):
        conversation_id (str | Unset):
        previous (None | PostApiMonitorsTestResponse200TracesItemPreviousType0 | Unset):
        agrees (bool | None | Unset):
    """

    trace_id: str
    variables: PostApiMonitorsTestResponse200TracesItemVariables
    status: PostApiMonitorsTestResponse200TracesItemStatus
    passed: bool | None
    score: float | None
    label: None | str
    details: None | str
    cost_usd: float | None
    conversation_id: str | Unset = UNSET
    previous: None | PostApiMonitorsTestResponse200TracesItemPreviousType0 | Unset = UNSET
    agrees: bool | None | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_monitors_test_response_200_traces_item_previous_type_0 import (
            PostApiMonitorsTestResponse200TracesItemPreviousType0,
        )

        trace_id = self.trace_id

        variables = self.variables.to_dict()

        status = self.status.value

        passed: bool | None
        passed = self.passed

        score: float | None
        score = self.score

        label: None | str
        label = self.label

        details: None | str
        details = self.details

        cost_usd: float | None
        cost_usd = self.cost_usd

        conversation_id = self.conversation_id

        previous: dict[str, Any] | None | Unset
        if isinstance(self.previous, Unset):
            previous = UNSET
        elif isinstance(self.previous, PostApiMonitorsTestResponse200TracesItemPreviousType0):
            previous = self.previous.to_dict()
        else:
            previous = self.previous

        agrees: bool | None | Unset
        if isinstance(self.agrees, Unset):
            agrees = UNSET
        else:
            agrees = self.agrees

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "traceId": trace_id,
                "variables": variables,
                "status": status,
                "passed": passed,
                "score": score,
                "label": label,
                "details": details,
                "costUsd": cost_usd,
            }
        )
        if conversation_id is not UNSET:
            field_dict["conversationId"] = conversation_id
        if previous is not UNSET:
            field_dict["previous"] = previous
        if agrees is not UNSET:
            field_dict["agrees"] = agrees

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_monitors_test_response_200_traces_item_previous_type_0 import (
            PostApiMonitorsTestResponse200TracesItemPreviousType0,
        )
        from ..models.post_api_monitors_test_response_200_traces_item_variables import (
            PostApiMonitorsTestResponse200TracesItemVariables,
        )

        d = dict(src_dict)
        trace_id = d.pop("traceId")

        variables = PostApiMonitorsTestResponse200TracesItemVariables.from_dict(d.pop("variables"))

        status = PostApiMonitorsTestResponse200TracesItemStatus(d.pop("status"))

        def _parse_passed(data: object) -> bool | None:
            if data is None:
                return data
            return cast(bool | None, data)

        passed = _parse_passed(d.pop("passed"))

        def _parse_score(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        score = _parse_score(d.pop("score"))

        def _parse_label(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        label = _parse_label(d.pop("label"))

        def _parse_details(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        details = _parse_details(d.pop("details"))

        def _parse_cost_usd(data: object) -> float | None:
            if data is None:
                return data
            return cast(float | None, data)

        cost_usd = _parse_cost_usd(d.pop("costUsd"))

        conversation_id = d.pop("conversationId", UNSET)

        def _parse_previous(data: object) -> None | PostApiMonitorsTestResponse200TracesItemPreviousType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                previous_type_0 = PostApiMonitorsTestResponse200TracesItemPreviousType0.from_dict(data)

                return previous_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiMonitorsTestResponse200TracesItemPreviousType0 | Unset, data)

        previous = _parse_previous(d.pop("previous", UNSET))

        def _parse_agrees(data: object) -> bool | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(bool | None | Unset, data)

        agrees = _parse_agrees(d.pop("agrees", UNSET))

        post_api_monitors_test_response_200_traces_item = cls(
            trace_id=trace_id,
            variables=variables,
            status=status,
            passed=passed,
            score=score,
            label=label,
            details=details,
            cost_usd=cost_usd,
            conversation_id=conversation_id,
            previous=previous,
            agrees=agrees,
        )

        return post_api_monitors_test_response_200_traces_item
