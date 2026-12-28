from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_model_providers_organization_by_provider_response_201_custom_embeddings_models_type_0_item_mode import (
    PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMode,
)
from ..models.post_api_model_providers_organization_by_provider_response_201_custom_embeddings_models_type_0_item_multimodal_inputs_item import (
    PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMultimodalInputsItem,
)
from ..models.post_api_model_providers_organization_by_provider_response_201_custom_embeddings_models_type_0_item_supported_parameters_item import (
    PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemSupportedParametersItem,
)
from ..types import UNSET, Unset

T = TypeVar("T", bound="PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0Item")


@_attrs_define
class PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0Item:
    """
    Attributes:
        model_id (str):
        display_name (str):
        mode (PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMode):
        max_tokens (float | None | Unset):
        supported_parameters (list[PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0Item
            SupportedParametersItem] | Unset):
        multimodal_inputs
            (list[PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMultimodalInputsItem]
            | Unset):
    """

    model_id: str
    display_name: str
    mode: PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMode
    max_tokens: float | None | Unset = UNSET
    supported_parameters: (
        list[
            PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemSupportedParametersItem
        ]
        | Unset
    ) = UNSET
    multimodal_inputs: (
        list[PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMultimodalInputsItem]
        | Unset
    ) = UNSET

    def to_dict(self) -> dict[str, Any]:
        model_id = self.model_id

        display_name = self.display_name

        mode = self.mode.value

        max_tokens: float | None | Unset
        if isinstance(self.max_tokens, Unset):
            max_tokens = UNSET
        else:
            max_tokens = self.max_tokens

        supported_parameters: list[str] | Unset = UNSET
        if not isinstance(self.supported_parameters, Unset):
            supported_parameters = []
            for supported_parameters_item_data in self.supported_parameters:
                supported_parameters_item = supported_parameters_item_data.value
                supported_parameters.append(supported_parameters_item)

        multimodal_inputs: list[str] | Unset = UNSET
        if not isinstance(self.multimodal_inputs, Unset):
            multimodal_inputs = []
            for multimodal_inputs_item_data in self.multimodal_inputs:
                multimodal_inputs_item = multimodal_inputs_item_data.value
                multimodal_inputs.append(multimodal_inputs_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "modelId": model_id,
                "displayName": display_name,
                "mode": mode,
            }
        )
        if max_tokens is not UNSET:
            field_dict["maxTokens"] = max_tokens
        if supported_parameters is not UNSET:
            field_dict["supportedParameters"] = supported_parameters
        if multimodal_inputs is not UNSET:
            field_dict["multimodalInputs"] = multimodal_inputs

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        d = dict(src_dict)
        model_id = d.pop("modelId")

        display_name = d.pop("displayName")

        mode = PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMode(d.pop("mode"))

        def _parse_max_tokens(data: object) -> float | None | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(float | None | Unset, data)

        max_tokens = _parse_max_tokens(d.pop("maxTokens", UNSET))

        _supported_parameters = d.pop("supportedParameters", UNSET)
        supported_parameters: (
            list[
                PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemSupportedParametersItem
            ]
            | Unset
        ) = UNSET
        if _supported_parameters is not UNSET:
            supported_parameters = []
            for supported_parameters_item_data in _supported_parameters:
                supported_parameters_item = PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemSupportedParametersItem(
                    supported_parameters_item_data
                )

                supported_parameters.append(supported_parameters_item)

        _multimodal_inputs = d.pop("multimodalInputs", UNSET)
        multimodal_inputs: (
            list[
                PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMultimodalInputsItem
            ]
            | Unset
        ) = UNSET
        if _multimodal_inputs is not UNSET:
            multimodal_inputs = []
            for multimodal_inputs_item_data in _multimodal_inputs:
                multimodal_inputs_item = PostApiModelProvidersOrganizationByProviderResponse201CustomEmbeddingsModelsType0ItemMultimodalInputsItem(
                    multimodal_inputs_item_data
                )

                multimodal_inputs.append(multimodal_inputs_item)

        post_api_model_providers_organization_by_provider_response_201_custom_embeddings_models_type_0_item = cls(
            model_id=model_id,
            display_name=display_name,
            mode=mode,
            max_tokens=max_tokens,
            supported_parameters=supported_parameters,
            multimodal_inputs=multimodal_inputs,
        )

        return post_api_model_providers_organization_by_provider_response_201_custom_embeddings_models_type_0_item
