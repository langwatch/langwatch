from typing import Any

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_monitors_test_dataset_body import PostApiMonitorsTestDatasetBody
from ...models.post_api_monitors_test_dataset_response_200 import PostApiMonitorsTestDatasetResponse200
from ...models.post_api_monitors_test_dataset_response_402 import PostApiMonitorsTestDatasetResponse402
from ...models.post_api_monitors_test_dataset_response_403 import PostApiMonitorsTestDatasetResponse403
from ...models.post_api_monitors_test_dataset_response_404 import PostApiMonitorsTestDatasetResponse404
from ...types import Response, safe_http_status


def _get_kwargs(
    *,
    body: PostApiMonitorsTestDatasetBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/monitors/test/dataset",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    PostApiMonitorsTestDatasetResponse200
    | PostApiMonitorsTestDatasetResponse402
    | PostApiMonitorsTestDatasetResponse403
    | PostApiMonitorsTestDatasetResponse404
    | None
):
    if response.status_code == 200:
        response_200 = PostApiMonitorsTestDatasetResponse200.from_dict(response.json())

        return response_200

    if response.status_code == 402:
        response_402 = PostApiMonitorsTestDatasetResponse402.from_dict(response.json())

        return response_402

    if response.status_code == 403:
        response_403 = PostApiMonitorsTestDatasetResponse403.from_dict(response.json())

        return response_403

    if response.status_code == 404:
        response_404 = PostApiMonitorsTestDatasetResponse404.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PostApiMonitorsTestDatasetResponse200
    | PostApiMonitorsTestDatasetResponse402
    | PostApiMonitorsTestDatasetResponse403
    | PostApiMonitorsTestDatasetResponse404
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
    body: PostApiMonitorsTestDatasetBody,
) -> Response[
    PostApiMonitorsTestDatasetResponse200
    | PostApiMonitorsTestDatasetResponse402
    | PostApiMonitorsTestDatasetResponse403
    | PostApiMonitorsTestDatasetResponse404
]:
    """Test an online evaluation on a dataset

     Run the judge on a dataset's first rows, up to 50, and compare each answer with the expected one.
    Judge calls are paid, so an evaluator that can cost money needs `limitUsd`; the answer says what the
    run cost. Costs LangWatch cannot read are counted in `unknownCostCalls`, and the limit cannot stop
    them: those of a workflow, of custom code, of the organization's own decision model and of a model
    with no known price. A topic evaluation groups up to 100 texts in one go, which the limit cannot
    stop either. Nothing is saved as an evaluation result. Sending the request again judges and pays
    again, so do not retry it blindly after a lost connection.

    Args:
        body (PostApiMonitorsTestDatasetBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsTestDatasetResponse200 | PostApiMonitorsTestDatasetResponse402 | PostApiMonitorsTestDatasetResponse403 | PostApiMonitorsTestDatasetResponse404]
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
    body: PostApiMonitorsTestDatasetBody,
) -> (
    PostApiMonitorsTestDatasetResponse200
    | PostApiMonitorsTestDatasetResponse402
    | PostApiMonitorsTestDatasetResponse403
    | PostApiMonitorsTestDatasetResponse404
    | None
):
    """Test an online evaluation on a dataset

     Run the judge on a dataset's first rows, up to 50, and compare each answer with the expected one.
    Judge calls are paid, so an evaluator that can cost money needs `limitUsd`; the answer says what the
    run cost. Costs LangWatch cannot read are counted in `unknownCostCalls`, and the limit cannot stop
    them: those of a workflow, of custom code, of the organization's own decision model and of a model
    with no known price. A topic evaluation groups up to 100 texts in one go, which the limit cannot
    stop either. Nothing is saved as an evaluation result. Sending the request again judges and pays
    again, so do not retry it blindly after a lost connection.

    Args:
        body (PostApiMonitorsTestDatasetBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsTestDatasetResponse200 | PostApiMonitorsTestDatasetResponse402 | PostApiMonitorsTestDatasetResponse403 | PostApiMonitorsTestDatasetResponse404
    """

    return sync_detailed(
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsTestDatasetBody,
) -> Response[
    PostApiMonitorsTestDatasetResponse200
    | PostApiMonitorsTestDatasetResponse402
    | PostApiMonitorsTestDatasetResponse403
    | PostApiMonitorsTestDatasetResponse404
]:
    """Test an online evaluation on a dataset

     Run the judge on a dataset's first rows, up to 50, and compare each answer with the expected one.
    Judge calls are paid, so an evaluator that can cost money needs `limitUsd`; the answer says what the
    run cost. Costs LangWatch cannot read are counted in `unknownCostCalls`, and the limit cannot stop
    them: those of a workflow, of custom code, of the organization's own decision model and of a model
    with no known price. A topic evaluation groups up to 100 texts in one go, which the limit cannot
    stop either. Nothing is saved as an evaluation result. Sending the request again judges and pays
    again, so do not retry it blindly after a lost connection.

    Args:
        body (PostApiMonitorsTestDatasetBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiMonitorsTestDatasetResponse200 | PostApiMonitorsTestDatasetResponse402 | PostApiMonitorsTestDatasetResponse403 | PostApiMonitorsTestDatasetResponse404]
    """

    kwargs = _get_kwargs(
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient,
    body: PostApiMonitorsTestDatasetBody,
) -> (
    PostApiMonitorsTestDatasetResponse200
    | PostApiMonitorsTestDatasetResponse402
    | PostApiMonitorsTestDatasetResponse403
    | PostApiMonitorsTestDatasetResponse404
    | None
):
    """Test an online evaluation on a dataset

     Run the judge on a dataset's first rows, up to 50, and compare each answer with the expected one.
    Judge calls are paid, so an evaluator that can cost money needs `limitUsd`; the answer says what the
    run cost. Costs LangWatch cannot read are counted in `unknownCostCalls`, and the limit cannot stop
    them: those of a workflow, of custom code, of the organization's own decision model and of a model
    with no known price. A topic evaluation groups up to 100 texts in one go, which the limit cannot
    stop either. Nothing is saved as an evaluation result. Sending the request again judges and pays
    again, so do not retry it blindly after a lost connection.

    Args:
        body (PostApiMonitorsTestDatasetBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiMonitorsTestDatasetResponse200 | PostApiMonitorsTestDatasetResponse402 | PostApiMonitorsTestDatasetResponse403 | PostApiMonitorsTestDatasetResponse404
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
        )
    ).parsed
