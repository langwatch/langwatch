from __future__ import annotations

from collections.abc import Mapping
from typing import TYPE_CHECKING, Any, TypeVar, cast

from attrs import define as _attrs_define

from ..models.post_api_prompts_response_200_scope import PostApiPromptsResponse200Scope
from ..types import UNSET, Unset

if TYPE_CHECKING:
    from ..models.post_api_prompts_response_200_demonstrations import PostApiPromptsResponse200Demonstrations
    from ..models.post_api_prompts_response_200_inputs_item import PostApiPromptsResponse200InputsItem
    from ..models.post_api_prompts_response_200_messages_item import PostApiPromptsResponse200MessagesItem
    from ..models.post_api_prompts_response_200_outputs_item import PostApiPromptsResponse200OutputsItem
    from ..models.post_api_prompts_response_200_parameters import PostApiPromptsResponse200Parameters
    from ..models.post_api_prompts_response_200_prompting_technique import PostApiPromptsResponse200PromptingTechnique
    from ..models.post_api_prompts_response_200_response_format import PostApiPromptsResponse200ResponseFormat
    from ..models.post_api_prompts_response_200_tags_item import PostApiPromptsResponse200TagsItem
    from ..models.post_api_prompts_response_200_warnings_item import PostApiPromptsResponse200WarningsItem


T = TypeVar("T", bound="PostApiPromptsResponse200")


