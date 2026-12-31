from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_monitors_preview_body import PostApiMonitorsPreviewBody
from ...models.post_api_monitors_preview_response_200 import PostApiMonitorsPreviewResponse200
from ...models.post_api_monitors_preview_response_402 import PostApiMonitorsPreviewResponse402
from ...models.post_api_monitors_preview_response_403 import PostApiMonitorsPreviewResponse403
from ...models.post_api_monitors_preview_response_404 import PostApiMonitorsPreviewResponse404
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PostApiMonitorsPreviewBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/monitors/preview-traces",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    PostApiMonitorsPreviewResponse200
    | PostApiMonitorsPreviewResponse402
    | PostApiMonitorsPreviewResponse403
    | PostApiMonitorsPreviewResponse404
    | None
):
    if response.status_code == 200:
        response_200 = PostApiMonitorsPreviewResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 402:
        response_402 = PostApiMonitorsPreviewResponse402.from_dict(response.json())

        return response_402

    if response.status_code == 403:
        response_403 = PostApiMonitorsPreviewResponse403.from_dict(response.json())

        return response_403

    if response.status_code == 404:
        response_404 = PostApiMonitorsPreviewResponse404.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PostApiMonitorsPreviewResponse200
    | PostApiMonitorsPreviewResponse402
    | PostApiMonitorsPreviewResponse403
    | PostApiMonitorsPreviewResponse404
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
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsPreviewBody,
) -> Response[
    PostApiMonitorsPreviewResponse200
    | PostApiMonitorsPreviewResponse402
    | PostApiMonitorsPreviewResponse403
    | PostApiMonitorsPreviewResponse404
]:
    """Preview the traces an online evaluation picks

     List the latest traces a saved online evaluation, or a query that is not saved, picks, with the
    variables its evaluator would read. At conversation level each trace stands for the conversation it
    ends. No judge runs and nothing is spent. Text is read as this key may see it, and `contentHidden`
    is true when the project hides captured content from it.

    Args:
        body (PostApiMonitorsPreviewBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsPreviewResponse200 | PostApiMonitorsPreviewResponse402 | PostApiMonitorsPreviewResponse403 | PostApiMonitorsPreviewResponse404]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsPreviewBody,
) -> (
    PostApiMonitorsPreviewResponse200
    | PostApiMonitorsPreviewResponse402
    | PostApiMonitorsPreviewResponse403
    | PostApiMonitorsPreviewResponse404
    | None
):
    """Preview the traces an online evaluation picks

     List the latest traces a saved online evaluation, or a query that is not saved, picks, with the
    variables its evaluator would read. At conversation level each trace stands for the conversation it
    ends. No judge runs and nothing is spent. Text is read as this key may see it, and `contentHidden`
    is true when the project hides captured content from it.

    Args:
        body (PostApiMonitorsPreviewBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsPreviewResponse200 | PostApiMonitorsPreviewResponse402 | PostApiMonitorsPreviewResponse403 | PostApiMonitorsPreviewResponse404
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsPreviewBody,
) -> Response[
    PostApiMonitorsPreviewResponse200
    | PostApiMonitorsPreviewResponse402
    | PostApiMonitorsPreviewResponse403
    | PostApiMonitorsPreviewResponse404
]:
    """Preview the traces an online evaluation picks

     List the latest traces a saved online evaluation, or a query that is not saved, picks, with the
    variables its evaluator would read. At conversation level each trace stands for the conversation it
    ends. No judge runs and nothing is spent. Text is read as this key may see it, and `contentHidden`
    is true when the project hides captured content from it.

    Args:
        body (PostApiMonitorsPreviewBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsPreviewResponse200 | PostApiMonitorsPreviewResponse402 | PostApiMonitorsPreviewResponse403 | PostApiMonitorsPreviewResponse404]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsPreviewBody,
) -> (
    PostApiMonitorsPreviewResponse200
    | PostApiMonitorsPreviewResponse402
    | PostApiMonitorsPreviewResponse403
    | PostApiMonitorsPreviewResponse404
    | None
):
    """Preview the traces an online evaluation picks

     List the latest traces a saved online evaluation, or a query that is not saved, picks, with the
    variables its evaluator would read. At conversation level each trace stands for the conversation it
    ends. No judge runs and nothing is spent. Text is read as this key may see it, and `contentHidden`
    is true when the project hides captured content from it.

    Args:
        body (PostApiMonitorsPreviewBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsPreviewResponse200 | PostApiMonitorsPreviewResponse402 | PostApiMonitorsPreviewResponse403 | PostApiMonitorsPreviewResponse404
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed
