from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_monitors_defaults_response_200_level import GetApiMonitorsDefaultsResponse200Level

if TYPE_CHECKING:
    from ..models.get_api_monitors_defaults_response_200_end_rule_type_0 import (
        GetApiMonitorsDefaultsResponse200EndRuleType0,
    )
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0 import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0,
    )


T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200")


@_attrs_define
class GetApiMonitorsDefaultsResponse200:
    """
    Attributes:
        level (GetApiMonitorsDefaultsResponse200Level):
        is_available (bool): Whether online evaluations on this project can carry a query yet.
        query (str): The LangWatchQL statement a new online evaluation starts with: application traffic only.
        variables (list[str]): The names the query selects, which a judge's prompt reads as {{name}}.
        end_rule (GetApiMonitorsDefaultsResponse200EndRuleType0 | None): When a conversation counts as ended, at level
            conversation; null at the others.
        evaluator (GetApiMonitorsDefaultsResponse200EvaluatorType0 | None): What the evaluator asked about reads from a
            query; null when none was asked.
    """

    level: GetApiMonitorsDefaultsResponse200Level
    is_available: bool
    query: str
    variables: list[str]
    end_rule: GetApiMonitorsDefaultsResponse200EndRuleType0 | None
    evaluator: GetApiMonitorsDefaultsResponse200EvaluatorType0 | None

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_monitors_defaults_response_200_end_rule_type_0 import (
            GetApiMonitorsDefaultsResponse200EndRuleType0,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0 import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0,
        )

        level = self.level.value

        is_available = self.is_available

        query = self.query

        variables = self.variables

        end_rule: dict[str, Any] | None
        if isinstance(self.end_rule, GetApiMonitorsDefaultsResponse200EndRuleType0):
            end_rule = self.end_rule.to_dict()
        else:
            end_rule = self.end_rule

        evaluator: dict[str, Any] | None
        if isinstance(self.evaluator, GetApiMonitorsDefaultsResponse200EvaluatorType0):
            evaluator = self.evaluator.to_dict()
        else:
            evaluator = self.evaluator

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "level": level,
                "isAvailable": is_available,
                "query": query,
                "variables": variables,
                "endRule": end_rule,
                "evaluator": evaluator,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_defaults_response_200_end_rule_type_0 import (
            GetApiMonitorsDefaultsResponse200EndRuleType0,
        )
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0 import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0,
        )

        d = dict(src_dict)
        level = GetApiMonitorsDefaultsResponse200Level(d.pop("level"))

        is_available = d.pop("isAvailable")

        query = d.pop("query")

        variables = cast(list[str], d.pop("variables"))

        def _parse_end_rule(data: object) -> GetApiMonitorsDefaultsResponse200EndRuleType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                end_rule_type_0 = GetApiMonitorsDefaultsResponse200EndRuleType0.from_dict(data)

                return end_rule_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiMonitorsDefaultsResponse200EndRuleType0 | None, data)

        end_rule = _parse_end_rule(d.pop("endRule"))

        def _parse_evaluator(data: object) -> GetApiMonitorsDefaultsResponse200EvaluatorType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                evaluator_type_0 = GetApiMonitorsDefaultsResponse200EvaluatorType0.from_dict(data)

                return evaluator_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiMonitorsDefaultsResponse200EvaluatorType0 | None, data)

        evaluator = _parse_evaluator(d.pop("evaluator"))

        get_api_monitors_defaults_response_200 = cls(
            level=level,
            is_available=is_available,
            query=query,
            variables=variables,
            end_rule=end_rule,
            evaluator=evaluator,
        )

        return get_api_monitors_defaults_response_200