@_attrs_define
class PostApiPromptsResponse200:
    """
    Attributes:
        id (str):
        handle (None | str):
        scope (PostApiPromptsResponse200Scope):
        name (str):
        updated_at (str):
        project_id (str):
        organization_id (str):
        version_id (str):
        version (float):
        created_at (str):
        prompt (str):
        messages (list[PostApiPromptsResponse200MessagesItem]):
        inputs (list[PostApiPromptsResponse200InputsItem]):
        outputs (list[PostApiPromptsResponse200OutputsItem]):
        model (str):
        tags (list[PostApiPromptsResponse200TagsItem]):
        parameters (PostApiPromptsResponse200Parameters):
        author_id (None | str | Unset):
        commit_message (None | str | Unset):
        temperature (float | Unset):
        max_tokens (float | Unset):
        demonstrations (PostApiPromptsResponse200Demonstrations | Unset):
        prompting_technique (PostApiPromptsResponse200PromptingTechnique | Unset):
        response_format (PostApiPromptsResponse200ResponseFormat | Unset):
        platform_url (str | Unset):
        warnings (list[PostApiPromptsResponse200WarningsItem] | Unset): Present when the model just saved shuts down
            within 30 days. On a prompt, also when it was shut down already.
    """

    id: str
    handle: None | str
    scope: PostApiPromptsResponse200Scope
    name: str
    updated_at: str
    project_id: str
    organization_id: str
    version_id: str
    version: float
    created_at: str
    prompt: str
    messages: list[PostApiPromptsResponse200MessagesItem]
    inputs: list[PostApiPromptsResponse200InputsItem]
    outputs: list[PostApiPromptsResponse200OutputsItem]
    model: str
    tags: list[PostApiPromptsResponse200TagsItem]
    parameters: PostApiPromptsResponse200Parameters
    author_id: None | str | Unset = UNSET
    commit_message: None | str | Unset = UNSET
    temperature: float | Unset = UNSET
    max_tokens: float | Unset = UNSET
    demonstrations: PostApiPromptsResponse200Demonstrations | Unset = UNSET
    prompting_technique: PostApiPromptsResponse200PromptingTechnique | Unset = UNSET
    response_format: PostApiPromptsResponse200ResponseFormat | Unset = UNSET
    platform_url: str | Unset = UNSET
    warnings: list[PostApiPromptsResponse200WarningsItem] | Unset = UNSET

    def to_dict(self) -> dict[str, Any]:
        id = self.id

        handle: None | str
        handle = self.handle

        scope = self.scope.value

        name = self.name

        updated_at = self.updated_at

        project_id = self.project_id

        organization_id = self.organization_id

        version_id = self.version_id

        version = self.version

        created_at = self.created_at

        prompt = self.prompt

        messages = []
        for messages_item_data in self.messages:
            messages_item = messages_item_data.to_dict()
            messages.append(messages_item)

        inputs = []
        for inputs_item_data in self.inputs:
            inputs_item = inputs_item_data.to_dict()
            inputs.append(inputs_item)

        outputs = []
        for outputs_item_data in self.outputs:
            outputs_item = outputs_item_data.to_dict()
            outputs.append(outputs_item)

        model = self.model

        tags = []
        for tags_item_data in self.tags:
            tags_item = tags_item_data.to_dict()
            tags.append(tags_item)

        parameters = self.parameters.to_dict()

        author_id: None | str | Unset
        if isinstance(self.author_id, Unset):
            author_id = UNSET
        else:
            author_id = self.author_id

        commit_message: None | str | Unset
        if isinstance(self.commit_message, Unset):
            commit_message = UNSET
        else:
            commit_message = self.commit_message

        temperature = self.temperature

        max_tokens = self.max_tokens

        demonstrations: dict[str, Any] | Unset = UNSET
        if not isinstance(self.demonstrations, Unset):
            demonstrations = self.demonstrations.to_dict()

        prompting_technique: dict[str, Any] | Unset = UNSET
        if not isinstance(self.prompting_technique, Unset):
            prompting_technique = self.prompting_technique.to_dict()

        response_format: dict[str, Any] | Unset = UNSET
        if not isinstance(self.response_format, Unset):
            response_format = self.response_format.to_dict()

        platform_url = self.platform_url

        warnings: list[dict[str, Any]] | Unset = UNSET
        if not isinstance(self.warnings, Unset):
            warnings = []
            for warnings_item_data in self.warnings:
                warnings_item = warnings_item_data.to_dict()
                warnings.append(warnings_item)

        field_dict: dict[str, Any] = {}

        field_dict.update(
            {
                "id": id,
                "handle": handle,
                "scope": scope,
                "name": name,
                "updatedAt": updated_at,
                "projectId": project_id,
                "organizationId": organization_id,
                "versionId": version_id,
                "version": version,
                "createdAt": created_at,
                "prompt": prompt,
                "messages": messages,
                "inputs": inputs,
                "outputs": outputs,
                "model": model,
                "tags": tags,
                "parameters": parameters,
            }
        )
        if author_id is not UNSET:
            field_dict["authorId"] = author_id
        if commit_message is not UNSET:
            field_dict["commitMessage"] = commit_message
        if temperature is not UNSET:
            field_dict["temperature"] = temperature
        if max_tokens is not UNSET:
            field_dict["maxTokens"] = max_tokens
        if demonstrations is not UNSET:
            field_dict["demonstrations"] = demonstrations
        if prompting_technique is not UNSET:
            field_dict["promptingTechnique"] = prompting_technique
        if response_format is not UNSET:
            field_dict["responseFormat"] = response_format
        if platform_url is not UNSET:
            field_dict["platformUrl"] = platform_url
        if warnings is not UNSET:
            field_dict["warnings"] = warnings

        return field_dict

    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.post_api_prompts_response_200_demonstrations import PostApiPromptsResponse200Demonstrations
        from ..models.post_api_prompts_response_200_inputs_item import PostApiPromptsResponse200InputsItem
        from ..models.post_api_prompts_response_200_messages_item import PostApiPromptsResponse200MessagesItem
        from ..models.post_api_prompts_response_200_outputs_item import PostApiPromptsResponse200OutputsItem
        from ..models.post_api_prompts_response_200_parameters import PostApiPromptsResponse200Parameters
        from ..models.post_api_prompts_response_200_prompting_technique import (
            PostApiPromptsResponse200PromptingTechnique,
        )
        from ..models.post_api_prompts_response_200_response_format import PostApiPromptsResponse200ResponseFormat
        from ..models.post_api_prompts_response_200_tags_item import PostApiPromptsResponse200TagsItem
        from ..models.post_api_prompts_response_200_warnings_item import PostApiPromptsResponse200WarningsItem

        d = dict(src_dict)
        id = d.pop("id")

        def _parse_handle(data: object) -> None | str:
            if data is None:
                return data
            return cast(None | str, data)

        handle = _parse_handle(d.pop("handle"))

        scope = PostApiPromptsResponse200Scope(d.pop("scope"))

        name = d.pop("name")

        updated_at = d.pop("updatedAt")

        project_id = d.pop("projectId")

        organization_id = d.pop("organizationId")

        version_id = d.pop("versionId")

        version = d.pop("version")

        created_at = d.pop("createdAt")

        prompt = d.pop("prompt")

        messages = []
        _messages = d.pop("messages")
        for messages_item_data in _messages:
            messages_item = PostApiPromptsResponse200MessagesItem.from_dict(messages_item_data)

            messages.append(messages_item)

        inputs = []
        _inputs = d.pop("inputs")
        for inputs_item_data in _inputs:
            inputs_item = PostApiPromptsResponse200InputsItem.from_dict(inputs_item_data)

            inputs.append(inputs_item)

        outputs = []
        _outputs = d.pop("outputs")
        for outputs_item_data in _outputs:
            outputs_item = PostApiPromptsResponse200OutputsItem.from_dict(outputs_item_data)

            outputs.append(outputs_item)

        model = d.pop("model")

        tags = []
        _tags = d.pop("tags")
        for tags_item_data in _tags:
            tags_item = PostApiPromptsResponse200TagsItem.from_dict(tags_item_data)

            tags.append(tags_item)

        parameters = PostApiPromptsResponse200Parameters.from_dict(d.pop("parameters"))

        def _parse_author_id(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        author_id = _parse_author_id(d.pop("authorId", UNSET))

        def _parse_commit_message(data: object) -> None | str | Unset:
            if data is None:
                return data
            if isinstance(data, Unset):
                return data
            return cast(None | str | Unset, data)

        commit_message = _parse_commit_message(d.pop("commitMessage", UNSET))

        temperature = d.pop("temperature", UNSET)

        max_tokens = d.pop("maxTokens", UNSET)

        _demonstrations = d.pop("demonstrations", UNSET)
        demonstrations: PostApiPromptsResponse200Demonstrations | Unset
        if isinstance(_demonstrations, Unset):
            demonstrations = UNSET
        else:
            demonstrations = PostApiPromptsResponse200Demonstrations.from_dict(_demonstrations)

        _prompting_technique = d.pop("promptingTechnique", UNSET)
        prompting_technique: PostApiPromptsResponse200PromptingTechnique | Unset
        if isinstance(_prompting_technique, Unset):
            prompting_technique = UNSET
        else:
            prompting_technique = PostApiPromptsResponse200PromptingTechnique.from_dict(_prompting_technique)

        _response_format = d.pop("responseFormat", UNSET)
        response_format: PostApiPromptsResponse200ResponseFormat | Unset
        if isinstance(_response_format, Unset):
            response_format = UNSET
        else:
            response_format = PostApiPromptsResponse200ResponseFormat.from_dict(_response_format)

        platform_url = d.pop("platformUrl", UNSET)

        _warnings = d.pop("warnings", UNSET)
        warnings: list[PostApiPromptsResponse200WarningsItem] | Unset = UNSET
        if _warnings is not UNSET:
            warnings = []
            for warnings_item_data in _warnings:
                warnings_item = PostApiPromptsResponse200WarningsItem.from_dict(warnings_item_data)

                warnings.append(warnings_item)

        post_api_prompts_response_200 = cls(
            id=id,
            handle=handle,
            scope=scope,
            name=name,
            updated_at=updated_at,
            project_id=project_id,
            organization_id=organization_id,
            version_id=version_id,
            version=version,
            created_at=created_at,
            prompt=prompt,
            messages=messages,
            inputs=inputs,
            outputs=outputs,
            model=model,
            tags=tags,
            parameters=parameters,
            author_id=author_id,
            commit_message=commit_message,
            temperature=temperature,
            max_tokens=max_tokens,
            demonstrations=demonstrations,
            prompting_technique=prompting_technique,
            response_format=response_format,
            platform_url=platform_url,
            warnings=warnings,
        )

        return post_api_prompts_response_200
