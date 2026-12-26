from typing import Any
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_evaluators_version_restore_body import PostApiEvaluatorsVersionRestoreBody
from ...models.post_api_evaluators_version_restore_response_200 import PostApiEvaluatorsVersionRestoreResponse200
from ...models.post_api_evaluators_version_restore_response_400 import PostApiEvaluatorsVersionRestoreResponse400
from ...models.post_api_evaluators_version_restore_response_404 import PostApiEvaluatorsVersionRestoreResponse404
from ...types import UNSET, Response, Unset, safe_http_status


def _get_kwargs(
    evaluator_id: str,
    version: int,
    *,
    body: PostApiEvaluatorsVersionRestoreBody | Unset = UNSET,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/evaluators/{evaluator_id}/versions/{version}/restore".format(
            evaluator_id=quote(str(evaluator_id), safe=""),
            version=quote(str(version), safe=""),
        ),
    }

    if not isinstance(body, Unset):
        _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    PostApiEvaluatorsVersionRestoreResponse200
    | PostApiEvaluatorsVersionRestoreResponse400
    | PostApiEvaluatorsVersionRestoreResponse404
    | None
):
    if response.status_code == 200:
        response_200 = PostApiEvaluatorsVersionRestoreResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 400:
        response_400 = PostApiEvaluatorsVersionRestoreResponse400.from_dict(response.json())

        return response_400

    if response.status_code == 404:
        response_404 = PostApiEvaluatorsVersionRestoreResponse404.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PostApiEvaluatorsVersionRestoreResponse200
    | PostApiEvaluatorsVersionRestoreResponse400
    | PostApiEvaluatorsVersionRestoreResponse404
]:
    # LangWatch override: use safe_http_status to tolerate non-IANA status codes
    # (Cloudflare 520-527, AWS WAF 561, etc). Upstream still crashes here.
    # Tracked upstream: https://github.com/openapi-generators/openapi-python-client/pull/1407
    return Response(
        status_code=safe_http_status(response.status_code),
        content=response.content,
        headers=response.headers,
        parsed=_parse_response(client=client, response=response),
    )


def sync_detailed(
    evaluator_id: str,
    version: int,
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluatorsVersionRestoreBody | Unset = UNSET,
) -> Response[
    PostApiEvaluatorsVersionRestoreResponse200
    | PostApiEvaluatorsVersionRestoreResponse400
    | PostApiEvaluatorsVersionRestoreResponse404
]:
    """Restore an evaluator version

     Save an older version whole as the latest one: name, settings, failing answers, extra questions and
    workflow. Nothing is merged, and nothing is saved when the evaluator already is that version
    (`saved: false`). Deploy labels do not move.

    Args:
        evaluator_id (str):
        version (int):
        body (PostApiEvaluatorsVersionRestoreBody | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiEvaluatorsVersionRestoreResponse200 | PostApiEvaluatorsVersionRestoreResponse400 | PostApiEvaluatorsVersionRestoreResponse404]
    """

    kwargs = _get_kwargs(
        evaluator_id=evaluator_id,
        version=version,
        body=body,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    evaluator_id: str,
    version: int,
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluatorsVersionRestoreBody | Unset = UNSET,
) -> (
    PostApiEvaluatorsVersionRestoreResponse200
    | PostApiEvaluatorsVersionRestoreResponse400
    | PostApiEvaluatorsVersionRestoreResponse404
    | None
):
    """Restore an evaluator version

     Save an older version whole as the latest one: name, settings, failing answers, extra questions and
    workflow. Nothing is merged, and nothing is saved when the evaluator already is that version
    (`saved: false`). Deploy labels do not move.

    Args:
        evaluator_id (str):
        version (int):
        body (PostApiEvaluatorsVersionRestoreBody | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiEvaluatorsVersionRestoreResponse200 | PostApiEvaluatorsVersionRestoreResponse400 | PostApiEvaluatorsVersionRestoreResponse404
    """

    return sync_detailed(
        evaluator_id=evaluator_id,
        version=version,
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    evaluator_id: str,
    version: int,
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluatorsVersionRestoreBody | Unset = UNSET,
) -> Response[
    PostApiEvaluatorsVersionRestoreResponse200
    | PostApiEvaluatorsVersionRestoreResponse400
    | PostApiEvaluatorsVersionRestoreResponse404
]:
    """Restore an evaluator version

     Save an older version whole as the latest one: name, settings, failing answers, extra questions and
    workflow. Nothing is merged, and nothing is saved when the evaluator already is that version
    (`saved: false`). Deploy labels do not move.

    Args:
        evaluator_id (str):
        version (int):
        body (PostApiEvaluatorsVersionRestoreBody | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiEvaluatorsVersionRestoreResponse200 | PostApiEvaluatorsVersionRestoreResponse400 | PostApiEvaluatorsVersionRestoreResponse404]
    """

    kwargs = _get_kwargs(
        evaluator_id=evaluator_id,
        version=version,
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    evaluator_id: str,
    version: int,
    *,
    client: AuthenticatedClient,
    body: PostApiEvaluatorsVersionRestoreBody | Unset = UNSET,
) -> (
    PostApiEvaluatorsVersionRestoreResponse200
    | PostApiEvaluatorsVersionRestoreResponse400
    | PostApiEvaluatorsVersionRestoreResponse404
    | None
):
    """Restore an evaluator version

     Save an older version whole as the latest one: name, settings, failing answers, extra questions and
    workflow. Nothing is merged, and nothing is saved when the evaluator already is that version
    (`saved: false`). Deploy labels do not move.

    Args:
        evaluator_id (str):
        version (int):
        body (PostApiEvaluatorsVersionRestoreBody | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiEvaluatorsVersionRestoreResponse200 | PostApiEvaluatorsVersionRestoreResponse400 | PostApiEvaluatorsVersionRestoreResponse404
    """

    return (
        await asyncio_detailed(
            evaluator_id=evaluator_id,
            version=version,
            client=client,
            body=body,
        )
    ).parsed
