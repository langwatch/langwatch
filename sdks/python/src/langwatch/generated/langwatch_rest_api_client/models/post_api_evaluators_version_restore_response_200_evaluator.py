from __future__ import annotations

import datetime
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from dateutil.parser import isoparse

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_config_type_0 import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0,
    )
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_created_by_type_0 import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0,
    )
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0 import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0,
    )
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_fields_item import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorFieldsItem,
    )
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_labels_item import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorLabelsItem,
    )
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_output_fields_item import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorOutputFieldsItem,
    )
    from ..models.post_api_evaluators_version_restore_response_200_evaluator_updated_by_type_0 import (
        PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0,
    )


T = TypeVar("T", bound="PostApiEvaluatorsVersionRestoreResponse200Evaluator")


@_attrs_define
class PostApiEvaluatorsVersionRestoreResponse200Evaluator:
    """The evaluator as it now stands, at its latest version.

    Attributes:
        id (str):
        project_id (str):
        name (str):
        slug (None | str):
        type_ (str):
        config (None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0):
        workflow_id (None | str):
        copied_from_evaluator_id (None | str):
        created_at (datetime.datetime):
        updated_at (datetime.datetime):
        fields (list[PostApiEvaluatorsVersionRestoreResponse200EvaluatorFieldsItem]):
        output_fields (list[PostApiEvaluatorsVersionRestoreResponse200EvaluatorOutputFieldsItem]):
        version (int | None): The version this response shows: the latest, unless a label or a version was asked for.
        labels (list[PostApiEvaluatorsVersionRestoreResponse200EvaluatorLabelsItem]): The deploy labels the evaluator
            carries, such as production, and the version each points at.
        created_by (None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0): The user who created the
            evaluator. Null when an API key created it, or it predates creators being recorded.
        updated_by (None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0): The user who changed the
            evaluator last. Null when an API key changed it.
        platform_url (str):
        workflow_name (str | Unset):
        workflow_icon (str | Unset):
        fail_on (list[str] | None | Unset): The answers of an LLM judge that count as a fail. Null when none are saved,
            or the evaluator is not an LLM judge.
        decision_asks (None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0 | Unset): The extra
            questions and reason codes a judge on a decision model answers next to its verdict. Null when none are saved.
    """

    id: str
    project_id: str
    name: str
    slug: None | str
    type_: str
    config: None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0
    workflow_id: None | str
    copied_from_evaluator_id: None | str
    created_at: datetime.datetime
    updated_at: datetime.datetime
    fields: list[PostApiEvaluatorsVersionRestoreResponse200EvaluatorFieldsItem]
    output_fields: list[PostApiEvaluatorsVersionRestoreResponse200EvaluatorOutputFieldsItem]
    version: int | None
    labels: list[PostApiEvaluatorsVersionRestoreResponse200EvaluatorLabelsItem]
    created_by: None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0
    updated_by: None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0
    platform_url: str
    workflow_name: str | Unset = UNSET
    workflow_icon: str | Unset = UNSET
    fail_on: list[str] | None | Unset = UNSET
    decision_asks: None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0 | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_config_type_0 import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_created_by_type_0 import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0 import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_updated_by_type_0 import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0,
        )

        id = self.id

        project_id = self.project_id

        name = self.name

        slug: None | str
        slug = self.slug

        type_ = self.type_

        config: dict[str, Any] | None
        if isinstance(self.config, PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0):
            config = self.config.to_dict()
        else:
            config = self.config

        workflow_id: None | str
        workflow_id = self.workflow_id

        copied_from_evaluator_id: None | str
        copied_from_evaluator_id = self.copied_from_evaluator_id

        created_at = self.created_at.isoformat()

        updated_at = self.updated_at.isoformat()

        fields = []
        for fields_item_data in self.fields:
            fields_item = fields_item_data.to_dict()
            fields.append(fields_item)

        output_fields = []
        for output_fields_item_data in self.output_fields:
            output_fields_item = output_fields_item_data.to_dict()
            output_fields.append(output_fields_item)

        version: int | None
        version = self.version

        labels = []
        for labels_item_data in self.labels:
            labels_item = labels_item_data.to_dict()
            labels.append(labels_item)

        created_by: dict[str, Any] | None
        if isinstance(self.created_by, PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0):
            created_by = self.created_by.to_dict()
        else:
            created_by = self.created_by

        updated_by: dict[str, Any] | None
        if isinstance(self.updated_by, PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0):
            updated_by = self.updated_by.to_dict()
        else:
            updated_by = self.updated_by

        platform_url = self.platform_url

        workflow_name = self.workflow_name

        workflow_icon = self.workflow_icon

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
        elif isinstance(self.decision_asks, PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0):
            decision_asks = self.decision_asks.to_dict()
        else:
            decision_asks = self.decision_asks

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "projectId": project_id,
                "name": name,
                "slug": slug,
                "type": type_,
                "config": config,
                "workflowId": workflow_id,
                "copiedFromEvaluatorId": copied_from_evaluator_id,
                "createdAt": created_at,
                "updatedAt": updated_at,
                "fields": fields,
                "outputFields": output_fields,
                "version": version,
                "labels": labels,
                "createdBy": created_by,
                "updatedBy": updated_by,
                "platformUrl": platform_url,
            }
        )
        if workflow_name is not UNSET:
            field_dict["workflowName"] = workflow_name
        if workflow_icon is not UNSET:
            field_dict["workflowIcon"] = workflow_icon
        if fail_on is not UNSET:
            field_dict["failOn"] = fail_on
        if decision_asks is not UNSET:
            field_dict["decisionAsks"] = decision_asks

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_config_type_0 import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_created_by_type_0 import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_decision_asks_type_0 import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_fields_item import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorFieldsItem,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_labels_item import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorLabelsItem,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_output_fields_item import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorOutputFieldsItem,
        )
        from ..models.post_api_evaluators_version_restore_response_200_evaluator_updated_by_type_0 import (
            PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0,
        )

        d = dict(src_dict)
        id = d.pop("id")

        project_id = d.pop("projectId")

        name = d.pop("name")

        def _parse_slug(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        slug = _parse_slug(d.pop("slug"))

        type_ = d.pop("type")

        def _parse_config(data: object) -> None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                config_type_0 = PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0.from_dict(data)

                return config_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorConfigType0, data)

        config = _parse_config(d.pop("config"))

        def _parse_workflow_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        workflow_id = _parse_workflow_id(d.pop("workflowId"))

        def _parse_copied_from_evaluator_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        copied_from_evaluator_id = _parse_copied_from_evaluator_id(d.pop("copiedFromEvaluatorId"))

        created_at = isoparse(d.pop("createdAt"))

        updated_at = isoparse(d.pop("updatedAt"))

        fields = []
        _fields = d.pop("fields")
        for fields_item_data in _fields:
            fields_item = PostApiEvaluatorsVersionRestoreResponse200EvaluatorFieldsItem.from_dict(fields_item_data)

            fields.append(fields_item)

        output_fields = []
        _output_fields = d.pop("outputFields")
        for output_fields_item_data in _output_fields:
            output_fields_item = PostApiEvaluatorsVersionRestoreResponse200EvaluatorOutputFieldsItem.from_dict(
                output_fields_item_data
            )

            output_fields.append(output_fields_item)

        def _parse_version(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        version = _parse_version(d.pop("version"))

        labels = []
        _labels = d.pop("labels")
        for labels_item_data in _labels:
            labels_item = PostApiEvaluatorsVersionRestoreResponse200EvaluatorLabelsItem.from_dict(labels_item_data)

            labels.append(labels_item)

        def _parse_created_by(data: object) -> None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                created_by_type_0 = PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0.from_dict(data)

                return created_by_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorCreatedByType0, data)

        created_by = _parse_created_by(d.pop("createdBy"))

        def _parse_updated_by(data: object) -> None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                updated_by_type_0 = PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0.from_dict(data)

                return updated_by_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorUpdatedByType0, data)

        updated_by = _parse_updated_by(d.pop("updatedBy"))

        platform_url = d.pop("platformUrl")

        workflow_name = d.pop("workflowName", UNSET)

        workflow_icon = d.pop("workflowIcon", UNSET)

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

        def _parse_decision_asks(
            data: object,
        ) -> None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0 | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                decision_asks_type_0 = PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0.from_dict(
                    data
                )

                return decision_asks_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiEvaluatorsVersionRestoreResponse200EvaluatorDecisionAsksType0 | Unset, data)

        decision_asks = _parse_decision_asks(d.pop("decisionAsks", UNSET))

        post_api_evaluators_version_restore_response_200_evaluator = cls(
            id=id,
            project_id=project_id,
            name=name,
            slug=slug,
            type_=type_,
            config=config,
            workflow_id=workflow_id,
            copied_from_evaluator_id=copied_from_evaluator_id,
            created_at=created_at,
            updated_at=updated_at,
            fields=fields,
            output_fields=output_fields,
            version=version,
            labels=labels,
            created_by=created_by,
            updated_by=updated_by,
            platform_url=platform_url,
            workflow_name=workflow_name,
            workflow_icon=workflow_icon,
            fail_on=fail_on,
            decision_asks=decision_asks,
        )

        return post_api_evaluators_version_restore_response_200_evaluator
