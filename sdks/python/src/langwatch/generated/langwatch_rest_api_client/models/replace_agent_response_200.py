from __future__ import annotations

import datetime
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from dateutil.parser import isoparse

from ..models.replace_agent_response_200_not_selectable_reason_type_0 import (
    ReplaceAgentResponse200NotSelectableReasonType0,
)
from ..models.replace_agent_response_200_status import ReplaceAgentResponse200Status
from ..models.replace_agent_response_200_type import ReplaceAgentResponse200Type
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.replace_agent_response_200_config_type_0 import ReplaceAgentResponse200ConfigType0
    from ..models.replace_agent_response_200_created_by_type_0 import ReplaceAgentResponse200CreatedByType0
    from ..models.replace_agent_response_200_fixture_types_item import ReplaceAgentResponse200FixtureTypesItem
    from ..models.replace_agent_response_200_instances_item import ReplaceAgentResponse200InstancesItem
    from ..models.replace_agent_response_200_labels_item import ReplaceAgentResponse200LabelsItem
    from ..models.replace_agent_response_200_owner_type_0 import ReplaceAgentResponse200OwnerType0
    from ..models.replace_agent_response_200_parameters_item import ReplaceAgentResponse200ParametersItem
    from ..models.replace_agent_response_200_updated_by_type_0 import ReplaceAgentResponse200UpdatedByType0


T = TypeVar("T", bound="ReplaceAgentResponse200")


@_attrs_define
class ReplaceAgentResponse200:
    """
    Attributes:
        id (str):
        name (str):
        type_ (ReplaceAgentResponse200Type): The kind of agent. A connected agent is registered from code by the SDK and
            cannot be created or reconfigured through this API.
        config (None | ReplaceAgentResponse200ConfigType0):
        environment (None | str): The environment a connected agent registered with, for example production or
            development. Null for every other kind.
        owner_user_id (None | str): The user a personal development agent belongs to. Only that user can run simulations
            against it. Null when the agent is shared.
        host_label (None | str): The machine a development agent registered from with a project or service key. Null
            when the agent is personal or shared.
        last_seen_at (datetime.datetime | None): When an instance of a connected agent was last connected. Null for
            every other kind.
        parameters (list[ReplaceAgentResponse200ParametersItem]): The run parameters the agent declares: a connected
            agent from its function signature, any other kind except voice from runParameters in its config. Each has a
            name, type, options, default and description. Empty when it declares none.
        owner (None | ReplaceAgentResponse200OwnerType0): The person a personal development agent belongs to. Null when
            the agent is shared or host-scoped.
        status (ReplaceAgentResponse200Status): online while at least one process running the connected agent is
            connected; offline otherwise, and always for every other kind.
        instances (list[ReplaceAgentResponse200InstancesItem]): The processes currently connected for a connected agent:
            hostname, user, pid, SDK and how many calls each has in flight. Empty for every other kind.
        selectable (bool): Whether the credential making this request can run simulations against the agent. False for a
            personal development agent that belongs to somebody else, which is listed all the same so it can be told apart
            from the other agents of the same name.
        not_selectable_reason (None | ReplaceAgentResponse200NotSelectableReasonType0): Why the agent cannot be run by
            this credential. Null when it can.
        version (int | None): The version this response shows: the latest, unless a label or a version was asked for.
            Null for connected agents, which are versioned by their code.
        labels (list[ReplaceAgentResponse200LabelsItem]): The deploy labels the agent carries, such as production, and
            the version each points at.
        created_by (None | ReplaceAgentResponse200CreatedByType0): The user who created the agent. Null when an API key
            created it, or it predates creators being recorded.
        updated_by (None | ReplaceAgentResponse200UpdatedByType0): The user who changed the agent last. Null when an API
            key changed it.
        created_at (datetime.datetime):
        updated_at (datetime.datetime):
        platform_url (str):
        fixture_types (list[ReplaceAgentResponse200FixtureTypesItem] | Unset): The fixture entity types a Scenario
            Connector declares, each with a JSON Schema whose defaults fill the fields a scenario leaves out. Empty for
            every other kind.
    """

    id: str
    name: str
    type_: ReplaceAgentResponse200Type
    config: None | ReplaceAgentResponse200ConfigType0
    environment: None | str
    owner_user_id: None | str
    host_label: None | str
    last_seen_at: datetime.datetime | None
    parameters: list[ReplaceAgentResponse200ParametersItem]
    owner: None | ReplaceAgentResponse200OwnerType0
    status: ReplaceAgentResponse200Status
    instances: list[ReplaceAgentResponse200InstancesItem]
    selectable: bool
    not_selectable_reason: None | ReplaceAgentResponse200NotSelectableReasonType0
    version: int | None
    labels: list[ReplaceAgentResponse200LabelsItem]
    created_by: None | ReplaceAgentResponse200CreatedByType0
    updated_by: None | ReplaceAgentResponse200UpdatedByType0
    created_at: datetime.datetime
    updated_at: datetime.datetime
    platform_url: str
    fixture_types: list[ReplaceAgentResponse200FixtureTypesItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        from ..models.replace_agent_response_200_config_type_0 import ReplaceAgentResponse200ConfigType0
        from ..models.replace_agent_response_200_created_by_type_0 import ReplaceAgentResponse200CreatedByType0
        from ..models.replace_agent_response_200_owner_type_0 import ReplaceAgentResponse200OwnerType0
        from ..models.replace_agent_response_200_updated_by_type_0 import ReplaceAgentResponse200UpdatedByType0

        id = self.id

        name = self.name

        type_ = self.type_.value

        config: dict[str, Any] | None
        if isinstance(self.config, ReplaceAgentResponse200ConfigType0):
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
        if isinstance(self.owner, ReplaceAgentResponse200OwnerType0):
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
        if isinstance(self.not_selectable_reason, ReplaceAgentResponse200NotSelectableReasonType0):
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
        if isinstance(self.created_by, ReplaceAgentResponse200CreatedByType0):
            created_by = self.created_by.to_dict()
        else:
            created_by = self.created_by

        updated_by: dict[str, Any] | None
        if isinstance(self.updated_by, ReplaceAgentResponse200UpdatedByType0):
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
        from ..models.replace_agent_response_200_config_type_0 import ReplaceAgentResponse200ConfigType0
        from ..models.replace_agent_response_200_created_by_type_0 import ReplaceAgentResponse200CreatedByType0
        from ..models.replace_agent_response_200_fixture_types_item import ReplaceAgentResponse200FixtureTypesItem
        from ..models.replace_agent_response_200_instances_item import ReplaceAgentResponse200InstancesItem
        from ..models.replace_agent_response_200_labels_item import ReplaceAgentResponse200LabelsItem
        from ..models.replace_agent_response_200_owner_type_0 import ReplaceAgentResponse200OwnerType0
        from ..models.replace_agent_response_200_parameters_item import ReplaceAgentResponse200ParametersItem
        from ..models.replace_agent_response_200_updated_by_type_0 import ReplaceAgentResponse200UpdatedByType0

        d = dict(src_dict)
        id = d.pop("id")

        name = d.pop("name")

        type_ = ReplaceAgentResponse200Type(d.pop("type"))

        def _parse_config(data: object) -> None | ReplaceAgentResponse200ConfigType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                config_type_0 = ReplaceAgentResponse200ConfigType0.from_dict(data)

                return config_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | ReplaceAgentResponse200ConfigType0, data)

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
            parameters_item = ReplaceAgentResponse200ParametersItem.from_dict(parameters_item_data)

            parameters.append(parameters_item)

        def _parse_owner(data: object) -> None | ReplaceAgentResponse200OwnerType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                owner_type_0 = ReplaceAgentResponse200OwnerType0.from_dict(data)

                return owner_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | ReplaceAgentResponse200OwnerType0, data)

        owner = _parse_owner(d.pop("owner"))

        status = ReplaceAgentResponse200Status(d.pop("status"))

        instances = []
        _instances = d.pop("instances")
        for instances_item_data in _instances:
            instances_item = ReplaceAgentResponse200InstancesItem.from_dict(instances_item_data)

            instances.append(instances_item)

        selectable = d.pop("selectable")

        def _parse_not_selectable_reason(data: object) -> None | ReplaceAgentResponse200NotSelectableReasonType0:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                not_selectable_reason_type_0 = ReplaceAgentResponse200NotSelectableReasonType0(data)

                return not_selectable_reason_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | ReplaceAgentResponse200NotSelectableReasonType0, data)

        not_selectable_reason = _parse_not_selectable_reason(d.pop("notSelectableReason"))

        def _parse_version(data: object) -> int | None:
            if data is None:
                return data
            return cast(int | None, data)

        version = _parse_version(d.pop("version"))

        labels = []
        _labels = d.pop("labels")
        for labels_item_data in _labels:
            labels_item = ReplaceAgentResponse200LabelsItem.from_dict(labels_item_data)

            labels.append(labels_item)

        def _parse_created_by(data: object) -> None | ReplaceAgentResponse200CreatedByType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                created_by_type_0 = ReplaceAgentResponse200CreatedByType0.from_dict(data)

                return created_by_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | ReplaceAgentResponse200CreatedByType0, data)

        created_by = _parse_created_by(d.pop("createdBy"))

        def _parse_updated_by(data: object) -> None | ReplaceAgentResponse200UpdatedByType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                updated_by_type_0 = ReplaceAgentResponse200UpdatedByType0.from_dict(data)

                return updated_by_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | ReplaceAgentResponse200UpdatedByType0, data)

        updated_by = _parse_updated_by(d.pop("updatedBy"))

        created_at = isoparse(d.pop("createdAt"))

        updated_at = isoparse(d.pop("updatedAt"))

        platform_url = d.pop("platformUrl")

        _fixture_types = d.pop("fixtureTypes", UNSET)
        fixture_types: list[ReplaceAgentResponse200FixtureTypesItem] | Unset = UNSET
        if _fixture_types is not UNSET:
            fixture_types = []
            for fixture_types_item_data in _fixture_types:
                fixture_types_item = ReplaceAgentResponse200FixtureTypesItem.from_dict(fixture_types_item_data)

                fixture_types.append(fixture_types_item)

        replace_agent_response_200 = cls(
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

        return replace_agent_response_200
