from __future__ import annotations

import datetime
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from dateutil.parser import isoparse

from ..models.create_agent_response_201_not_selectable_reason_type_0 import (
    CreateAgentResponse201NotSelectableReasonType0,
)
from ..models.create_agent_response_201_status import CreateAgentResponse201Status
from ..models.create_agent_response_201_type import CreateAgentResponse201Type
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.create_agent_response_201_config_type_0 import CreateAgentResponse201ConfigType0
    from ..models.create_agent_response_201_created_by_type_0 import CreateAgentResponse201CreatedByType0
    from ..models.create_agent_response_201_fixture_types_item import CreateAgentResponse201FixtureTypesItem
    from ..models.create_agent_response_201_instances_item import CreateAgentResponse201InstancesItem
    from ..models.create_agent_response_201_labels_item import CreateAgentResponse201LabelsItem
    from ..models.create_agent_response_201_owner_type_0 import CreateAgentResponse201OwnerType0
    from ..models.create_agent_response_201_parameters_item import CreateAgentResponse201ParametersItem
    from ..models.create_agent_response_201_updated_by_type_0 import CreateAgentResponse201UpdatedByType0


T = TypeVar("T", bound="CreateAgentResponse201")


@_attrs_define
class CreateAgentResponse201:
    """
    Attributes:
        id (str):
        name (str):
        type_ (CreateAgentResponse201Type): The kind of agent. A connected agent is registered from code by the SDK and
            cannot be created or reconfigured through this API.
        config (CreateAgentResponse201ConfigType0 | None):
        environment (None | str): The environment a connected agent registered with, for example production or
            development. Null for every other kind.
        owner_user_id (None | str): The user a personal development agent belongs to. Only that user can run simulations
            against it. Null when the agent is shared.
        host_label (None | str): The machine a development agent registered from with a project or service key. Null
            when the agent is personal or shared.
        last_seen_at (datetime.datetime | None): When an instance of a connected agent was last connected. Null for
            every other kind.
        parameters (list[CreateAgentResponse201ParametersItem]): The run parameters the agent declares: a connected
            agent from its function signature, any other kind except voice from runParameters in its config. Each has a
            name, type, options, default and description. Empty when it declares none.
        owner (CreateAgentResponse201OwnerType0 | None): The person a personal development agent belongs to. Null when
            the agent is shared or host-scoped.
        status (CreateAgentResponse201Status): online while at least one process running the connected agent is
            connected; offline otherwise, and always for every other kind.
        instances (list[CreateAgentResponse201InstancesItem]): The processes currently connected for a connected agent:
            hostname, user, pid, SDK and how many calls each has in flight. Empty for every other kind.
        selectable (bool): Whether the credential making this request can run simulations against the agent. False for a
            personal development agent that belongs to somebody else, which is listed all the same so it can be told apart
            from the other agents of the same name.
        not_selectable_reason (CreateAgentResponse201NotSelectableReasonType0 | None): Why the agent cannot be run by
            this credential. Null when it can.
        version (int | None): The version this response shows: the latest, unless a label or a version was asked for.
            Null for connected agents, which are versioned by their code.
        labels (list[CreateAgentResponse201LabelsItem]): The deploy labels the agent carries, such as production, and
            the version each points at.
        created_by (CreateAgentResponse201CreatedByType0 | None): The user who created the agent. Null when an API key
            created it, or it predates creators being recorded.
        updated_by (CreateAgentResponse201UpdatedByType0 | None): The user who changed the agent last. Null when an API
            key changed it.
        created_at (datetime.datetime):
        updated_at (datetime.datetime):
        platform_url (str):
        fixture_types (list[CreateAgentResponse201FixtureTypesItem] | Unset): The fixture entity types a Scenario
            Connector declares, each with a JSON Schema whose defaults fill the fields a scenario leaves out. Empty for
            every other kind.
    """

    id: str
    name: str
    type_: CreateAgentResponse201Type
    config: CreateAgentResponse201ConfigType0 | None
    environment: None | str
    owner_user_id: None | str
    host_label: None | str
    last_seen_at: datetime.datetime | None
    parameters: list[CreateAgentResponse201ParametersItem]
    owner: CreateAgentResponse201OwnerType0 | None
    status: CreateAgentResponse201Status
    instances: list[CreateAgentResponse201InstancesItem]
    selectable: bool
    not_selectable_reason: CreateAgentResponse201NotSelectableReasonType0 | None
    version: int | None
    labels: list[CreateAgentResponse201LabelsItem]
    created_by: CreateAgentResponse201CreatedByType0 | None
    updated_by: CreateAgentResponse201UpdatedByType0 | None
    created_at: datetime.datetime
    updated_at: datetime.datetime
    platform_url: str
    fixture_types: list[CreateAgentResponse201FixtureTypesItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.create_agent_response_201_config_type_0 import CreateAgentResponse201ConfigType0
        from ..models.create_agent_response_201_created_by_type_0 import CreateAgentResponse201CreatedByType0
        from ..models.create_agent_response_201_owner_type_0 import CreateAgentResponse201OwnerType0
        from ..models.create_agent_response_201_updated_by_type_0 import CreateAgentResponse201UpdatedByType0

        id = self.id

        name = self.name

        type_ = self.type_.value

        config: dict[str, Any] | None
        if isinstance(self.config, CreateAgentResponse201ConfigType0):
            config = self.config.to_dict()
        else:
            config = self.config

        environment: None | str
        environment = self.environment

        owner_user_id: None | str
        owner_user_id = self.owner_user_id

        host_label: None | str
        host_label = self.host_label

        last_seen_at: None | str
        if isinstance(self.last_seen_at, datetime.datetime):
            last_seen_at = self.last_seen_at.isoformat()
        else:
            last_seen_at = self.last_seen_at

        parameters = []
        for parameters_item_data in self.parameters:
            parameters_item = parameters_item_data.to_dict()
            parameters.append(parameters_item)

        owner: dict[str, Any] | None
        if isinstance(self.owner, CreateAgentResponse201OwnerType0):
            owner = self.owner.to_dict()
        else:
            owner = self.owner

        status = self.status.value

        instances = []
        for instances_item_data in self.instances:
            instances_item = instances_item_data.to_dict()
            instances.append(instances_item)

        selectable = self.selectable

        not_selectable_reason: None | str
        if isinstance(self.not_selectable_reason, CreateAgentResponse201NotSelectableReasonType0):
            not_selectable_reason = self.not_selectable_reason.value
        else:
            not_selectable_reason = self.not_selectable_reason

        version: int | None
        version = self.version

        labels = []
        for labels_item_data in self.labels:
            labels_item = labels_item_data.to_dict()
            labels.append(labels_item)

        created_by: dict[str, Any] | None
        if isinstance(self.created_by, CreateAgentResponse201CreatedByType0):
            created_by = self.created_by.to_dict()
        else:
            created_by = self.created_by

        updated_by: dict[str, Any] | None
        if isinstance(self.updated_by, CreateAgentResponse201UpdatedByType0):
            updated_by = self.updated_by.to_dict()
        else:
            updated_by = self.updated_by

        created_at = self.created_at.isoformat()

        updated_at = self.updated_at.isoformat()

        platform_url = self.platform_url

        fixture_types: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.fixture_types, Unset):
            fixture_types = []
            for fixture_types_item_data in self.fixture_types:
                fixture_types_item = fixture_types_item_data.to_dict()
                fixture_types.append(fixture_types_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "name": name,
                "type": type_,
                "config": config,
                "environment": environment,
                "ownerUserId": owner_user_id,
                "hostLabel": host_label,
                "lastSeenAt": last_seen_at,
                "parameters": parameters,
                "owner": owner,
                "status": status,
                "instances": instances,
                "selectable": selectable,
                "notSelectableReason": not_selectable_reason,
                "version": version,
                "labels": labels,
                "createdBy": created_by,
                "updatedBy": updated_by,
                "createdAt": created_at,
                "updatedAt": updated_at,
                "platformUrl": platform_url,
            }
        )
        if fixture_types is not UNSET:
            field_dict["fixtureTypes"] = fixture_types

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.create_agent_response_201_config_type_0 import CreateAgentResponse201ConfigType0
        from ..models.create_agent_response_201_created_by_type_0 import CreateAgentResponse201CreatedByType0
        from ..models.create_agent_response_201_fixture_types_item import CreateAgentResponse201FixtureTypesItem
        from ..models.create_agent_response_201_instances_item import CreateAgentResponse201InstancesItem
        from ..models.create_agent_response_201_labels_item import CreateAgentResponse201LabelsItem
        from ..models.create_agent_response_201_owner_type_0 import CreateAgentResponse201OwnerType0
        from ..models.create_agent_response_201_parameters_item import CreateAgentResponse201ParametersItem
        from ..models.create_agent_response_201_updated_by_type_0 import CreateAgentResponse201UpdatedByType0

        d = dict(src_dict)
        id = d.pop("id")

        name = d.pop("name")

        type_ = CreateAgentResponse201Type(d.pop("type"))

        def _parse_config(data: object) -> CreateAgentResponse201ConfigType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                config_type_0 = CreateAgentResponse201ConfigType0.from_dict(data)

                return config_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(CreateAgentResponse201ConfigType0 | None, data)

        config = _parse_config(d.pop("config"))

        def _parse_environment(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        environment = _parse_environment(d.pop("environment"))

        def _parse_owner_user_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        owner_user_id = _parse_owner_user_id(d.pop("ownerUserId"))

        def _parse_host_label(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        host_label = _parse_host_label(d.pop("hostLabel"))

        def _parse_last_seen_at(data: object) -> datetime.datetime | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                last_seen_at_type_0 = isoparse(data)

                return last_seen_at_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(datetime.datetime | None, data)

        last_seen_at = _parse_last_seen_at(d.pop("lastSeenAt"))

        parameters = []
        _parameters = d.pop("parameters")
        for parameters_item_data in _parameters:
            parameters_item = CreateAgentResponse201ParametersItem.from_dict(parameters_item_data)

            parameters.append(parameters_item)

        def _parse_owner(data: object) -> CreateAgentResponse201OwnerType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                owner_type_0 = CreateAgentResponse201OwnerType0.from_dict(data)

                return owner_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(CreateAgentResponse201OwnerType0 | None, data)

        owner = _parse_owner(d.pop("owner"))

        status = CreateAgentResponse201Status(d.pop("status"))

        instances = []
        _instances = d.pop("instances")
        for instances_item_data in _instances:
            instances_item = CreateAgentResponse201InstancesItem.from_dict(instances_item_data)

            instances.append(instances_item)

        selectable = d.pop("selectable")

        def _parse_not_selectable_reason(data: object) -> CreateAgentResponse201NotSelectableReasonType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                not_selectable_reason_type_0 = CreateAgentResponse201NotSelectableReasonType0(data)

                return not_selectable_reason_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(CreateAgentResponse201NotSelectableReasonType0 | None, data)

        not_selectable_reason = _parse_not_selectable_reason(d.pop("notSelectableReason"))

        def _parse_version(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        version = _parse_version(d.pop("version"))

        labels = []
        _labels = d.pop("labels")
        for labels_item_data in _labels:
            labels_item = CreateAgentResponse201LabelsItem.from_dict(labels_item_data)

            labels.append(labels_item)

        def _parse_created_by(data: object) -> CreateAgentResponse201CreatedByType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                created_by_type_0 = CreateAgentResponse201CreatedByType0.from_dict(data)

                return created_by_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(CreateAgentResponse201CreatedByType0 | None, data)

        created_by = _parse_created_by(d.pop("createdBy"))

        def _parse_updated_by(data: object) -> CreateAgentResponse201UpdatedByType0 | None:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                updated_by_type_0 = CreateAgentResponse201UpdatedByType0.from_dict(data)

                return updated_by_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(CreateAgentResponse201UpdatedByType0 | None, data)

        updated_by = _parse_updated_by(d.pop("updatedBy"))

        created_at = isoparse(d.pop("createdAt"))

        updated_at = isoparse(d.pop("updatedAt"))

        platform_url = d.pop("platformUrl")

        _fixture_types = d.pop("fixtureTypes", UNSET)
        fixture_types: list[CreateAgentResponse201FixtureTypesItem] | Unset = UNSET
        if _fixture_types is not UNSET:
            fixture_types = []
            for fixture_types_item_data in _fixture_types:
                fixture_types_item = CreateAgentResponse201FixtureTypesItem.from_dict(fixture_types_item_data)

                fixture_types.append(fixture_types_item)

        create_agent_response_201 = cls(
            id=id,
            name=name,
            type_=type_,
            config=config,
            environment=environment,
            owner_user_id=owner_user_id,
            host_label=host_label,
            last_seen_at=last_seen_at,
            parameters=parameters,
            owner=owner,
            status=status,
            instances=instances,
            selectable=selectable,
            not_selectable_reason=not_selectable_reason,
            version=version,
            labels=labels,
            created_by=created_by,
            updated_by=updated_by,
            created_at=created_at,
            updated_at=updated_at,
            platform_url=platform_url,
            fixture_types=fixture_types,
        )

        return create_agent_response_201
