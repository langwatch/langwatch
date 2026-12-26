from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_trace_import_body import PostApiTraceImportBody
from ...models.post_api_trace_import_response_200 import PostApiTraceImportResponse200
from ...models.post_api_trace_import_response_400 import PostApiTraceImportResponse400
from ...models.post_api_trace_import_response_401 import PostApiTraceImportResponse401
from ...models.post_api_trace_import_response_422 import PostApiTraceImportResponse422
from ...models.post_api_trace_import_response_500 import PostApiTraceImportResponse500
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PostApiTraceImportBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/trace-import",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    PostApiTraceImportResponse200
    | PostApiTraceImportResponse400
    | PostApiTraceImportResponse401
    | PostApiTraceImportResponse422
    | PostApiTraceImportResponse500
    | None
):
    if response.status_code == 200:
        response_200 = PostApiTraceImportResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 400:
        response_400 = PostApiTraceImportResponse400.from_dict(response.json())

        return response_400

    if response.status_code == 401:
        response_401 = PostApiTraceImportResponse401.from_dict(response.json())

        return response_401

    if response.status_code == 422:
        response_422 = PostApiTraceImportResponse422.from_dict(response.json())

        return response_422

    if response.status_code == 500:
        response_500 = PostApiTraceImportResponse500.from_dict(response.json())

        return response_500

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PostApiTraceImportResponse200
    | PostApiTraceImportResponse400
    | PostApiTraceImportResponse401
    | PostApiTraceImportResponse422
    | PostApiTraceImportResponse500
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
    body: PostApiTraceImportBody,
) -> Response[
    PostApiTraceImportResponse200
    | PostApiTraceImportResponse400
    | PostApiTraceImportResponse401
    | PostApiTraceImportResponse422
    | PostApiTraceImportResponse500
]:
    """Import old traces

     Stores whole traces of an older self-hosted install with their own ids and times: spans, metadata,
    evaluations and user events, up to five years old. Answers each trace on its own. No online
    evaluation, alert or automation runs on them. Traces that started before the current month do not
    count towards the plan. Refused with `trace_import_disabled` unless a self-hosted install has
    switched the import on.

    Args:
        body (PostApiTraceImportBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiTraceImportResponse200 | PostApiTraceImportResponse400 | PostApiTraceImportResponse401 | PostApiTraceImportResponse422 | PostApiTraceImportResponse500]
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
    body: PostApiTraceImportBody,
) -> (
    PostApiTraceImportResponse200
    | PostApiTraceImportResponse400
    | PostApiTraceImportResponse401
    | PostApiTraceImportResponse422
    | PostApiTraceImportResponse500
    | None
):
    """Import old traces

     Stores whole traces of an older self-hosted install with their own ids and times: spans, metadata,
    evaluations and user events, up to five years old. Answers each trace on its own. No online
    evaluation, alert or automation runs on them. Traces that started before the current month do not
    count towards the plan. Refused with `trace_import_disabled` unless a self-hosted install has
    switched the import on.

    Args:
        body (PostApiTraceImportBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiTraceImportResponse200 | PostApiTraceImportResponse400 | PostApiTraceImportResponse401 | PostApiTraceImportResponse422 | PostApiTraceImportResponse500
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PostApiTraceImportBody,
) -> Response[
    PostApiTraceImportResponse200
    | PostApiTraceImportResponse400
    | PostApiTraceImportResponse401
    | PostApiTraceImportResponse422
    | PostApiTraceImportResponse500
]:
    """Import old traces

     Stores whole traces of an older self-hosted install with their own ids and times: spans, metadata,
    evaluations and user events, up to five years old. Answers each trace on its own. No online
    evaluation, alert or automation runs on them. Traces that started before the current month do not
    count towards the plan. Refused with `trace_import_disabled` unless a self-hosted install has
    switched the import on.

    Args:
        body (PostApiTraceImportBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiTraceImportResponse200 | PostApiTraceImportResponse400 | PostApiTraceImportResponse401 | PostApiTraceImportResponse422 | PostApiTraceImportResponse500]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PostApiTraceImportBody,
) -> (
    PostApiTraceImportResponse200
    | PostApiTraceImportResponse400
    | PostApiTraceImportResponse401
    | PostApiTraceImportResponse422
    | PostApiTraceImportResponse500
    | None
):
    """Import old traces

     Stores whole traces of an older self-hosted install with their own ids and times: spans, metadata,
    evaluations and user events, up to five years old. Answers each trace on its own. No online
    evaluation, alert or automation runs on them. Traces that started before the current month do not
    count towards the plan. Refused with `trace_import_disabled` unless a self-hosted install has
    switched the import on.

    Args:
        body (PostApiTraceImportBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiTraceImportResponse200 | PostApiTraceImportResponse400 | PostApiTraceImportResponse401 | PostApiTraceImportResponse422 | PostApiTraceImportResponse500
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed
