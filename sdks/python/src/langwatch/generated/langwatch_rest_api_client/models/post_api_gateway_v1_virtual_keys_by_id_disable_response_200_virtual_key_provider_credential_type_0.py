from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_provider_credential_type_0_kind import (
    PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0Kind,
)

T = TypeVar("T", bound="PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0")


@_attrs_define
class PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0:
    """The key's own provider credential, when it has one. The secret is write-only and never returned.

    Attributes:
        kind (PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0Kind):
        base_url (None | str):
        models (list[str] | None):
        updated_at (str):
    """

    kind: PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0Kind
    base_url: None | str
    models: list[str] | None
    updated_at: str

    def to_dict(self) -> dict[str, Any]:
        kind = self.kind.value

        base_url: None | str
        base_url = self.base_url

        models: list[str] | None
        if isinstance(self.models, list):
            models = self.models

        else:
            models = self.models

        updated_at = self.updated_at

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "kind": kind,
                "base_url": base_url,
                "models": models,
                "updated_at": updated_at,
            }
        )

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        kind = PostApiGatewayV1VirtualKeysByIdDisableResponse200VirtualKeyProviderCredentialType0Kind(d.pop("kind"))

        def _parse_base_url(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        base_url = _parse_base_url(d.pop("base_url"))

        def _parse_models(data: object) -> list[str] | None:
            if data is None:
                return data
            try:
                if not isinstance(data, list):
                    raise TypeError()
                models_type_0 = cast(list[str], data)

                return models_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            return cast(list[str] | None, data)

        models = _parse_models(d.pop("models"))

        updated_at = d.pop("updated_at")

        post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_provider_credential_type_0 = cls(
            kind=kind,
            base_url=base_url,
            models=models,
            updated_at=updated_at,
        )

        return post_api_gateway_v1_virtual_keys_by_id_disable_response_200_virtual_key_provider_credential_type_0
