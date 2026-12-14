from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.run_test_suite_body_parameters import RunTestSuiteBodyParameters
    from ..models.run_test_suite_body_targets_item import RunTestSuiteBodyTargetsItem


T = TypeVar("T", bound="RunTestSuiteBody")


@_attrs_define
class RunTestSuiteBody:
    """
    Attributes:
        targets (list[RunTestSuiteBodyTargetsItem]): The prompts, agents or workflows the suite runs against. A test
            suite stores none of its own, so a run states them. Every target runs every scenario, so naming more than one
            compares them in the same run.
        name (str | Unset): The run plan this run joins or creates. Leave it out and the name is derived from the suite
            name and the targets.
        repeat_count (int | Unset): How many times each scenario and target pairing runs. Between 1 and 5; defaults to
            1.
        simulator_model (None | str | Unset): The model that plays the user for every scenario in this run. Leave it out
            for the scenario or project default.
        judge_model (None | str | Unset): The model that judges every scenario in this run. Leave it out for the
            scenario or project default.
        trace_quiet_period_ms (int | None | Unset): Milliseconds (0 to 60000) the agent's trace must stay unchanged
            before the judge reads it, for every scenario in the run. Overrides each scenario's own setting. Leave it out
            for the scenario setting or the project's recommendation.
        trace_wait_timeout_ms (int | None | Unset): Milliseconds (1000 to 300000) the judge waits for the agent's trace
            before a verdict, for every scenario in the run. Overrides each scenario's own setting. Leave it out for the
            scenario setting or the project's recommendation.
        idempotency_key (str | Unset): Repeat the same key to make a retry join the batch the first call started instead
            of running everything again. Send the same request with it: the same key over a different configuration starts
            its own batch. Defaults to a new key per call.
        parameters (RunTestSuiteBodyParameters | Unset): Constant values applied to every scenario in the run, e.g. a
            customer id or a tenant. A value supplied here overrides the scenario's own default for that name, and a target
            that names the same parameter in its runParameters overrides it for that target.
        note (str | Unset): One short line describing why this batch was run, e.g. a commit hash or what you changed. It
            is stored on every run of the batch and shown beside the run in the platform. Up to 200 characters.
        max_parallel (int | Unset): The most runs of this batch in flight at once, from 1 to 100, overriding the run
            plan's own setting for this batch. Each next run is queued once a run in flight finished, its teardown included,
            whatever its outcome except cancellation, which stops the runs not yet started. 1 runs the scenarios one at a
            time; use it when scenarios share test data. Left out keeps the run plan's setting.
    """

    targets: list[RunTestSuiteBodyTargetsItem]
    name: str | Unset = UNSET
    repeat_count: int | Unset = UNSET
    simulator_model: None | str | Unset = UNSET
    judge_model: None | str | Unset = UNSET
    trace_quiet_period_ms: int | None | Unset = UNSET
    trace_wait_timeout_ms: int | None | Unset = UNSET
    idempotency_key: str | Unset = UNSET
    parameters: RunTestSuiteBodyParameters | Unset = UNSET
    note: str | Unset = UNSET
    max_parallel: int | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        targets = []
        for targets_item_data in self.targets:
            targets_item = targets_item_data.to_dict()
            targets.append(targets_item)

        name = self.name

        repeat_count = self.repeat_count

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

        idempotency_key = self.idempotency_key

        parameters: dict[str, Any] | Unset = UNSET
        if not isinstance(self.parameters, Unset):
            parameters = self.parameters.to_dict()

        note = self.note

        max_parallel = self.max_parallel

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update(
            {
                "targets": targets,
            }
        )
        if name is not UNSET:
            field_dict["name"] = name
        if repeat_count is not UNSET:
            field_dict["repeatCount"] = repeat_count
        if simulator_model is not UNSET:
            field_dict["simulatorModel"] = simulator_model
        if judge_model is not UNSET:
            field_dict["judgeModel"] = judge_model
        if trace_quiet_period_ms is not UNSET:
            field_dict["traceQuietPeriodMs"] = trace_quiet_period_ms
        if trace_wait_timeout_ms is not UNSET:
            field_dict["traceWaitTimeoutMs"] = trace_wait_timeout_ms
        if idempotency_key is not UNSET:
            field_dict["idempotencyKey"] = idempotency_key
        if parameters is not UNSET:
            field_dict["parameters"] = parameters
        if note is not UNSET:
            field_dict["note"] = note
        if max_parallel is not UNSET:
            field_dict["maxParallel"] = max_parallel

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.run_test_suite_body_parameters import RunTestSuiteBodyParameters
        from ..models.run_test_suite_body_targets_item import RunTestSuiteBodyTargetsItem

        d = dict(src_dict)
        targets = []
        _targets = d.pop("targets")
        for targets_item_data in _targets:
            targets_item = RunTestSuiteBodyTargetsItem.from_dict(targets_item_data)

            targets.append(targets_item)

        name = d.pop("name", UNSET)

        repeat_count = d.pop("repeatCount", UNSET)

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

        idempotency_key = d.pop("idempotencyKey", UNSET)

        _parameters = d.pop("parameters", UNSET)
        parameters: RunTestSuiteBodyParameters | Unset
        if isinstance(_parameters, Unset):
            parameters = UNSET
        else:
            parameters = RunTestSuiteBodyParameters.from_dict(_parameters)

        note = d.pop("note", UNSET)

        max_parallel = d.pop("maxParallel", UNSET)

        run_test_suite_body = cls(
            targets=targets,
            name=name,
            repeat_count=repeat_count,
            simulator_model=simulator_model,
            judge_model=judge_model,
            trace_quiet_period_ms=trace_quiet_period_ms,
            trace_wait_timeout_ms=trace_wait_timeout_ms,
            idempotency_key=idempotency_key,
            parameters=parameters,
            note=note,
            max_parallel=max_parallel,
        )

        run_test_suite_body.additional_properties = d
        return run_test_suite_body

    @property
    def additional_keys(self) -> list[str]:
        return list(self.additional_properties.keys())

    def __getitem__(self, key: str) -> Any:
        return self.additional_properties[key]

    def __setitem__(self, key: str, value: Any) -> None:
        self.additional_properties[key] = value

    def __delitem__(self, key: str) -> None:
        del self.additional_properties[key]

    def __contains__(self, key: str) -> bool:
        return key in self.additional_properties
