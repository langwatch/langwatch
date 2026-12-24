from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_insights_by_id_response_200_replay_type_0_parameters import (
        GetApiInsightsByIdResponse200ReplayType0Parameters,
    )


T = TypeVar("T", bound="GetApiInsightsByIdResponse200ReplayType0")


@_attrs_define
class GetApiInsightsByIdResponse200ReplayType0:
    """
    Attributes:
        start (int):
        end (int):
        granularity_seconds (int):
        period (None | str):
        parameters (GetApiInsightsByIdResponse200ReplayType0Parameters):
        y_label (None | str | Unset):
        x_label (None | str | Unset):
    """

    start: int
    end: int
    granularity_seconds: int
    period: None | str
    parameters: GetApiInsightsByIdResponse200ReplayType0Parameters
    y_label: None | str | Unset = UNSET
    x_label: None | str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        start = self.start

        end = self.end

        granularity_seconds = self.granularity_seconds

        period: None | str
        period = self.period

        parameters = self.parameters.to_dict()

        y_label: None | str | Unset
        if isinstance(self.y_label, Unset):
            y_label = UNSET
        else:
            y_label = self.y_label

        x_label: None | str | Unset
        if isinstance(self.x_label, Unset):
            x_label = UNSET
        else:
            x_label = self.x_label

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "start": start,
                "end": end,
                "granularitySeconds": granularity_seconds,
                "period": period,
                "parameters": parameters,
            }
        )
        if y_label is not UNSET:
            field_dict["yLabel"] = y_label
        if x_label is not UNSET:
            field_dict["xLabel"] = x_label

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_insights_by_id_response_200_replay_type_0_parameters import (
            GetApiInsightsByIdResponse200ReplayType0Parameters,
        )

        d = dict(src_dict)
        start = d.pop("start")

        end = d.pop("end")

        granularity_seconds = d.pop("granularitySeconds")

        def _parse_period(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        period = _parse_period(d.pop("period"))

        parameters = GetApiInsightsByIdResponse200ReplayType0Parameters.from_dict(d.pop("parameters"))

        def _parse_y_label(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        y_label = _parse_y_label(d.pop("yLabel", UNSET))

        def _parse_x_label(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        x_label = _parse_x_label(d.pop("xLabel", UNSET))

        get_api_insights_by_id_response_200_replay_type_0 = cls(
            start=start,
            end=end,
            granularity_seconds=granularity_seconds,
            period=period,
            parameters=parameters,
            y_label=y_label,
            x_label=x_label,
        )

        return get_api_insights_by_id_response_200_replay_type_0
