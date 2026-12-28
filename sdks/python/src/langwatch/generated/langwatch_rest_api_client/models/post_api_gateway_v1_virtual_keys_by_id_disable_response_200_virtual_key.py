from __future__ import annotations

import datetime
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define
from dateutil.parser import isoparse

from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_purpose import (
    PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyPurpose,
)
from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_routing_mode import (
    PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyRoutingMode,
)
from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_status import (
    PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyStatus,
)

if TYPE_CHECKING:
    from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_metadata import (
        PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyMetadata,
    )
    from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_provider_credential_type_0 import (
        PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0,
    )
    from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_scopes_item import (
        PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyScopesItem,
    )


T = TypeVar("T", bound="PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKey")


@_attrs_define
class PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKey:
    """
    Attributes:
        id (str):
        organization_id (str):
        name (str):
        description (None | str):
        status (PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyStatus):
        purpose (PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyPurpose):
        display_prefix (str):
        principal_user_id (None | str):
        trace_project_id (None | str): The project this key's traces and costs land in. Not a scope: it grants no access
            to the key. Null only on a key created before this was stored.
        trace_project_archived (bool): True when the project in trace_project_id has been deleted. The key goes on
            sending its traces there.
        external_id (None | str):
        metadata (PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyMetadata):
        scopes (list[PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyScopesItem]):
        routing_policy_id (None | str):
        routing_mode (PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyRoutingMode):
        config (Any):
        provider_credential (None | PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0):
        revision (str):
        created_at (datetime.datetime):
        updated_at (datetime.datetime):
        last_used_at (datetime.datetime | None):
        revoked_at (datetime.datetime | None):
        expires_at (datetime.datetime | None): When the key stops serving, or null for a key that never expires. status
            stays active past the date on purpose.
    """

    id: str
    organization_id: str
    name: str
    description: None | str
    status: PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyStatus
    purpose: PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyPurpose
    display_prefix: str
    principal_user_id: None | str
    trace_project_id: None | str
    trace_project_archived: bool
    external_id: None | str
    metadata: PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyMetadata
    scopes: list[PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyScopesItem]
    routing_policy_id: None | str
    routing_mode: PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyRoutingMode
    config: Any
    provider_credential: None | PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0
    revision: str
    created_at: datetime.datetime
    updated_at: datetime.datetime
    last_used_at: datetime.datetime | None
    revoked_at: datetime.datetime | None
    expires_at: datetime.datetime | None

    def to_dict(self) -> dict[str, Any]:
        from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_provider_credential_type_0 import (
            PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0,
        )

        id = self.id

        organization_id = self.organization_id

        name = self.name

        description: None | str
        description = self.description

        status = self.status.value

        purpose = self.purpose.value

        display_prefix = self.display_prefix

        principal_user_id: None | str
        principal_user_id = self.principal_user_id

        trace_project_id: None | str
        trace_project_id = self.trace_project_id

        trace_project_archived = self.trace_project_archived

        external_id: None | str
        external_id = self.external_id

        metadata = self.metadata.to_dict()

        scopes = []
        for scopes_item_data in self.scopes:
            scopes_item = scopes_item_data.to_dict()
            scopes.append(scopes_item)

        routing_policy_id: None | str
        routing_policy_id = self.routing_policy_id

        routing_mode = self.routing_mode.value

        config = self.config

        provider_credential: dict[str, Any] | None
        if isinstance(
            self.provider_credential, PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0
        ):
            provider_credential = self.provider_credential.to_dict()
        else:
            provider_credential = self.provider_credential

        revision = self.revision

        created_at = self.created_at.isoformat()

        updated_at = self.updated_at.isoformat()

        last_used_at: None | str
        if isinstance(self.last_used_at, datetime.datetime):
            last_used_at = self.last_used_at.isoformat()
        else:
            last_used_at = self.last_used_at

        revoked_at: None | str
        if isinstance(self.revoked_at, datetime.datetime):
            revoked_at = self.revoked_at.isoformat()
        else:
            revoked_at = self.revoked_at

        expires_at: None | str
        if isinstance(self.expires_at, datetime.datetime):
            expires_at = self.expires_at.isoformat()
        else:
            expires_at = self.expires_at

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "organization_id": organization_id,
                "name": name,
                "description": description,
                "status": status,
                "purpose": purpose,
                "display_prefix": display_prefix,
                "principal_user_id": principal_user_id,
                "trace_project_id": trace_project_id,
                "trace_project_archived": trace_project_archived,
                "external_id": external_id,
                "metadata": metadata,
                "scopes": scopes,
                "routing_policy_id": routing_policy_id,
                "routing_mode": routing_mode,
                "config": config,
                "provider_credential": provider_credential,
                "revision": revision,
                "created_at": created_at,
                "updated_at": updated_at,
                "last_used_at": last_used_at,
                "revoked_at": revoked_at,
                "expires_at": expires_at,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_metadata import (
            PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyMetadata,
        )
        from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_provider_credential_type_0 import (
            PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0,
        )
        from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_scopes_item import (
            PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyScopesItem,
        )

        d = dict(src_dict)
        id = d.pop("id")

        organization_id = d.pop("organization_id")

        name = d.pop("name")

        def _parse_description(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        description = _parse_description(d.pop("description"))

        status = PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyStatus(d.pop("status"))

        purpose = PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyPurpose(d.pop("purpose"))

        display_prefix = d.pop("display_prefix")

        def _parse_principal_user_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        principal_user_id = _parse_principal_user_id(d.pop("principal_user_id"))

        def _parse_trace_project_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        trace_project_id = _parse_trace_project_id(d.pop("trace_project_id"))

        trace_project_archived = d.pop("trace_project_archived")

        def _parse_external_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        external_id = _parse_external_id(d.pop("external_id"))

        metadata = PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyMetadata.from_dict(d.pop("metadata"))

        scopes = []
        _scopes = d.pop("scopes")
        for scopes_item_data in _scopes:
            scopes_item = PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyScopesItem.from_dict(
                scopes_item_data
            )

            scopes.append(scopes_item)

        def _parse_routing_policy_id(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        routing_policy_id = _parse_routing_policy_id(d.pop("routing_policy_id"))

        routing_mode = PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyRoutingMode(d.pop("routing_mode"))

        config = d.pop("config")

        def _parse_provider_credential(
            data: object,
        ) -> None | PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0:
            if data is None:
                return data
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                provider_credential_type_0 = (
                    PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0.from_dict(data)
                )

                return provider_credential_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(None | PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0, data)

        provider_credential = _parse_provider_credential(d.pop("provider_credential"))

        revision = d.pop("revision")

        created_at = isoparse(d.pop("created_at"))

        updated_at = isoparse(d.pop("updated_at"))

        def _parse_last_used_at(data: object) -> datetime.datetime | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                last_used_at_type_0 = isoparse(data)

                return last_used_at_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(datetime.datetime | None, data)

        last_used_at = _parse_last_used_at(d.pop("last_used_at"))

        def _parse_revoked_at(data: object) -> datetime.datetime | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                revoked_at_type_0 = isoparse(data)

                return revoked_at_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(datetime.datetime | None, data)

        revoked_at = _parse_revoked_at(d.pop("revoked_at"))

        def _parse_expires_at(data: object) -> datetime.datetime | None:
            if data is None:
                return data
            try:
                if not isinstance(data, str):
                    raise TypeError()
                expires_at_type_0 = isoparse(data)

                return expires_at_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(datetime.datetime | None, data)

        expires_at = _parse_expires_at(d.pop("expires_at"))

        post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key = cls(
            id=id,
            organization_id=organization_id,
            name=name,
            description=description,
            status=status,
            purpose=purpose,
            display_prefix=display_prefix,
            principal_user_id=principal_user_id,
            trace_project_id=trace_project_id,
            trace_project_archived=trace_project_archived,
            external_id=external_id,
            metadata=metadata,
            scopes=scopes,
            routing_policy_id=routing_policy_id,
            routing_mode=routing_mode,
            config=config,
            provider_credential=provider_credential,
            revision=revision,
            created_at=created_at,
            updated_at=updated_at,
            last_used_at=last_used_at,
            revoked_at=revoked_at,
            expires_at=expires_at,
        )

        return post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key
