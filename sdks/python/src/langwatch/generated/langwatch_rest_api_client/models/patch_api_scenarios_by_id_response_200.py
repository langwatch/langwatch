from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.patch_api_scenarios_by_id_response_200_fields import PatchApiScenariosByIdResponse200Fields
    from ..models.patch_api_scenarios_by_id_response_200_parameters_item import (
        PatchApiScenariosByIdResponse200ParametersItem,
    )
    from ..models.patch_api_scenarios_by_id_response_200_warnings_item import (
        PatchApiScenariosByIdResponse200WarningsItem,
    )


T = TypeVar("T", bound="PatchApiScenariosByIdResponse200")


@_attrs_define
class PatchApiScenariosByIdResponse200:
    """
    Attributes:
        id (str):
        name (str):
        situation (str):
        criteria (list[str]):
        labels (list[str]):
        parameters (list[PatchApiScenariosByIdResponse200ParametersItem]):
        platform_url (str):
        simulator_model (None | str | Unset): The model that plays the user, or null for the project default. Absent on
            servers that predate model overrides on this family.
        judge_model (None | str | Unset): The model that judges the run, or null for the project default. Absent on
            servers that predate model overrides on this family.
        trace_quiet_period_ms (int | None | Unset): Milliseconds the agent's trace must stay unchanged before the judge
            reads it, or null for the project's recommendation. Absent on servers that predate judge trace settings.
        trace_wait_timeout_ms (int | None | Unset): Milliseconds the judge waits for the agent's trace before a verdict,
            or null for the project's recommendation. Absent on servers that predate judge trace settings.
        max_turns (int | None | Unset): The most conversation turns a run of this scenario takes, or null for the
            default. Absent on servers that predate turn limits on this family.
        min_turns (int | None | Unset): The fewest conversation turns before the judge may end a run, or null for the
            default. Absent on servers that predate turn limits on this family.
        test_suite_id (None | str | Unset): The test suite this scenario is filed in, or null when unfiled. Absent on
            servers that predate test suites.
        fields (PatchApiScenariosByIdResponse200Fields | Unset): The value this scenario carries for each field its test
            suite declares, keyed by field identifier. A field with no value has no key. Absent on servers that predate
            suite fields.
        warnings (list[PatchApiScenariosByIdResponse200WarningsItem] | Unset): Present when the model just saved shuts
            down within 30 days. On a prompt, also when it was shut down already.
    """

    id: str
    name: str
    situation: str
    criteria: list[str]
    labels: list[str]
    parameters: list[PatchApiScenariosByIdResponse200ParametersItem]
    platform_url: str
    simulator_model: None | str | Unset = UNSET
    judge_model: None | str | Unset = UNSET
    trace_quiet_period_ms: int | None | Unset = UNSET
    trace_wait_timeout_ms: int | None | Unset = UNSET
    max_turns: int | None | Unset = UNSET
    min_turns: int | None | Unset = UNSET
    test_suite_id: None | str | Unset = UNSET
    fields: PatchApiScenariosByIdResponse200Fields | Unset = UNSET
    warnings: list[PatchApiScenariosByIdResponse200WarningsItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        name = self.name

        situation = self.situation

        criteria = self.criteria

        labels = self.labels

        parameters = []
        for parameters_item_data in self.parameters:
            parameters_item = parameters_item_data.to_dict()
            parameters.append(parameters_item)

        platform_url = self.platform_url

        simulator_model: None | str | Unset
        if isinstance(self.simulator_model, Unset):
            simulator_model = UNSET
        else:
            simulator_model = self.simulator_model

        judge_model: None | str | Unset
        if isinstance(self.judge_model, Unset):
            judge_model = UNSET
        else:
            judge_model = self.judge_model

        trace_quiet_period_ms: int | None | Unset
        if isinstance(self.trace_quiet_period_ms, Unset):
            trace_quiet_period_ms = UNSET
        else:
            trace_quiet_period_ms = self.trace_quiet_period_ms

        trace_wait_timeout_ms: int | None | Unset
        if isinstance(self.trace_wait_timeout_ms, Unset):
            trace_wait_timeout_ms = UNSET
        else:
            trace_wait_timeout_ms = self.trace_wait_timeout_ms

        max_turns: int | None | Unset
        if isinstance(self.max_turns, Unset):
            max_turns = UNSET
        else:
            max_turns = self.max_turns

        min_turns: int | None | Unset
        if isinstance(self.min_turns, Unset):
            min_turns = UNSET
        else:
            min_turns = self.min_turns

        test_suite_id: None | str | Unset
        if isinstance(self.test_suite_id, Unset):
            test_suite_id = UNSET
        else:
            test_suite_id = self.test_suite_id

        fields: dict[str, Any] | Unset = UNSET
        if not isinstance(self.fields, Unset):
            fields = self.fields.to_dict()

        warnings: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.warnings, Unset):
            warnings = []
            for warnings_item_data in self.warnings:
                warnings_item = warnings_item_data.to_dict()
                warnings.append(warnings_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "name": name,
                "situation": situation,
                "criteria": criteria,
                "labels": labels,
                "parameters": parameters,
                "platformUrl": platform_url,
            }
        )
        if simulator_model is not UNSET:
            field_dict["simulatorModel"] = simulator_model
        if judge_model is not UNSET:
            field_dict["judgeModel"] = judge_model
        if trace_quiet_period_ms is not UNSET:
            field_dict["traceQuietPeriodMs"] = trace_quiet_period_ms
        if trace_wait_timeout_ms is not UNSET:
            field_dict["traceWaitTimeoutMs"] = trace_wait_timeout_ms
        if max_turns is not UNSET:
            field_dict["maxTurns"] = max_turns
        if min_turns is not UNSET:
            field_dict["minTurns"] = min_turns
        if test_suite_id is not UNSET:
            field_dict["testSuiteId"] = test_suite_id
        if fields is not UNSET:
            field_dict["fields"] = fields
        if warnings is not UNSET:
            field_dict["warnings"] = warnings

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.patch_api_scenarios_by_id_response_200_fields import PatchApiScenariosByIdResponse200Fields
        from ..models.patch_api_scenarios_by_id_response_200_parameters_item import (
            PatchApiScenariosByIdResponse200ParametersItem,
        )
        from ..models.patch_api_scenarios_by_id_response_200_warnings_item import (
            PatchApiScenariosByIdResponse200WarningsItem,
        )

        d = dict(src_dict)
        id = d.pop("id")

        name = d.pop("name")

        situation = d.pop("situation")

        criteria = cast(list[str], d.pop("criteria"))

        labels = cast(list[str], d.pop("labels"))

        parameters = []
        _parameters = d.pop("parameters")
        for parameters_item_data in _parameters:
            parameters_item = PatchApiScenariosByIdResponse200ParametersItem.from_dict(parameters_item_data)

            parameters.append(parameters_item)

        platform_url = d.pop("platformUrl")

        def _parse_simulator_model(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        simulator_model = _parse_simulator_model(d.pop("simulatorModel", UNSET))

        def _parse_judge_model(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        judge_model = _parse_judge_model(d.pop("judgeModel", UNSET))

        def _parse_trace_quiet_period_ms(data: object) -> int | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(int | None | Unset, data)

        trace_quiet_period_ms = _parse_trace_quiet_period_ms(d.pop("traceQuietPeriodMs", UNSET))

        def _parse_trace_wait_timeout_ms(data: object) -> int | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(int | None | Unset, data)

        trace_wait_timeout_ms = _parse_trace_wait_timeout_ms(d.pop("traceWaitTimeoutMs", UNSET))

        def _parse_max_turns(data: object) -> int | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(int | None | Unset, data)

        max_turns = _parse_max_turns(d.pop("maxTurns", UNSET))

        def _parse_min_turns(data: object) -> int | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(int | None | Unset, data)

        min_turns = _parse_min_turns(d.pop("minTurns", UNSET))

        def _parse_test_suite_id(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        test_suite_id = _parse_test_suite_id(d.pop("testSuiteId", UNSET))

        _fields = d.pop("fields", UNSET)
        fields: PatchApiScenariosByIdResponse200Fields | Unset
        if isinstance(_fields, Unset):
            fields = UNSET
        else:
            fields = PatchApiScenariosByIdResponse200Fields.from_dict(_fields)

        _warnings = d.pop("warnings", UNSET)
        warnings: list[PatchApiScenariosByIdResponse200WarningsItem] | Unset = UNSET
        if _warnings is not UNSET:
            warnings = []
            for warnings_item_data in _warnings:
                warnings_item = PatchApiScenariosByIdResponse200WarningsItem.from_dict(warnings_item_data)

                warnings.append(warnings_item)

        patch_api_scenarios_by_id_response_200 = cls(
            id=id,
            name=name,
            situation=situation,
            criteria=criteria,
            labels=labels,
            parameters=parameters,
            platform_url=platform_url,
            simulator_model=simulator_model,
            judge_model=judge_model,
            trace_quiet_period_ms=trace_quiet_period_ms,
            trace_wait_timeout_ms=trace_wait_timeout_ms,
            max_turns=max_turns,
            min_turns=min_turns,
            test_suite_id=test_suite_id,
            fields=fields,
            warnings=warnings,
        )

        return patch_api_scenarios_by_id_response_200
