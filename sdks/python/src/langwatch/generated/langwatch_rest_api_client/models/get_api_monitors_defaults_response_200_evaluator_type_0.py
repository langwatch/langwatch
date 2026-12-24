from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

if TYPE_CHECKING:
    from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine import (
        GetApiMonitorsDefaultsResponse200EvaluatorType0Engine,
    )


T = TypeVar("T", bound="GetApiMonitorsDefaultsResponse200EvaluatorType0")


@_attrs_define
class GetApiMonitorsDefaultsResponse200EvaluatorType0:
    """
    Attributes:
        check_type (str): The checkType an online evaluation running it is saved with.
        variables (list[str]): The names it reads, which the query must select as AS name.
        needs_all (bool): Whether it needs every name; false when one of them is enough.
        missing_variables (list[str]): The names it reads that the default query above does not select.
        engine (GetApiMonitorsDefaultsResponse200EvaluatorType0Engine): The engine to send to POST
            /api/v1/monitors/estimate to price it.
    """

    check_type: str
    variables: list[str]
    needs_all: bool
    missing_variables: list[str]
    engine: GetApiMonitorsDefaultsResponse200EvaluatorType0Engine

    def to_dict(self) -> dict[str, Any]:
        check_type = self.check_type

        variables = self.variables

        needs_all = self.needs_all

        missing_variables = self.missing_variables

        engine = self.engine.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "checkType": check_type,
                "variables": variables,
                "needsAll": needs_all,
                "missingVariables": missing_variables,
                "engine": engine,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_monitors_defaults_response_200_evaluator_type_0_engine import (
            GetApiMonitorsDefaultsResponse200EvaluatorType0Engine,
        )

        d = dict(src_dict)
        check_type = d.pop("checkType")

        variables = cast(list[str], d.pop("variables"))

        needs_all = d.pop("needsAll")

        missing_variables = cast(list[str], d.pop("missingVariables"))

        engine = GetApiMonitorsDefaultsResponse200EvaluatorType0Engine.from_dict(d.pop("engine"))

        get_api_monitors_defaults_response_200_evaluator_type_0 = cls(
            check_type=check_type,
            variables=variables,
            needs_all=needs_all,
            missing_variables=missing_variables,
            engine=engine,
        )

        return get_api_monitors_defaults_response_200_evaluator_type_0
