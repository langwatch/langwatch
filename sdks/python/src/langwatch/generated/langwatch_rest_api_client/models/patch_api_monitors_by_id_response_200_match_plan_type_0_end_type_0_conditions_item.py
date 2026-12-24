from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.patch_api_monitors_by_id_response_200_match_plan_type_0_end_type_0_conditions_item_kind import (
    PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemKind,
)
from ..models.patch_api_monitors_by_id_response_200_match_plan_type_0_end_type_0_conditions_item_reads_item import (
    PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemReadsItem,
)
from ..models.patch_api_monitors_by_id_response_200_match_plan_type_0_end_type_0_conditions_item_runs_on import (
    PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemRunsOn,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItem")


@_attrs_define
class PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItem:
    """
    Attributes:
        text (str):
        kind (PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemKind):
        reads (list[PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemReadsItem]):
        runs_on (PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemRunsOn):
        depends_on (None | str):
        filter_ (None | str | Unset):
    """

    text: str
    kind: PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemKind
    reads: list[PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemReadsItem]
    runs_on: PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemRunsOn
    depends_on: None | str
    filter_: None | str | Unset = UNSET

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

        filter_: None | str | Unset
        if isinstance(self.filter_, Unset):
            filter_ = UNSET
        else:
            filter_ = self.filter_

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
        if filter_ is not UNSET:
            field_dict["filter"] = filter_

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        text = d.pop("text")

        kind = PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemKind(d.pop("kind"))

        reads = []
        _reads = d.pop("reads")
        for reads_item_data in _reads:
            reads_item = PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemReadsItem(reads_item_data)

            reads.append(reads_item)

        runs_on = PatchApiMonitorsByIdResponse200MatchPlanType0EndType0ConditionsItemRunsOn(d.pop("runsOn"))

        def _parse_depends_on(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        depends_on = _parse_depends_on(d.pop("dependsOn"))

        def _parse_filter_(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        filter_ = _parse_filter_(d.pop("filter", UNSET))

        patch_api_monitors_by_id_response_200_match_plan_type_0_end_type_0_conditions_item = cls(
            text=text,
            kind=kind,
            reads=reads,
            runs_on=runs_on,
            depends_on=depends_on,
            filter_=filter_,
        )

        return patch_api_monitors_by_id_response_200_match_plan_type_0_end_type_0_conditions_item
