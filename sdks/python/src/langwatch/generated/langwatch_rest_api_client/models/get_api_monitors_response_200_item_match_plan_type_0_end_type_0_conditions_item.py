from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_monitors_response_200_item_match_plan_type_0_end_type_0_conditions_item_kind import (
    GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemKind,
)
from ..models.get_api_monitors_response_200_item_match_plan_type_0_end_type_0_conditions_item_reads_item import (
    GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemReadsItem,
)
from ..models.get_api_monitors_response_200_item_match_plan_type_0_end_type_0_conditions_item_runs_on import (
    GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemRunsOn,
)

T = TypeVar("T", bound="GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItem")


@_attrs_define
class GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItem:
    """
    Attributes:
        text (str):
        kind (GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemKind):
        reads (list[GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemReadsItem]):
        runs_on (GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemRunsOn):
        depends_on (None | str):
    """

    text: str
    kind: GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemKind
    reads: list[GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemReadsItem]
    runs_on: GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemRunsOn
    depends_on: None | str

    def to_dict(self) -> dict[str, Any]:
        text = self.text

        kind = self.kind.value

        reads = []
        for reads_item_data in self.reads:
            reads_item = reads_item_data.value
            reads.append(reads_item)

        runs_on = self.runs_on.value

        depends_on: None | str
        depends_on = self.depends_on

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "text": text,
                "kind": kind,
                "reads": reads,
                "runsOn": runs_on,
                "dependsOn": depends_on,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        text = d.pop("text")

        kind = GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemKind(d.pop("kind"))

        reads = []
        _reads = d.pop("reads")
        for reads_item_data in _reads:
            reads_item = GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemReadsItem(reads_item_data)

            reads.append(reads_item)

        runs_on = GetApiMonitorsResponse200ItemMatchPlanType0EndType0ConditionsItemRunsOn(d.pop("runsOn"))

        def _parse_depends_on(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        depends_on = _parse_depends_on(d.pop("dependsOn"))

        get_api_monitors_response_200_item_match_plan_type_0_end_type_0_conditions_item = cls(
            text=text,
            kind=kind,
            reads=reads,
            runs_on=runs_on,
            depends_on=depends_on,
        )

        return get_api_monitors_response_200_item_match_plan_type_0_end_type_0_conditions_item
