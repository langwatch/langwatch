from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_api_evaluators_by_id_body_config import PutApiEvaluatorsByIdBodyConfig
    from ..models.put_api_evaluators_by_id_body_decision_asks_type_0 import PutApiEvaluatorsByIdBodyDecisionAsksType0


T = TypeVar("T", bound="PutApiEvaluatorsByIdBody")


@_attrs_define
class PutApiEvaluatorsByIdBody:
    """
    Attributes:
        name (str | Unset):
        config (PutApiEvaluatorsByIdBodyConfig | Unset):
        fail_on (list[str] | None | Unset): The answers of an LLM judge that count as a fail: "true" or "false" for
            langevals/llm_boolean, category names for langevals/llm_category; langwatch/agent_judge follows its
            resultType. A judge of categories passes or fails only when this is set. Left out keeps the saved ones; null
            clears them.
        decision_asks (None | PutApiEvaluatorsByIdBodyDecisionAsksType0 | Unset): Up to four extra yes/no questions and
            up to twelve reason codes a judge on a decision model answers next to its verdict. Refused for any other
            evaluator. Left out keeps the saved ones; null clears them.
        commit_message (str | Unset): A note kept on the version this update appends.
    """

    name: str | Unset = UNSET
    config: PutApiEvaluatorsByIdBodyConfig | Unset = UNSET
    fail_on: list[str] | None | Unset = UNSET
    decision_asks: None | PutApiEvaluatorsByIdBodyDecisionAsksType0 | Unset = UNSET
    commit_message: str | Unset = UNSET
    additional_properties: dict[str, Any] = _attrs_field(init=False, factory=dict)

    def to_dict(self) -> dict[str, Any]:
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0 import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0,
        )

        name = self.name

        config: dict[str, Any] | Unset = UNSET
        if not isinstance(self.config, Unset):
            config = self.config.to_dict()

        fail_on: list[str] | None | Unset
        if isinstance(self.fail_on, Unset):
            fail_on = UNSET
        elif isinstance(self.fail_on, list):
            fail_on = self.fail_on

        else:
            fail_on = self.fail_on

        decision_asks: dict[str, Any] | None | Unset
        if isinstance(self.decision_asks, Unset):
            decision_asks = UNSET
        elif isinstance(self.decision_asks, PutApiEvaluatorsByIdBodyDecisionAsksType0):
            decision_asks = self.decision_asks.to_dict()
        else:
            decision_asks = self.decision_asks

        commit_message = self.commit_message

        field_dict: dict[str, Any] = {}
        field_dict.update(self.additional_properties)
        field_dict.update({})
        if name is not UNSET:
            field_dict["name"] = name
        if config is not UNSET:
            field_dict["config"] = config
        if fail_on is not UNSET:
            field_dict["failOn"] = fail_on
        if decision_asks is not UNSET:
            field_dict["decisionAsks"] = decision_asks
        if commit_message is not UNSET:
            field_dict["commitMessage"] = commit_message

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.put_api_evaluators_by_id_body_config import PutApiEvaluatorsByIdBodyConfig
        from ..models.put_api_evaluators_by_id_body_decision_asks_type_0 import (
            PutApiEvaluatorsByIdBodyDecisionAsksType0,
        )

        d = dict(src_dict)
        name = d.pop("name", UNSET)

        _config = d.pop("config", UNSET)
        config: PutApiEvaluatorsByIdBodyConfig | Unset
        if isinstance(_config, Unset):
            config = UNSET
        else:
            config = PutApiEvaluatorsByIdBodyConfig.from_dict(_config)

        def _parse_fail_on(data: object) -> list[str] | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, list):
                    raise TypeError()
                fail_on_type_0 = cast(list[str], data)

                return fail_on_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(list[str] | None | Unset, data)

        fail_on = _parse_fail_on(d.pop("failOn", UNSET))

        def _parse_decision_asks(data: object) -> None | PutApiEvaluatorsByIdBodyDecisionAsksType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                decision_asks_type_0 = PutApiEvaluatorsByIdBodyDecisionAsksType0.from_dict(data)

                return decision_asks_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PutApiEvaluatorsByIdBodyDecisionAsksType0 | Unset, data)

        decision_asks = _parse_decision_asks(d.pop("decisionAsks", UNSET))

        commit_message = d.pop("commitMessage", UNSET)

        put_api_evaluators_by_id_body = cls(
            name=name,
            config=config,
            fail_on=fail_on,
            decision_asks=decision_asks,
            commit_message=commit_message,
        )

        put_api_evaluators_by_id_body.additional_properties = d
        return put_api_evaluators_by_id_body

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
