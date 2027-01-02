from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_guardrails_by_evaluator_by_subpath_evaluate_body_data import (
        PostApiGuardrailsByEvaluatorBySubpathEvaluateBodyData,
    )
    from ..models.post_api_guardrails_by_evaluator_by_subpath_evaluate_body_settings_type_0 import (
        PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0,
    )


T = TypeVar("T", bound="PostApiGuardrailsByEvaluatorBySubpathEvaluateBody")


@_attrs_define
class PostApiGuardrailsByEvaluatorBySubpathEvaluateBody:
    """
    Attributes:
        trace_id (None | str | Unset): Attaches the result to a trace you already sent
        evaluation_id (None | str | Unset): Supply your own id to make the call idempotent
        evaluator_id (None | str | Unset):
        name (None | str | Unset): Overrides the name the result is recorded under
        data (PostApiGuardrailsByEvaluatorBySubpathEvaluateBodyData | Unset): The evaluator's variables. Required,
            unless the project has `release_guardrails_block_unjudged` on: they can then be top-level keys instead, and a
            call that sends `thread_id` may send none.
        settings (None | PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0 | Unset): Per-call overrides of
            the evaluator's settings. Anything omitted falls back to the saved evaluator or monitor, then to the evaluator's
            own defaults.
        as_guardrail (bool | None | Unset): Evaluate as a guardrail: a skipped or failed evaluation answers `passed`
            rather than an error, so a caller can gate on one field. A failed PII detection answers `passed: false`, and so
            does a guardrail that judged nothing in a project with `release_guardrails_block_unjudged` on. Three still
            answer `passed: true` there: one that is switched off, PII detection that is not paid for or has no PII model,
            and a moderation check whose keys were never set up. Read `status` when you need a completed check. The
            /api/guardrails path sets this for you. Default: False.
        thread_id (str | Unset): Guardrails only, and only in a project with `release_guardrails_block_unjudged` on: the
            conversation this request belongs to. Its stored traces are read into the `conversation` variable, unless you
            send that variable yourself. Needs the traces:view permission.
    """

    trace_id: None | str | Unset = UNSET
    evaluation_id: None | str | Unset = UNSET
    evaluator_id: None | str | Unset = UNSET
    name: None | str | Unset = UNSET
    data: PostApiGuardrailsByEvaluatorBySubpathEvaluateBodyData | Unset = UNSET
    settings: None | PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0 | Unset = UNSET
    as_guardrail: bool | None | Unset = False
    thread_id: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_guardrails_by_evaluator_by_subpath_evaluate_body_settings_type_0 import (
            PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0,
        )

        trace_id: None | str | Unset
        if isinstance(self.trace_id, Unset):
            trace_id = UNSET
        else:
            trace_id = self.trace_id

        evaluation_id: None | str | Unset
        if isinstance(self.evaluation_id, Unset):
            evaluation_id = UNSET
        else:
            evaluation_id = self.evaluation_id

        evaluator_id: None | str | Unset
        if isinstance(self.evaluator_id, Unset):
            evaluator_id = UNSET
        else:
            evaluator_id = self.evaluator_id

        name: None | str | Unset
        if isinstance(self.name, Unset):
            name = UNSET
        else:
            name = self.name

        data: dict[str, Any] | Unset = UNSET
        if not isinstance(self.data, Unset):
            data = self.data.to_dict()

        settings: dict[str, Any] | None | Unset
        if isinstance(self.settings, Unset):
            settings = UNSET
        elif isinstance(self.settings, PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0):
            settings = self.settings.to_dict()
        else:
            settings = self.settings

        as_guardrail: bool | None | Unset
        if isinstance(self.as_guardrail, Unset):
            as_guardrail = UNSET
        else:
            as_guardrail = self.as_guardrail

        thread_id = self.thread_id

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update({})
        if trace_id is not UNSET:
            field_dict["trace_id"] = trace_id
        if evaluation_id is not UNSET:
            field_dict["evaluation_id"] = evaluation_id
        if evaluator_id is not UNSET:
            field_dict["evaluator_id"] = evaluator_id
        if name is not UNSET:
            field_dict["name"] = name
        if data is not UNSET:
            field_dict["data"] = data
        if settings is not UNSET:
            field_dict["settings"] = settings
        if as_guardrail is not UNSET:
            field_dict["as_guardrail"] = as_guardrail
        if thread_id is not UNSET:
            field_dict["thread_id"] = thread_id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_guardrails_by_evaluator_by_subpath_evaluate_body_data import (
            PostApiGuardrailsByEvaluatorBySubpathEvaluateBodyData,
        )
        from ..models.post_api_guardrails_by_evaluator_by_subpath_evaluate_body_settings_type_0 import (
            PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0,
        )

        d = dict(src_dict)

        def _parse_trace_id(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        trace_id = _parse_trace_id(d.pop("trace_id", UNSET))

        def _parse_evaluation_id(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        evaluation_id = _parse_evaluation_id(d.pop("evaluation_id", UNSET))

        def _parse_evaluator_id(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        evaluator_id = _parse_evaluator_id(d.pop("evaluator_id", UNSET))

        def _parse_name(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        name = _parse_name(d.pop("name", UNSET))

        _data = d.pop("data", UNSET)
        data: PostApiGuardrailsByEvaluatorBySubpathEvaluateBodyData | Unset
        if isinstance(_data, Unset):
            data = UNSET
        else:
            data = PostApiGuardrailsByEvaluatorBySubpathEvaluateBodyData.from_dict(_data)

        def _parse_settings(
            data: object,
        ) -> None | PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                settings_type_0 = PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0.from_dict(data)

                return settings_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiGuardrailsByEvaluatorBySubpathEvaluateBodySettingsType0 | Unset, data)

        settings = _parse_settings(d.pop("settings", UNSET))

        def _parse_as_guardrail(data: object) -> bool | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(bool | None | Unset, data)

        as_guardrail = _parse_as_guardrail(d.pop("as_guardrail", UNSET))

        thread_id = d.pop("thread_id", UNSET)

        post_api_guardrails_by_evaluator_by_subpath_evaluate_body = cls(
            trace_id=trace_id,
            evaluation_id=evaluation_id,
            evaluator_id=evaluator_id,
            name=name,
            data=data,
            settings=settings,
            as_guardrail=as_guardrail,
            thread_id=thread_id,
        )

        post_api_guardrails_by_evaluator_by_subpath_evaluate_body.additional_properties = d
        return post_api_guardrails_by_evaluator_by_subpath_evaluate_body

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
