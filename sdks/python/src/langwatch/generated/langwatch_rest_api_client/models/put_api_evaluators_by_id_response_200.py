from __future__ import annotations

import datetime
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from dateutil.parser import isoparse

from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.put_api_evaluators_by_id_response_200_config_type_0 import PutApiEvaluatorsByIdResponse200ConfigType0
    from ..models.put_api_evaluators_by_id_response_200_created_by_type_0 import (
        PutApiEvaluatorsByIdResponse200CreatedByType0,
    )
    from ..models.put_api_evaluators_by_id_response_200_fields_item import PutApiEvaluatorsByIdResponse200FieldsItem
    from ..models.put_api_evaluators_by_id_response_200_labels_item import PutApiEvaluatorsByIdResponse200LabelsItem
    from ..models.put_api_evaluators_by_id_response_200_output_fields_item import (
        PutApiEvaluatorsByIdResponse200OutputFieldsItem,
    )
    from ..models.put_api_evaluators_by_id_response_200_updated_by_type_0 import (
        PutApiEvaluatorsByIdResponse200UpdatedByType0,
    )


T = TypeVar("T", bound="PutApiEvaluatorsByIdResponse200")


@_attrs_define
class PutApiEvaluatorsByIdResponse200:
    """
    Attributes:
        id (str):
        project_id (str):
        name (str):
        slug (None | str):
        type_ (str):
        config (None | PutApiEvaluatorsByIdResponse200ConfigType0):
        workflow_id (None | str):
        copied_from_evaluator_id (None | str):
        created_at (datetime.datetime):
        updated_at (datetime.datetime):
        fields (list[PutApiEvaluatorsByIdResponse200FieldsItem]):
        output_fields (list[PutApiEvaluatorsByIdResponse200OutputFieldsItem]):
        fail_on (list[str] | None): The answers of an LLM judge that count as a fail. Null when none are saved, or the
            evaluator is not an LLM judge.
        version (int | None): The version this response shows: the latest, unless a label or a version was asked for.
        labels (list[PutApiEvaluatorsByIdResponse200LabelsItem]): The deploy labels the evaluator carries, such as
            production, and the version each points at.
        created_by (None | PutApiEvaluatorsByIdResponse200CreatedByType0): The user who created the evaluator. Null when
            an API key created it, or it predates creators being recorded.
        updated_by (None | PutApiEvaluatorsByIdResponse200UpdatedByType0): The user who changed the evaluator last. Null
            when an API key changed it.
        platform_url (str):
        workflow_name (str | Unset):
        workflow_icon (str | Unset):
    """

    id: str
    project_id: str
    name: str
    slug: None | str
    type_: str
    config: None | PutApiEvaluatorsByIdResponse200ConfigType0
    workflow_id: None | str
    copied_from_evaluator_id: None | str
    created_at: datetime.datetime
    updated_at: datetime.datetime
    fields: list[PutApiEvaluatorsByIdResponse200FieldsItem]
    output_fields: list[PutApiEvaluatorsByIdResponse200OutputFieldsItem]
    fail_on: list[str] | None
    version: int | None
    labels: list[PutApiEvaluatorsByIdResponse200LabelsItem]
    created_by: None | PutApiEvaluatorsByIdResponse200CreatedByType0
    updated_by: None | PutApiEvaluatorsByIdResponse200UpdatedByType0
    platform_url: str
    workflow_name: str | Unset = UNSET
    workflow_icon: str | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.put_api_evaluators_by_id_response_200_config_type_0 import (
            PutApiEvaluatorsByIdResponse200ConfigType0,
        )
        from ..models.put_api_evaluators_by_id_response_200_created_by_type_0 import (
            PutApiEvaluatorsByIdResponse200CreatedByType0,
        )
        from ..models.put_api_evaluators_by_id_response_200_updated_by_type_0 import (
            PutApiEvaluatorsByIdResponse200UpdatedByType0,
        )

        id = self.id

        project_id = self.project_id

        name = self.name

        slug: None | str
        slug = self.slug

        type_ = self.type_

        config: dict[str, Any] | None
        if isinstance(self.config, PutApiEvaluatorsByIdResponse200ConfigType0):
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

        fail_on: list[str] | None
        if isinstance(self.fail_on, list):
            fail_on = self.fail_on

        else:
            fail_on = self.fail_on

        version: int | None
        version = self.version

        labels = []
        for labels_item_data in self.labels:
            labels_item = labels_item_data.to_dict()
            labels.append(labels_item)

        created_by: dict[str, Any] | None
        if isinstance(self.created_by, PutApiEvaluatorsByIdResponse200CreatedByType0):
            created_by = self.created_by.to_dict()
        else:
            created_by = self.created_by

        updated_by: dict[str, Any] | None
        if isinstance(self.updated_by, PutApiEvaluatorsByIdResponse200UpdatedByType0):
            updated_by = self.updated_by.to_dict()
        else:
            updated_by = self.updated_by

        platform_url = self.platform_url

        workflow_name = self.workflow_name

        workflow_icon = self.workflow_icon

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
                "failOn": fail_on,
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

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.put_api_evaluators_by_id_response_200_config_type_0 import (
            PutApiEvaluatorsByIdResponse200ConfigType0,
        )
        from ..models.put_api_evaluators_by_id_response_200_created_by_type_0 import (
            PutApiEvaluatorsByIdResponse200CreatedByType0,
        )
        from ..models.put_api_evaluators_by_id_response_200_fields_item import PutApiEvaluatorsByIdResponse200FieldsItem
        from ..models.put_api_evaluators_by_id_response_200_labels_item import PutApiEvaluatorsByIdResponse200LabelsItem
        from ..models.put_api_evaluators_by_id_response_200_output_fields_item import (
            PutApiEvaluatorsByIdResponse200OutputFieldsItem,
        )
        from ..models.put_api_evaluators_by_id_response_200_updated_by_type_0 import (
            PutApiEvaluatorsByIdResponse200UpdatedByType0,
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

        def _parse_config(data: object) -> None | PutApiEvaluatorsByIdResponse200ConfigType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                config_type_0 = PutApiEvaluatorsByIdResponse200ConfigType0.from_dict(data)

                return config_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PutApiEvaluatorsByIdResponse200ConfigType0, data)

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
            fields_item = PutApiEvaluatorsByIdResponse200FieldsItem.from_dict(fields_item_data)

            fields.append(fields_item)

        output_fields = []
        _output_fields = d.pop("outputFields")
        for output_fields_item_data in _output_fields:
            output_fields_item = PutApiEvaluatorsByIdResponse200OutputFieldsItem.from_dict(output_fields_item_data)

            output_fields.append(output_fields_item)

        def _parse_fail_on(data: object) -> list[str] | None:
            if data is None:
                return data
            try:
                if not isinstance(data, list):
                    raise TypeError()
                fail_on_type_0 = cast(list[str], data)

                return fail_on_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(list[str] | None, data)

        fail_on = _parse_fail_on(d.pop("failOn"))

        def _parse_version(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        version = _parse_version(d.pop("version"))

        labels = []
        _labels = d.pop("labels")
        for labels_item_data in _labels:
            labels_item = PutApiEvaluatorsByIdResponse200LabelsItem.from_dict(labels_item_data)

            labels.append(labels_item)

        def _parse_created_by(data: object) -> None | PutApiEvaluatorsByIdResponse200CreatedByType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                created_by_type_0 = PutApiEvaluatorsByIdResponse200CreatedByType0.from_dict(data)

                return created_by_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PutApiEvaluatorsByIdResponse200CreatedByType0, data)

        created_by = _parse_created_by(d.pop("createdBy"))

        def _parse_updated_by(data: object) -> None | PutApiEvaluatorsByIdResponse200UpdatedByType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                updated_by_type_0 = PutApiEvaluatorsByIdResponse200UpdatedByType0.from_dict(data)

                return updated_by_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PutApiEvaluatorsByIdResponse200UpdatedByType0, data)

        updated_by = _parse_updated_by(d.pop("updatedBy"))

        platform_url = d.pop("platformUrl")

        workflow_name = d.pop("workflowName", UNSET)

        workflow_icon = d.pop("workflowIcon", UNSET)

        put_api_evaluators_by_id_response_200 = cls(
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
            fail_on=fail_on,
            version=version,
            labels=labels,
            created_by=created_by,
            updated_by=updated_by,
            platform_url=platform_url,
            workflow_name=workflow_name,
            workflow_icon=workflow_icon,
        )

        return put_api_evaluators_by_id_response_200
