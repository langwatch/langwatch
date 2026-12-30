from __future__ import annotations

import datetime
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from dateutil.parser import isoparse

from ..models.get_api_evaluators_versions_response_200_data_item_author_kind_type_0 import (
    GetApiEvaluatorsVersionsResponse200DataItemAuthorKindType0,
)
from ..models.get_api_evaluators_versions_response_200_data_item_type import (
    GetApiEvaluatorsVersionsResponse200DataItemType,
)
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.get_api_evaluators_versions_response_200_data_item_author_type_0 import (
        GetApiEvaluatorsVersionsResponse200DataItemAuthorType0,
    )
    from ..models.get_api_evaluators_versions_response_200_data_item_config import (
        GetApiEvaluatorsVersionsResponse200DataItemConfig,
    )


T = TypeVar("T", bound="GetApiEvaluatorsVersionsResponse200DataItem")


@_attrs_define
class GetApiEvaluatorsVersionsResponse200DataItem:
    """
    Attributes:
        id (str):
        evaluator_id (str):
        project_id (str):
        version (int):
        name (str):
        type_ (GetApiEvaluatorsVersionsResponse200DataItemType):
        config (GetApiEvaluatorsVersionsResponse200DataItemConfig):
        workflow_id (None | str):
        commit_message (None | str):
        author_id (None | str):
        author_kind (GetApiEvaluatorsVersionsResponse200DataItemAuthorKindType0 | None):
        author (GetApiEvaluatorsVersionsResponse200DataItemAuthorType0 | None):
        created_at (datetime.datetime):
        labels (list[str]):
        workflow_version_id (None | str | Unset):
    """

    id: str
    evaluator_id: str
    project_id: str
    version: int
    name: str
    type_: GetApiEvaluatorsVersionsResponse200DataItemType
    config: GetApiEvaluatorsVersionsResponse200DataItemConfig
    workflow_id: None | str
    commit_message: None | str
    author_id: None | str
    author_kind: GetApiEvaluatorsVersionsResponse200DataItemAuthorKindType0 | None
    author: GetApiEvaluatorsVersionsResponse200DataItemAuthorType0 | None
    created_at: datetime.datetime
    labels: list[str]
    workflow_version_id: None | str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.get_api_evaluators_versions_response_200_data_item_author_type_0 import (
            GetApiEvaluatorsVersionsResponse200DataItemAuthorType0,
        )

        id = self.id

        evaluator_id = self.evaluator_id

        project_id = self.project_id

        version = self.version

        name = self.name

        type_ = self.type_.value

        config = self.config.to_dict()

        workflow_id: None | str
        workflow_id = self.workflow_id

        commit_message: None | str
        commit_message = self.commit_message

        author_id: None | str
        author_id = self.author_id

        author_kind: None | str
        if isinstance(self.author_kind, GetApiEvaluatorsVersionsResponse200DataItemAuthorKindType0):
            author_kind = self.author_kind.value
        else:
            author_kind = self.author_kind

        author: dict[str, Any] | None
        if isinstance(self.author, GetApiEvaluatorsVersionsResponse200DataItemAuthorType0):
            author = self.author.to_dict()
        else:
            author = self.author

        created_at = self.created_at.isoformat()

        labels = self.labels

        workflow_version_id: None | str | Unset
        if isinstance(self.workflow_version_id, Unset):
            workflow_version_id = UNSET
        else:
            workflow_version_id = self.workflow_version_id

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "evaluatorId": evaluator_id,
                "projectId": project_id,
                "version": version,
                "name": name,
                "type": type_,
                "config": config,
                "workflowId": workflow_id,
                "commitMessage": commit_message,
                "authorId": author_id,
                "authorKind": author_kind,
                "author": author,
                "createdAt": created_at,
                "labels": labels,
            }
        )
        if workflow_version_id is not UNSET:
            field_dict["workflowVersionId"] = workflow_version_id

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.get_api_evaluators_versions_response_200_data_item_author_type_0 import (
            GetApiEvaluatorsVersionsResponse200DataItemAuthorType0,
        )
        from ..models.get_api_evaluators_versions_response_200_data_item_config import (
            GetApiEvaluatorsVersionsResponse200DataItemConfig,
        )

        d = dict(src_dict)
        id = d.pop("id")

        evaluator_id = d.pop("evaluatorId")

        project_id = d.pop("projectId")

        version = d.pop("version")

        name = d.pop("name")

        type_ = GetApiEvaluatorsVersionsResponse200DataItemType(d.pop("type"))

        config = GetApiEvaluatorsVersionsResponse200DataItemConfig.from_dict(d.pop("config"))

        def _parse_workflow_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        workflow_id = _parse_workflow_id(d.pop("workflowId"))

        def _parse_commit_message(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        commit_message = _parse_commit_message(d.pop("commitMessage"))

        def _parse_author_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        author_id = _parse_author_id(d.pop("authorId"))

        def _parse_author_kind(data: object) -> GetApiEvaluatorsVersionsResponse200DataItemAuthorKindType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                author_kind_type_0 = GetApiEvaluatorsVersionsResponse200DataItemAuthorKindType0(data)

                return author_kind_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiEvaluatorsVersionsResponse200DataItemAuthorKindType0 | None, data)

        author_kind = _parse_author_kind(d.pop("authorKind"))

        def _parse_author(data: object) -> GetApiEvaluatorsVersionsResponse200DataItemAuthorType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                author_type_0 = GetApiEvaluatorsVersionsResponse200DataItemAuthorType0.from_dict(data)

                return author_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(GetApiEvaluatorsVersionsResponse200DataItemAuthorType0 | None, data)

        author = _parse_author(d.pop("author"))

        created_at = isoparse(d.pop("createdAt"))

        labels = cast(list[str], d.pop("labels"))

        def _parse_workflow_version_id(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        workflow_version_id = _parse_workflow_version_id(d.pop("workflowVersionId", UNSET))

        get_api_evaluators_versions_response_200_data_item = cls(
            id=id,
            evaluator_id=evaluator_id,
            project_id=project_id,
            version=version,
            name=name,
            type_=type_,
            config=config,
            workflow_id=workflow_id,
            commit_message=commit_message,
            author_id=author_id,
            author_kind=author_kind,
            author=author,
            created_at=created_at,
            labels=labels,
            workflow_version_id=workflow_version_id,
        )

        return get_api_evaluators_versions_response_200_data_item
