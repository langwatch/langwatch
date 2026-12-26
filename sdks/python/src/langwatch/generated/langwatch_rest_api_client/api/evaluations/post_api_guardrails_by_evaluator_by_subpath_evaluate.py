from typing import Any
from urllib.parse import quote

import httpx

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_body import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateBody,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_200_type_0 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_200_type_1 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_200_type_2 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_400 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_401 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_403 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_404 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_499 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499,
)
from ...models.post_api_guardrails_by_evaluator_by_subpath_evaluate_response_504 import (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504,
)
from ...types import Response, safe_http_status


def _get_kwargs(
    evaluator: str,
    subpath: str,
    *,
    body: PostApiGuardrailsByEvaluatorBySubpathEvaluateBody,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/api/v1/guardrails/{evaluator}/{subpath}/evaluate".format(
            evaluator=quote(str(evaluator), safe=""),
            subpath=quote(str(subpath), safe=""),
        ),
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504
    | None
):
    if response.status_code == 200:

        def _parse_response_200(
            data: object,
        ) -> (
            PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0
            | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1
            | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2
        ):
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                response_200_type_0 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0.from_dict(data)

                return response_200_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                response_200_type_1 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1.from_dict(data)

                return response_200_type_1
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            response_200_type_2 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2.from_dict(data)

            return response_200_type_2

        response_200 = _parse_response_200(response.json())

        return response_200

    if response.status_code == 400:
        response_400 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400.from_dict(response.json())

        return response_400

    if response.status_code == 401:
        response_401 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401.from_dict(response.json())

        return response_401

    if response.status_code == 403:
        response_403 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403.from_dict(response.json())

        return response_403

    if response.status_code == 404:
        response_404 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404.from_dict(response.json())

        return response_404

    if response.status_code == 499:
        response_499 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499.from_dict(response.json())

        return response_499

    if response.status_code == 504:
        response_504 = PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504.from_dict(response.json())

        return response_504

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx.Response
) -> Response[
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504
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
    evaluator: str,
    subpath: str,
    *,
    client: AuthenticatedClient,
    body: PostApiGuardrailsByEvaluatorBySubpathEvaluateBody,
) -> Response[
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504
]:
    """Run a saved or namespaced evaluator as a guardrail

     Run a saved evaluator (`evaluators/refund-policy`, or `evaluators/refund-policy:production` for the
    version a label points at) or a built-in one whose id has two segments (`presidio/pii_detection`) as
    a guardrail. Identical to the single-segment form in every other respect.

    Args:
        evaluator (str):
        subpath (str):
        body (PostApiGuardrailsByEvaluatorBySubpathEvaluateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504]
    """

    kwargs = _get_kwargs(
        evaluator=evaluator,
        subpath=subpath,
        body=body,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    evaluator: str,
    subpath: str,
    *,
    client: AuthenticatedClient,
    body: PostApiGuardrailsByEvaluatorBySubpathEvaluateBody,
) -> (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504
    | None
):
    """Run a saved or namespaced evaluator as a guardrail

     Run a saved evaluator (`evaluators/refund-policy`, or `evaluators/refund-policy:production` for the
    version a label points at) or a built-in one whose id has two segments (`presidio/pii_detection`) as
    a guardrail. Identical to the single-segment form in every other respect.

    Args:
        evaluator (str):
        subpath (str):
        body (PostApiGuardrailsByEvaluatorBySubpathEvaluateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504
    """

    return sync_detailed(
        evaluator=evaluator,
        subpath=subpath,
        client=client,
        body=body,
    ).parsed


async def asyncio_detailed(
    evaluator: str,
    subpath: str,
    *,
    client: AuthenticatedClient,
    body: PostApiGuardrailsByEvaluatorBySubpathEvaluateBody,
) -> Response[
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504
]:
    """Run a saved or namespaced evaluator as a guardrail

     Run a saved evaluator (`evaluators/refund-policy`, or `evaluators/refund-policy:production` for the
    version a label points at) or a built-in one whose id has two segments (`presidio/pii_detection`) as
    a guardrail. Identical to the single-segment form in every other respect.

    Args:
        evaluator (str):
        subpath (str):
        body (PostApiGuardrailsByEvaluatorBySubpathEvaluateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504]
    """

    kwargs = _get_kwargs(
        evaluator=evaluator,
        subpath=subpath,
        body=body,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    evaluator: str,
    subpath: str,
    *,
    client: AuthenticatedClient,
    body: PostApiGuardrailsByEvaluatorBySubpathEvaluateBody,
) -> (
    PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499
    | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504
    | None
):
    """Run a saved or namespaced evaluator as a guardrail

     Run a saved evaluator (`evaluators/refund-policy`, or `evaluators/refund-policy:production` for the
    version a label points at) or a built-in one whose id has two segments (`presidio/pii_detection`) as
    a guardrail. Identical to the single-segment form in every other respect.

    Args:
        evaluator (str):
        subpath (str):
        body (PostApiGuardrailsByEvaluatorBySubpathEvaluateBody):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type0 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type1 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse200Type2 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse400 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse401 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse403 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse404 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse499 | PostApiGuardrailsByEvaluatorBySubpathEvaluateResponse504
    """

    return (
        await asyncio_detailed(
            evaluator=evaluator,
            subpath=subpath,
            client=client,
            body=body,
        )
    ).parsed
