from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.get_api_evaluators_templates_response_200_item_level import GetApiEvaluatorsTemplatesResponse200ItemLevel
from ..models.get_api_evaluators_templates_response_200_item_use_cases_item import (
    GetApiEvaluatorsTemplatesResponse200ItemUseCasesItem,
)

if TYPE_CHECKING:
    from ..models.get_api_evaluators_templates_response_200_item_judge_type_0 import (
        GetApiEvaluatorsTemplatesResponse200ItemJudgeType0,
    )
    from ..models.get_api_evaluators_templates_response_200_item_judge_type_1 import (
        GetApiEvaluatorsTemplatesResponse200ItemJudgeType1,
    )
    from ..models.get_api_evaluators_templates_response_200_item_judge_type_2 import (
        GetApiEvaluatorsTemplatesResponse200ItemJudgeType2,
    )
    from ..models.get_api_evaluators_templates_response_200_item_judge_type_3 import (
        GetApiEvaluatorsTemplatesResponse200ItemJudgeType3,
    )
    from ..models.get_api_evaluators_templates_response_200_item_span_type_0 import (
        GetApiEvaluatorsTemplatesResponse200ItemSpanType0,
    )


T = TypeVar("T", bound="GetApiEvaluatorsTemplatesResponse200Item")


@_attrs_define
class GetApiEvaluatorsTemplatesResponse200Item:
    """
    Attributes:
        id (str):
        version (int):
        name (str):
        question (str):
        level (GetApiEvaluatorsTemplatesResponse200ItemLevel):
        use_cases (list[GetApiEvaluatorsTemplatesResponse200ItemUseCasesItem]):
        security (bool):
        search_words (list[str]):
        query (str):
        span (GetApiEvaluatorsTemplatesResponse200ItemSpanType0 | None):
        judge (GetApiEvaluatorsTemplatesResponse200ItemJudgeType0 | GetApiEvaluatorsTemplatesResponse200ItemJudgeType1 |
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType2 | GetApiEvaluatorsTemplatesResponse200ItemJudgeType3):
    """

    id: str
    version: int
    name: str
    question: str
    level: GetApiEvaluatorsTemplatesResponse200ItemLevel
    use_cases: list[GetApiEvaluatorsTemplatesResponse200ItemUseCasesItem]
    security: bool
    search_words: list[str]
    query: str
    span: GetApiEvaluatorsTemplatesResponse200ItemSpanType0 | None
    judge: (
        GetApiEvaluatorsTemplatesResponse200ItemJudgeType0
        | GetApiEvaluatorsTemplatesResponse200ItemJudgeType1
        | GetApiEvaluatorsTemplatesResponse200ItemJudgeType2
        | GetApiEvaluatorsTemplatesResponse200ItemJudgeType3
    )

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_0 import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType0,
        )
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_1 import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType1,
        )
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_2 import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType2,
        )
        from ..models.get_api_evaluators_templates_response_200_item_span_type_0 import (
            GetApiEvaluatorsTemplatesResponse200ItemSpanType0,
        )

        id = self.id

        version = self.version

        name = self.name

        question = self.question

        level = self.level.value

        use_cases = []
        for use_cases_item_data in self.use_cases:
            use_cases_item = use_cases_item_data.value
            use_cases.append(use_cases_item)

        security = self.security

        search_words = self.search_words

        query = self.query

        span: dict[str, Any] | None
        if isinstance(self.span, GetApiEvaluatorsTemplatesResponse200ItemSpanType0):
            span = self.span.to_dict()
        else:
            span = self.span

        judge: dict[str, Any]
        if isinstance(self.judge, GetApiEvaluatorsTemplatesResponse200ItemJudgeType0):
            judge = self.judge.to_dict()
        elif isinstance(self.judge, GetApiEvaluatorsTemplatesResponse200ItemJudgeType1):
            judge = self.judge.to_dict()
        elif isinstance(self.judge, GetApiEvaluatorsTemplatesResponse200ItemJudgeType2):
            judge = self.judge.to_dict()
        else:
            judge = self.judge.to_dict()

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "version": version,
                "name": name,
                "question": question,
                "level": level,
                "useCases": use_cases,
                "security": security,
                "searchWords": search_words,
                "query": query,
                "span": span,
                "judge": judge,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_0 import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType0,
        )
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_1 import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType1,
        )
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_2 import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType2,
        )
        from ..models.get_api_evaluators_templates_response_200_item_judge_type_3 import (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType3,
        )
        from ..models.get_api_evaluators_templates_response_200_item_span_type_0 import (
            GetApiEvaluatorsTemplatesResponse200ItemSpanType0,
        )

        d = dict(src_dict)
        id = d.pop("id")

        version = d.pop("version")

        name = d.pop("name")

        question = d.pop("question")

        level = GetApiEvaluatorsTemplatesResponse200ItemLevel(d.pop("level"))

        use_cases = []
        _use_cases = d.pop("useCases")
        for use_cases_item_data in _use_cases:
            use_cases_item = GetApiEvaluatorsTemplatesResponse200ItemUseCasesItem(use_cases_item_data)

            use_cases.append(use_cases_item)

        security = d.pop("security")

        search_words = cast(list[str], d.pop("searchWords"))

        query = d.pop("query")

        def _parse_span(data: object) -> GetApiEvaluatorsTemplatesResponse200ItemSpanType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                span_type_0 = GetApiEvaluatorsTemplatesResponse200ItemSpanType0.from_dict(data)

                return span_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiEvaluatorsTemplatesResponse200ItemSpanType0 | None, data)

        span = _parse_span(d.pop("span"))

        def _parse_judge(
            data: object,
        ) -> (
            GetApiEvaluatorsTemplatesResponse200ItemJudgeType0
            | GetApiEvaluatorsTemplatesResponse200ItemJudgeType1
            | GetApiEvaluatorsTemplatesResponse200ItemJudgeType2
            | GetApiEvaluatorsTemplatesResponse200ItemJudgeType3
        ):
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                judge_type_0 = GetApiEvaluatorsTemplatesResponse200ItemJudgeType0.from_dict(data)

                return judge_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                judge_type_1 = GetApiEvaluatorsTemplatesResponse200ItemJudgeType1.from_dict(data)

                return judge_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                judge_type_2 = GetApiEvaluatorsTemplatesResponse200ItemJudgeType2.from_dict(data)

                return judge_type_2
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            judge_type_3 = GetApiEvaluatorsTemplatesResponse200ItemJudgeType3.from_dict(data)

            return judge_type_3

        judge = _parse_judge(d.pop("judge"))

        get_api_evaluators_templates_response_200_item = cls(
            id=id,
            version=version,
            name=name,
            question=question,
            level=level,
            use_cases=use_cases,
            security=security,
            search_words=search_words,
            query=query,
            span=span,
            judge=judge,
        )

        return get_api_evaluators_templates_response_200_item
