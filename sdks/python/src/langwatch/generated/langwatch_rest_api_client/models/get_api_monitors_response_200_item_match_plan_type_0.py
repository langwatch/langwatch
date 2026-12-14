from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_monitors_response_200_item_match_plan_type_0_mode import (
    GetApiMonitorsResponse200ItemMatchPlanType0Mode,
)
from ..models.get_api_monitors_response_200_item_match_plan_type_0_reads_item import (
    GetApiMonitorsResponse200ItemMatchPlanType0ReadsItem,
)
from ..models.get_api_monitors_response_200_item_match_plan_type_0_version import (
    GetApiMonitorsResponse200ItemMatchPlanType0Version,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_monitors_response_200_item_match_plan_type_0_conditions_item import (
        GetApiMonitorsResponse200ItemMatchPlanType0ConditionsItem,
    )
    from ..models.get_api_monitors_response_200_item_match_plan_type_0_end_type_0 import (
        GetApiMonitorsResponse200ItemMatchPlanType0EndType0,
    )
    from ..models.get_api_monitors_response_200_item_match_plan_type_0_variables_item import (
        GetApiMonitorsResponse200ItemMatchPlanType0VariablesItem,
    )


T = TypeVar("T", bound="GetApiMonitorsResponse200ItemMatchPlanType0")


@_attrs_define
class GetApiMonitorsResponse200ItemMatchPlanType0:
    """
    Attributes:
        version (GetApiMonitorsResponse200ItemMatchPlanType0Version):
        mode (GetApiMonitorsResponse200ItemMatchPlanType0Mode):
        conditions (list[GetApiMonitorsResponse200ItemMatchPlanType0ConditionsItem]):
        end (GetApiMonitorsResponse200ItemMatchPlanType0EndType0 | None):
        reads (list[GetApiMonitorsResponse200ItemMatchPlanType0ReadsItem]):
        depends_on (list[str]):
        variables (list[GetApiMonitorsResponse200ItemMatchPlanType0VariablesItem]):
        runs_after (list[str] | Unset):
    """

    version: GetApiMonitorsResponse200ItemMatchPlanType0Version
    mode: GetApiMonitorsResponse200ItemMatchPlanType0Mode
    conditions: list[GetApiMonitorsResponse200ItemMatchPlanType0ConditionsItem]
    end: GetApiMonitorsResponse200ItemMatchPlanType0EndType0 | None
    reads: list[GetApiMonitorsResponse200ItemMatchPlanType0ReadsItem]
    depends_on: list[str]
    variables: list[GetApiMonitorsResponse200ItemMatchPlanType0VariablesItem]
    runs_after: list[str] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_monitors_response_200_item_match_plan_type_0_end_type_0 import (
            GetApiMonitorsResponse200ItemMatchPlanType0EndType0,
        )

        version = self.version.value

        mode = self.mode.value

        conditions = []
        for conditions_item_data in self.conditions:
            conditions_item = conditions_item_data.to_dict()
            conditions.append(conditions_item)

        end: dict[str, Any] | None
        if isinstance(self.end, GetApiMonitorsResponse200ItemMatchPlanType0EndType0):
            end = self.end.to_dict()
        else:
            end = self.end

        reads = []
        for reads_item_data in self.reads:
            reads_item = reads_item_data.value
            reads.append(reads_item)

        depends_on = self.depends_on

        variables = []
        for variables_item_data in self.variables:
            variables_item = variables_item_data.to_dict()
            variables.append(variables_item)

        runs_after: list[str] | Unset = UNSET
        if not isinstance(self.runs_after, Unset):
            runs_after = self.runs_after

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "version": version,
                "mode": mode,
                "conditions": conditions,
                "end": end,
                "reads": reads,
                "dependsOn": depends_on,
                "variables": variables,
            }
        )
        if runs_after is not UNSET:
            field_dict["runsAfter"] = runs_after

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_response_200_item_match_plan_type_0_conditions_item import (
            GetApiMonitorsResponse200ItemMatchPlanType0ConditionsItem,
        )
        from ..models.get_api_monitors_response_200_item_match_plan_type_0_end_type_0 import (
            GetApiMonitorsResponse200ItemMatchPlanType0EndType0,
        )
        from ..models.get_api_monitors_response_200_item_match_plan_type_0_variables_item import (
            GetApiMonitorsResponse200ItemMatchPlanType0VariablesItem,
        )

        d = dict(src_dict)
        version = GetApiMonitorsResponse200ItemMatchPlanType0Version(d.pop("version"))

        mode = GetApiMonitorsResponse200ItemMatchPlanType0Mode(d.pop("mode"))

        conditions = []
        _conditions = d.pop("conditions")
        for conditions_item_data in _conditions:
            conditions_item = GetApiMonitorsResponse200ItemMatchPlanType0ConditionsItem.from_dict(conditions_item_data)

            conditions.append(conditions_item)

        def _parse_end(data: object) -> GetApiMonitorsResponse200ItemMatchPlanType0EndType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                end_type_0 = GetApiMonitorsResponse200ItemMatchPlanType0EndType0.from_dict(data)

                return end_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiMonitorsResponse200ItemMatchPlanType0EndType0 | None, data)

        end = _parse_end(d.pop("end"))

        reads = []
        _reads = d.pop("reads")
        for reads_item_data in _reads:
            reads_item = GetApiMonitorsResponse200ItemMatchPlanType0ReadsItem(reads_item_data)

            reads.append(reads_item)

        depends_on = cast(list[str], d.pop("dependsOn"))

        variables = []
        _variables = d.pop("variables")
        for variables_item_data in _variables:
            variables_item = GetApiMonitorsResponse200ItemMatchPlanType0VariablesItem.from_dict(variables_item_data)

            variables.append(variables_item)

        runs_after = cast(list[str], d.pop("runsAfter", UNSET))

        get_api_monitors_response_200_item_match_plan_type_0 = cls(
            version=version,
            mode=mode,
            conditions=conditions,
            end=end,
            reads=reads,
            depends_on=depends_on,
            variables=variables,
            runs_after=runs_after,
        )

        return get_api_monitors_response_200_item_match_plan_type_0
