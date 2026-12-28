from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_results_summary_response_200_evaluations_item import (
        GetApiMonitorsResultsSummaryResponse200EvaluationsItem,
    )
    from ..models.get_api_monitors_results_summary_response_200_window import (
        GetApiMonitorsResultsSummaryResponse200Window,
    )


T = TypeVar("T", bound="GetApiMonitorsResultsSummaryResponse200")


@_attrs_define
class GetApiMonitorsResultsSummaryResponse200:
    """
    Attributes:
        window (GetApiMonitorsResultsSummaryResponse200Window):
        evaluations (list[GetApiMonitorsResultsSummaryResponse200EvaluationsItem]):
        content_hidden (bool | Unset):
        cost_hidden (bool | Unset):
    """

    window: GetApiMonitorsResultsSummaryResponse200Window
    evaluations: list[GetApiMonitorsResultsSummaryResponse200EvaluationsItem]
    content_hidden: bool | Unset = UNSET
    cost_hidden: bool | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        window = self.window.to_dict()

        evaluations = []
        for evaluations_item_data in self.evaluations:
            evaluations_item = evaluations_item_data.to_dict()
            evaluations.append(evaluations_item)

        content_hidden = self.content_hidden

        cost_hidden = self.cost_hidden

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "window": window,
                "evaluations": evaluations,
            }
        )
        if content_hidden is not UNSET:
            field_dict["contentHidden"] = content_hidden
        if cost_hidden is not UNSET:
            field_dict["costHidden"] = cost_hidden

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_results_summary_response_200_evaluations_item import (
            GetApiMonitorsResultsSummaryResponse200EvaluationsItem,
        )
        from ..models.get_api_monitors_results_summary_response_200_window import (
            GetApiMonitorsResultsSummaryResponse200Window,
        )

        d = dict(src_dict)
        window = GetApiMonitorsResultsSummaryResponse200Window.from_dict(d.pop("window"))

        evaluations = []
        _evaluations = d.pop("evaluations")
        for evaluations_item_data in _evaluations:
            evaluations_item = GetApiMonitorsResultsSummaryResponse200EvaluationsItem.from_dict(evaluations_item_data)

            evaluations.append(evaluations_item)

        content_hidden = d.pop("contentHidden", UNSET)

        cost_hidden = d.pop("costHidden", UNSET)

        get_api_monitors_results_summary_response_200 = cls(
            window=window,
            evaluations=evaluations,
            content_hidden=content_hidden,
            cost_hidden=cost_hidden,
        )

        return get_api_monitors_results_summary_response_200
