import copy
import inspect
import os
from tempfile import mkdtemp
from typing import Optional
from urllib.parse import urlsplit
import warnings

import anyio
import langevals_core.offline_defaults  # noqa: F401  (before litellm, see module)
from openai import AsyncOpenAI, Omit, OpenAI
import json

from langevals_core.egress import (
    EgressDestinationRefusedError,
    Fence,
    bare_host,
    egress_refusal,
    install_egress_fence,
    server_egress_policy,
)
from langevals_core.engine_proxy import (
    engine_route_admits,
    without_redirects_for_engine_credential,
)
from langevals_core.model_capabilities import output_tokens_parameter
from langevals_core.model_pricing import register_langwatch_model_pricing
from langevals_core.on_import import when_imported
from langevals_core.request_env import current_request_env
from langevals_core.usage_ledger import record_usage

# Necessary for running DSPy on AWS lambdas
os.environ["DSP_CACHEDIR"] = mkdtemp()
os.environ["DSPY_CACHEDIR"] = mkdtemp()

# An operator configuring azure on the server environment may use either the
# AZURE_OPENAI_* names or litellm's AZURE_API_* names; litellm only reads its
# own. Alias the SERVER environment once at import, both ways. Request
# credentials never pass through here: they stay in the request context and
# reach litellm as call arguments, where `request_credentials` accepts both
# spellings itself.
def _alias_baseline_azure_env() -> None:
    aliases = [
        ("AZURE_OPENAI_API_KEY", "AZURE_API_KEY"),
        ("AZURE_OPENAI_ENDPOINT", "AZURE_API_BASE"),
    ]
    for openai_name, litellm_name in aliases:
        if os.environ.get(openai_name) and not os.environ.get(litellm_name):
            os.environ[litellm_name] = os.environ[openai_name]
        if os.environ.get(litellm_name) and not os.environ.get(openai_name):
            os.environ[openai_name] = os.environ[litellm_name]


_alias_baseline_azure_env()

# Parameters that need type conversion from string env vars
INT_PARAMS = {"max_tokens", "seed", "n", "top_logprobs", "max_completion_tokens"}
FLOAT_PARAMS = {"temperature", "top_p", "frequency_penalty", "presence_penalty"}

# The parameter a provider names when the reasoning setting is what it refused.
REASONING_EFFORT_PARAM = "reasoning_effort"

# The value that switches reasoning off.
REASONING_OFF = "none"

# `/v1/chat/completions` refuses a request carrying function tools on these
# models unless reasoning is switched off explicitly: "Function tools with
# reasoning_effort are not supported for <model> in /v1/chat/completions. To use
# function tools, use /v1/responses or set reasoning_effort to 'none'." Nearly
# every LLM-as-judge evaluator here asks for its verdict through a function
# tool, so on such a model no evaluation reaches a verdict at all.
#
# An exact allowlist rather than a pattern, because the family boundary is not
# where the behavior changes: openai/gpt-5.6-sol-pro, azure/gpt-5.6-sol and
# openai/gpt-5.5-sol all accept the combination, and some reasoning models
# refuse to run with their reasoning off at all. A model joins this set once it
# has been observed to need it; one that refuses at runtime is retried with
# reasoning off and remembered in `tool_reasoning_off_models`.
TOOL_REASONING_INCOMPATIBLE_MODELS = frozenset(
    {
        "openai/gpt-5.6-luna",
        "openai/gpt-5.6-sol",
        "openai/gpt-5.6-terra",
        "openai/gpt-6-astra",
        "openai/gpt-6-luna",
        "openai/gpt-6-sol",
        "openai/gpt-6.1-sol",
        "openai/gpt-6.1-terra",
    }
)

# Models seen refusing function tools with reasoning on in this process.
tool_reasoning_off_models: set[str] = set()

# Models seen refusing any temperature but the default in this process.
temperature_pinned_models: set[str] = set()


class ToolReasoningConflictError(Exception):
    """
    A model refused a request carrying function tools because of its reasoning
    setting.

    The message is written for the person configuring the evaluator: it names
    their own model and the setting to change, and leaves the provider's own
    wording out, which talks about endpoints they do not choose.
    """

    def __init__(self, model: Optional[str] = None):
        subject = f"The evaluator model {model}" if model else "The evaluator model"
        super().__init__(
            f"{subject} does not accept function tools while its reasoning is "
            f"on, and this evaluator asks for its verdict through a function "
            f"call. Choose a different evaluator model, or set its reasoning "
            f"effort to '{REASONING_OFF}'."
        )
        self.model = model


def tool_reasoning_conflict(
    kwargs: dict, exception: BaseException
) -> Optional[ToolReasoningConflictError]:
    """
    The error to report in place of a provider rejection that is the
    tools-versus-reasoning conflict, or None when the rejection is something
    else and belongs to the caller untouched.

    Three signals, and all are required: the request carried tools, the
    rejection names the reasoning parameter, and the rejection is about tools.
    Any of them alone also describes ordinary rejections that have nothing to
    do with this, such as an unsupported reasoning value on a request that
    asked for no tools at all.
    """
    if not kwargs.get("tools"):
        return None

    message = str(exception).lower()
    if REASONING_EFFORT_PARAM not in message or "tool" not in message:
        return None

    return ToolReasoningConflictError(kwargs.get("model"))


# Models seen refusing a forced tool_choice in this process, so later calls go
# straight to "auto" instead of paying a refused round trip first.
# Example: bedrock/global.anthropic.claude-opus-5-5 refuses it on every call.
forced_tool_choice_refusers: set[str] = set()

# Sent after an answer that skipped the function the evaluator forced, or
# called it without every required field (Claude Sonnet 5 sometimes writes the
# remaining fields as markup inside the first text field).
TOOL_CALL_REMINDER = (
    "Answer only by calling the `{name}` function, with every required field "
    "({fields}) as its own argument. Write no tags or other fields inside a text field."
)


def is_forced_tool_choice(tool_choice) -> bool:
    if isinstance(tool_choice, dict):
        return True
    return tool_choice in ("required", "any")


def forced_tool_name(kwargs: dict) -> Optional[str]:
    """The one function a forced tool_choice names, or None for "any tool"."""
    tool_choice = kwargs.get("tool_choice")
    if isinstance(tool_choice, dict):
        function = tool_choice.get("function") or {}
        return function.get("name") or tool_choice.get("name")
    tools = kwargs.get("tools") or []
    if len(tools) == 1:
        return (tools[0].get("function") or {}).get("name")
    return None


def forced_tool_choice_refused(kwargs: dict, exception: BaseException) -> bool:
    """Whether the provider refused a tool_choice that forces a function:
    Claude Opus 5.5 always ('tool_choice: type "tool" and "any" are not
    supported'), Claude with thinking on ("...when tool_choice forces tool use")."""
    if not kwargs.get("tools") or not is_forced_tool_choice(kwargs.get("tool_choice")):
        return False
    message = str(exception).lower()
    if "tool_choice" not in message:
        return False
    return any(
        marker in message
        for marker in ("not supported", "thinking", "forces tool use", "not compatible")
    )


def required_fields(kwargs: dict, name: Optional[str]) -> list[str]:
    """The fields the named tool's own schema marks required."""
    for tool in kwargs.get("tools") or []:
        function = tool.get("function") or {}
        if name is None or function.get("name") == name:
            return list((function.get("parameters") or {}).get("required") or [])
    return []


def tool_calls_of(response) -> list:
    try:
        return response.choices[0].message.tool_calls or []
    except (AttributeError, IndexError, TypeError):
        return []


def calls_tool(response, name: Optional[str]) -> bool:
    tool_calls = tool_calls_of(response)
    if name is None:
        return len(tool_calls) > 0
    return any(getattr(call.function, "name", None) in (name, None) for call in tool_calls)


def calls_tool_completely(response, kwargs: dict) -> bool:
    """Whether the answer calls the forced function with a JSON object that
    carries every field the tool's schema requires."""
    name = forced_tool_name(kwargs)
    for call in tool_calls_of(response):
        called = getattr(call.function, "name", None)
        if name is not None and called not in (name, None):
            continue
        try:
            arguments = json.loads(call.function.arguments)
        except (TypeError, ValueError):
            return False
        if not isinstance(arguments, dict):
            return False
        return all(
            arguments.get(field) is not None
            for field in required_fields(kwargs, name or called)
        )
    return False


def with_reminder(kwargs: dict) -> dict:
    name = forced_tool_name(kwargs)
    reminder = {
        "role": "user",
        "content": TOOL_CALL_REMINDER.format(
            name=name or "provided",
            fields=", ".join(required_fields(kwargs, name)) or "all of them",
        ),
    }
    return {**kwargs, "messages": [*(kwargs.get("messages") or []), reminder]}


def auto_tool_choice_attempts(kwargs: dict):
    """The retries once a forced tool_choice is refused: tool_choice "auto",
    then, if that answer skipped the function or left a field out, once more
    with a reminder. Callers stop at the first complete call. A stream cannot
    be read before it is handed back, so it gets the first attempt only."""
    relaxed = {**kwargs, "tool_choice": "auto"}
    yield relaxed
    if not kwargs.get("stream"):
        yield with_reminder(relaxed)


USAGE_FIELDS = (
    "prompt_tokens",
    "completion_tokens",
    "total_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
)
# The parts of a prompt or an answer that have a price of their own.
USAGE_DETAIL_FIELDS = {
    "prompt_tokens_details": (
        "cached_tokens",
        "cache_write_tokens",
        "audio_tokens",
        "image_tokens",
        "video_tokens",
    ),
    "completion_tokens_details": (
        "reasoning_tokens",
        "audio_tokens",
        "image_tokens",
        "video_tokens",
    ),
}


def _add_token_counts(target, source, fields: tuple) -> None:
    for field in fields:
        added = getattr(source, field, None)
        if isinstance(added, int):
            setattr(target, field, (getattr(target, field, None) or 0) + added)


def _summed_details(details: list, fields: tuple):
    """One details object with the counts of every attempt that had one. The
    text count is cleared, so litellm prices as text whatever the other counts
    of the summed usage leave over."""
    present = [detail for detail in details if detail is not None]
    if not present:
        return None
    summed = copy.copy(present[0])
    for detail in present[1:]:
        _add_token_counts(summed, detail, fields)
    summed.text_tokens = None
    return summed


def with_usage_of(response, earlier: list):
    """A copy of `response` with the token usage of the `earlier` attempts
    added, so the cost read from the answer covers every call it took. The
    provider's own response and usage objects are left as they came."""
    usage = getattr(response, "usage", None)
    if usage is None or not earlier:
        return response
    combined = copy.copy(usage)
    previous_usages = [getattr(previous, "usage", None) for previous in earlier]
    for previous_usage in previous_usages:
        _add_token_counts(combined, previous_usage, USAGE_FIELDS)
    for name, fields in USAGE_DETAIL_FIELDS.items():
        details = [getattr(each, name, None) for each in (usage, *previous_usages)]
        summed_details = _summed_details(details, fields)
        if summed_details is not None:
            setattr(combined, name, summed_details)
    summed = copy.copy(response)
    summed.usage = combined
    return summed


def needs_reminder(response, kwargs: dict) -> bool:
    """A forced call that reached the function without every required field.
    An answer with no call at all (a refusal, a content filter) is not asked
    again: the reminder would not change it, and neither is a stream, which
    cannot be read before it is handed back."""
    if kwargs.get("stream"):
        return False
    if not kwargs.get("tools") or not is_forced_tool_choice(kwargs.get("tool_choice")):
        return False
    if not calls_tool(response, forced_tool_name(kwargs)):
        return False
    return not calls_tool_completely(response, kwargs)


def apply_tool_reasoning_compatibility(kwargs: dict) -> dict:
    """
    Switch reasoning off for the models that reject function tools while it is
    on, so a judge call reaches a verdict instead of a 400.

    A default and never an override, on three counts. A caller that asked for a
    specific reasoning effort keeps it and gets the provider's own answer
    rather than having its intent silently rewritten. A request carrying no
    tools is left alone, since the incompatibility is only about tools and
    reasoning is worth having on the calls that can use it. And a model that is
    neither in the allowlist nor in `tool_reasoning_off_models` (seen refusing
    in this process) is left alone, since disabling reasoning is itself
    rejected by models that only work with it on.
    """
    if kwargs.get(REASONING_EFFORT_PARAM) is not None:
        return kwargs
    if not kwargs.get("tools"):
        return kwargs
    model = kwargs.get("model")
    if model not in TOOL_REASONING_INCOMPATIBLE_MODELS and model not in tool_reasoning_off_models:
        return kwargs

    return with_reasoning_off(kwargs)


def with_reasoning_off(kwargs: dict) -> dict:
    """The request with reasoning switched off. The parameter is also named in
    allowed_openai_params: litellm does not know every new model takes a
    reasoning effort, and drop_params would strip it unsent."""
    allowed = list(kwargs.get("allowed_openai_params") or [])
    if REASONING_EFFORT_PARAM not in allowed:
        allowed.append(REASONING_EFFORT_PARAM)
    return {**kwargs, REASONING_EFFORT_PARAM: REASONING_OFF, "allowed_openai_params": allowed}


def temperature_refused(kwargs: dict, exception: BaseException) -> bool:
    """Whether the provider refused the temperature because the model only
    takes its default ("'temperature' does not support 0 with this model.
    Only the default (1) value is supported.")."""
    if kwargs.get("temperature") in (None, 1, 1.0):
        return False
    message = str(exception).lower()
    return "temperature" in message and "only the default (1)" in message


def adjusted_after_refusal(kwargs: dict, exception: BaseException) -> Optional[dict]:
    """The request to send again after a refusal the provider said how to
    avoid, or None when the refusal belongs to the caller. Each adjustment
    applies once per request, and the model is remembered so later calls are
    sent adjusted from the start. A reasoning effort the caller chose is kept."""
    model = kwargs.get("model")
    if (
        kwargs.get(REASONING_EFFORT_PARAM) is None
        and tool_reasoning_conflict(kwargs, exception) is not None
    ):
        if model:
            tool_reasoning_off_models.add(model)
        return with_reasoning_off(kwargs)
    if temperature_refused(kwargs, exception):
        if model:
            temperature_pinned_models.add(model)
        return {**kwargs, "temperature": 1.0}
    return None


# The gpt-5 models that DO accept a temperature, so the family test does not
# claim them: the image models take one, the text models do not
# (`modules/model-provider/contract/src/catalog/model-catalog.json`
# is the catalogue this was read from — 46 of the family refuse, these two accept).
#
# The exceptions are listed rather than inverting this into an allowlist of the
# 46, because the two errors are not symmetric. Pinning a model that would have
# accepted 0 costs one evaluator its determinism; missing a model that refuses
# fails the call outright and the evaluation reaches no verdict at all. New
# refusing models also appear far more often than new accepting ones, so the
# list that needs no maintenance is this one.
TEMPERATURE_UNRESTRICTED_MODEL_NAMES = frozenset(
    {
        "gpt-5-image",
        "gpt-5-image-mini",
    }
)


def is_temperature_pinned_model(model: Optional[str]) -> bool:
    """
    Whether this model accepts only its default temperature.

    Matched on the name after the provider prefix, so `openai/gpt-5-mini` and
    `azure/gpt-5-mini` answer alike.
    """
    if not model:
        return False
    name = model.split("/")[-1]
    if name in TEMPERATURE_UNRESTRICTED_MODEL_NAMES:
        return False
    return "gpt-5" in name


def apply_temperature_compatibility(
    kwargs: dict, requested_model: Optional[str] = None
) -> dict:
    """
    Pin temperature to the default for the models that accept only that value
    and reject every other with a BadRequestError ("'temperature' does not
    support 0.0 with this model. Only the default (1) value is supported."):
    the gpt-5 family by name, and any model in `temperature_pinned_models`,
    seen refusing in this process.

    drop_params cannot cover this: it strips parameters a model does not
    support at all, and these models do support temperature — they restrict
    its value. Evaluators default to temperature 0 for deterministic
    verdicts, so without this a gpt-5 judge call fails before it starts.
    Applied centrally so every evaluator and every user-configured judge
    model gets it, not only the two that carry their own guard
    (llm_answer_match, select_best_compare).

    This one IS an override, unlike apply_tool_reasoning_compatibility above:
    there, a caller's stated reasoning effort is a choice the provider can
    honor, so it is left to answer for itself. Here the stated value is one
    the provider will refuse outright, so keeping it only converts a verdict
    into a 400. The cost is real and belongs in the open — a judge on such a
    model does not run at temperature 0, so its verdicts are not reproducible
    the way the evaluator's default intends.

    `requested_model` is the model the request named before any Azure
    deployment rewrite, since a deployment's arbitrary name ("prod-judge")
    carries nothing to recognise the family by.
    """
    if not (
        is_temperature_pinned_model(kwargs.get("model"))
        or is_temperature_pinned_model(requested_model)
        or kwargs.get("model") in temperature_pinned_models
    ):
        return kwargs
    if kwargs.get("temperature") in (None, 1, 1.0):
        return kwargs
    kwargs["temperature"] = 1.0
    return kwargs


def is_claude_model(model: Optional[str]) -> bool:
    """
    Whether this model is an Anthropic Claude model, on any route.

    Matched anywhere in the string rather than after the provider prefix,
    because the routes disagree about where the name sits:
    `anthropic/claude-sonnet-4-5`, `bedrock/anthropic.claude-sonnet-4-5-v1:0`,
    `vertex_ai/claude-sonnet-4-5` and a Bedrock inference-profile ARN all
    carry it differently. No other vendor names a model "claude".
    """
    return "claude" in model.lower() if model else False


def apply_anthropic_sampling_compatibility(kwargs: dict) -> dict:
    """
    Keep only one sampling parameter for Claude models, which reject a
    request naming both with a BadRequestError ("`temperature` and `top_p`
    cannot both be specified for this model. Please use only one.").

    drop_params cannot cover this either: each parameter is supported on its
    own — the model restricts the combination. The temperature is the one
    kept, because evaluators default to temperature 0 for deterministic
    verdicts, so it is the knob their determinism actually lives in; a top_p
    riding alongside it is the one whose absence changes a verdict least.

    Applied to every Claude model rather than only the generations known to
    refuse, on the same asymmetry as the gpt-5 list above: dropping a top_p
    from a call that also names a temperature costs almost nothing on a
    model that would have accepted both, while keeping it fails the call
    outright and the evaluation reaches no verdict at all.
    """
    if not is_claude_model(kwargs.get("model")):
        return kwargs
    if kwargs.get("temperature") is None or kwargs.get("top_p") is None:
        return kwargs
    del kwargs["top_p"]
    return kwargs


def apply_output_tokens_parameter(
    kwargs: dict, requested_model: Optional[str] = None
) -> dict:
    """
    Send the output token limit under the name the catalog records for the
    model. OpenAI's reasoning models refuse `max_tokens`, and litellm renames it
    only for the models it recognises by name.

    Looked up by the model the caller named, before any Azure deployment
    rewrite, since a deployment name says nothing about the model behind it. A
    limit the caller already sent as `max_completion_tokens` is kept.
    """
    if kwargs.get("max_tokens") is None:
        return kwargs
    model = requested_model or kwargs.get("model")
    if output_tokens_parameter(model) != "max_completion_tokens":
        return kwargs

    limit = kwargs.pop("max_tokens")
    if kwargs.get("max_completion_tokens") is None:
        kwargs["max_completion_tokens"] = limit
    return kwargs


def convert_param_type(key: str, value: str):
    """Convert string env var value to proper type for litellm params."""
    if key in INT_PARAMS:
        try:
            return int(value)
        except ValueError:
            return value
    elif key in FLOAT_PARAMS:
        try:
            return float(value)
        except ValueError:
            return value
    return value


# The request env vars that resolve into litellm call arguments, by the
# model's provider prefix. This is how a request's credentials reach the call
# without anyone writing os.environ: the names mirror what litellm itself
# reads from the environment, so behavior is unchanged for credentials that
# live in the server's own environment (litellm still falls back to those on
# its own). Azure accepts both its litellm names and the AZURE_OPENAI_* names
# the platform sends; first present wins.
PROVIDER_CREDENTIAL_VARS = {
    "openai": {
        "api_key": ["OPENAI_API_KEY"],
        "api_base": ["OPENAI_BASE_URL"],
    },
    "azure": {
        "api_key": ["AZURE_API_KEY", "AZURE_OPENAI_API_KEY"],
        "api_base": ["AZURE_API_BASE", "AZURE_OPENAI_ENDPOINT"],
        "api_version": ["AZURE_API_VERSION"],
    },
    "anthropic": {"api_key": ["ANTHROPIC_API_KEY"]},
    "groq": {"api_key": ["GROQ_API_KEY"]},
    "gemini": {"api_key": ["GEMINI_API_KEY"]},
    "vertex_ai": {"vertex_credentials": ["GOOGLE_APPLICATION_CREDENTIALS"]},
    # A request carrying its own AWS credentials names them the way the
    # provider form stores them. The session token is here for temporary
    # credentials: an assumed role gives all three, and access key with secret
    # alone is rejected.
    "bedrock": {
        "aws_access_key_id": ["AWS_ACCESS_KEY_ID"],
        "aws_secret_access_key": ["AWS_SECRET_ACCESS_KEY"],
        "aws_session_token": ["AWS_SESSION_TOKEN"],
        "aws_region_name": ["AWS_REGION_NAME"],
    },
}


def _model_provider(model: str) -> str:
    # litellm treats a bare model name (no provider prefix) as openai.
    return model.split("/", 1)[0] if "/" in model else "openai"


def azure_api_version(model: str, api_version: str) -> dict:
    """The api_version call argument for an azure model, empty for any other.

    Evaluators used to pin their azure API version by writing AZURE_API_VERSION
    into os.environ; as a call argument the pin stays with the one call it
    belongs to. A request's X_LITELLM_api_version still overrides it, the same
    precedence the environment write had.
    """
    return {"api_version": api_version} if model.startswith("azure/") else {}


def request_credentials(kwargs: dict) -> None:
    """Resolve the running evaluation's env into explicit call arguments.

    Explicit arguments already on the call are kept: an evaluator that names
    its own api_version, or a test that injects a client, always wins. The
    request env fills the gaps, and whatever the request does not carry is
    left for litellm to resolve from the server's own environment, which is
    exactly where non-request credentials live.
    """
    env = current_request_env()
    if not env:
        return
    provider_vars = PROVIDER_CREDENTIAL_VARS.get(
        _model_provider(kwargs.get("model") or ""), {}
    )
    for argument, var_names in provider_vars.items():
        if kwargs.get(argument) is not None:
            continue
        for var_name in var_names:
            if env.get(var_name):
                kwargs[argument] = env[var_name]
                break


class RequestEndpointWithoutKeyError(ValueError):
    """A request named where a call goes without naming the credential sent there."""


# The call arguments that choose where a model call is sent.
ENDPOINT_ARGUMENTS = ("api_base", "base_url", "aws_bedrock_runtime_endpoint", "azure_endpoint")


def _key_arguments(model: str) -> tuple:
    provider = _model_provider(model)
    if provider == "bedrock":
        return ("aws_access_key_id", "aws_secret_access_key")
    if provider == "vertex_ai":
        return ("vertex_credentials",)
    return ("api_key",)


def _chosen_by_request(kwargs: dict, env: dict, argument: str) -> bool:
    value = kwargs.get(argument)
    supplied = {value for value in env.values() if isinstance(value, str)}
    return isinstance(value, str) and value != "" and value in supplied


def refuse_request_endpoint_without_key(kwargs: dict, env: dict) -> None:
    """The server's own credentials only ever go to endpoints the server chose."""

    def from_request(argument: str) -> bool:
        return _chosen_by_request(kwargs, env, argument)

    if not any(from_request(argument) for argument in ENDPOINT_ARGUMENTS):
        return
    if all(from_request(argument) for argument in _key_arguments(kwargs.get("model") or "")):
        return
    raise RequestEndpointWithoutKeyError(
        "A request that sets the model endpoint must also supply the credential for it"
    )


class VertexServiceAccountKeyRequiredError(ValueError):
    """Vertex AI credentials that are not the service account key the provider documents."""

    def __init__(self):
        super().__init__(
            "Vertex AI credentials must be a Google Cloud service account key in JSON"
            ' ("type": "service_account")'
        )


# The token endpoints a Google Cloud service account key names.
GOOGLE_TOKEN_URIS = frozenset(
    {"https://oauth2.googleapis.com/token", "https://accounts.google.com/o/oauth2/token"}
)


def is_service_account_key(credentials) -> bool:
    """A service account key, as JSON or already parsed, and not an OAuth client file."""
    try:
        key = json.loads(credentials) if isinstance(credentials, str) else credentials
    except ValueError:
        return False
    if not isinstance(key, dict):
        return False
    token_uri = key.get("token_uri")
    names_google_token_endpoint = "token_uri" not in key or (
        isinstance(token_uri, str) and token_uri in GOOGLE_TOKEN_URIS
    )
    return (
        key.get("type") == "service_account"
        and names_google_token_endpoint
        and "installed" not in key
        and "web" not in key
    )


# litellm reads its Vertex credentials under either name.
VERTEX_CREDENTIAL_ARGUMENTS = ("vertex_credentials", "vertex_ai_credentials")


def refuse_vertex_credentials_other_than_a_service_account_key(
    kwargs: dict, env: dict, settings_prefix: str
) -> None:
    """Checks what the caller and the request supplied, never the server's own environment.

    Runs before the server's credentials are merged into kwargs. An absent or
    empty credential is not checked here.
    """
    supplied = [kwargs.get(argument) for argument in VERTEX_CREDENTIAL_ARGUMENTS] + [
        env.get(settings_prefix + argument) for argument in VERTEX_CREDENTIAL_ARGUMENTS
    ]
    for credentials in supplied:
        if credentials is None or (isinstance(credentials, str) and not credentials.strip()):
            continue
        if not is_service_account_key(credentials):
            raise VertexServiceAccountKeyRequiredError()


# litellm falls back to server variables named like these (OPENAI_BASE_URL,
# AZURE_API_BASE, AWS_BEDROCK_RUNTIME_ENDPOINT, ...) when a call names no endpoint.
_SERVER_ENDPOINT_SUFFIXES = ("_API_BASE", "_BASE_URL", "_ENDPOINT")


def _endpoint_host(url: str) -> str:
    """An http(s) endpoint's host as the fence compares it, or "" for anything else."""
    try:
        parts = urlsplit(url.strip())
        host = parts.hostname or ""
    except ValueError:
        return ""
    return bare_host(host) if parts.scheme.lower() in ("http", "https") else ""


def _server_endpoint_hosts() -> set:
    """The hosts of the endpoints the server's own environment names."""
    return {
        _endpoint_host(value)
        for name, value in os.environ.items()
        if name.upper().endswith(_SERVER_ENDPOINT_SUFFIXES)
    }


def egress_fence(kwargs: dict, env: dict) -> Fence:
    """The fence one call runs under; a request-chosen endpoint is judged up front.

    A server-chosen endpoint is admitted by host: the one the call names, or,
    for a call that names none, those the server's environment names, which
    litellm falls back to. Every connection, redirects included, is judged again."""
    request_fence = Fence(policy=server_egress_policy())
    endpoints = [
        (argument, kwargs[argument])
        for argument in ENDPOINT_ARGUMENTS
        if isinstance(kwargs.get(argument), str) and kwargs[argument] != ""
    ]
    admitted = set() if endpoints else _server_endpoint_hosts()
    for argument, value in endpoints:
        # The engine proxy a bound call goes to was named by the app's header (ADR-203).
        if _chosen_by_request(kwargs, env, argument) and not engine_route_admits(
            value, env, kwargs.get("model")
        ):
            request_fence.judge_url(value)
        else:
            admitted.add(_endpoint_host(value))
    return Fence(policy=request_fence.policy, admitted_hosts=frozenset(admitted - {""}))


def fenced_lazy_stream(response, fence: Fence):
    """A stream litellm opens on first read opens under the call's fence too."""
    make_call = getattr(response, "make_call", None)
    if make_call is None or getattr(response, "completion_stream", None) is not None:
        return response
    if inspect.iscoroutinefunction(make_call):

        async def fenced_make_call(*args, **kwargs):
            with fence.active():
                return await make_call(*args, **kwargs)

    else:

        def fenced_make_call(*args, **kwargs):
            with fence.active():
                return make_call(*args, **kwargs)

    response.make_call = fenced_make_call
    return response


def _raise_egress_refusal(exception: Exception) -> None:
    """A refusal a client library wrapped as a connection error, raised as itself."""
    refusal = egress_refusal(exception)
    if refusal is not None and refusal is not exception:
        raise EgressDestinationRefusedError(refusal.code, str(refusal)) from exception


def azure_gateway_client(kwargs: dict, is_async: bool) -> OpenAI | AsyncOpenAI:
    """The client for an Azure API gateway call: the call's own key and no OpenAI
    organisation or project header. A call without a key is refused.
    """
    api_key = kwargs.get("api_key")
    if not isinstance(api_key, str) or not api_key.strip():
        raise RequestEndpointWithoutKeyError(
            "A request that sets the model endpoint must also supply the credential for it"
        )
    client_class = AsyncOpenAI if is_async else OpenAI
    return client_class(
        api_key=api_key,
        base_url=kwargs["api_base"],
        default_query={"api-version": kwargs["api_version"]},
        default_headers={"OpenAI-Organization": Omit(), "OpenAI-Project": Omit()},
    )


def patch_litellm_params(kwargs):
    return _patch_litellm_params(kwargs)[0]


def _patch_litellm_params(kwargs, is_async: bool = False) -> tuple[dict, Fence]:
    kwargs["drop_params"] = True
    # Caching on disk is timing out for some reason, disable it
    kwargs["cache"] = {"no-cache": True, "no-store": True}

    request_env = current_request_env()

    # Read before request_credentials fills the key from the request's env.
    call_api_key = kwargs.get("api_key")
    request_credentials(kwargs)
    refuse_vertex_credentials_other_than_a_service_account_key(
        kwargs, request_env, "X_LITELLM_"
    )

    # The server environment is the fallback for vertex, after the request env
    # had its turn through the table above and only when the caller named
    # nothing. Reading it for any other provider would attach credentials that
    # the call has no use for.
    if (
        kwargs.get("vertex_credentials") is None
        and _model_provider(kwargs.get("model") or "") == "vertex_ai"
    ):
        google_credentials = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
        if google_credentials is not None:
            kwargs["vertex_credentials"] = google_credentials

    # X_LITELLM_* variables are litellm call arguments by name. The server's
    # own environment provides the baseline and the request env overrides it,
    # the same precedence get_env gives every other variable.
    for key, value in {**os.environ, **request_env}.items():
        if key.startswith("X_LITELLM_") and not key.startswith(
            "X_LITELLM_EMBEDDINGS_"
        ):
            replaced_key = key.replace("X_LITELLM_", "")
            # check if key is all uppercase, likely not a litellm key and got here by accident
            if replaced_key.isupper():
                continue
            kwargs[replaced_key] = convert_param_type(replaced_key, value)

    if "extra_headers" in kwargs and isinstance(kwargs["extra_headers"], str):
        kwargs["extra_headers"] = json.loads(kwargs["extra_headers"])
    # A gateway call takes only the key named for it, never one the env filled in. A key the
    # server's own environment names is kept; the check below still refuses it for an endpoint
    # the request chose.
    gateway_call = request_env.get("X_LITELLM_use_azure_gateway") or kwargs.get("use_azure_gateway")
    named_key = request_env.get("X_LITELLM_api_key") or os.environ.get("X_LITELLM_api_key")
    if gateway_call and call_api_key is None and not named_key:
        kwargs.pop("api_key", None)
    refuse_request_endpoint_without_key(kwargs, request_env)
    # Before the azure rewrite below, which moves api_base into a client object.
    fence = egress_fence(kwargs, request_env)

    # Azure patches. Kept before the rewrite: a deployment name is arbitrary
    # ("prod-judge"), so after this block there is nothing left in the model
    # string to recognise a family by.
    requested_model = kwargs.get("model")
    deployment_name = request_env.get("AZURE_DEPLOYMENT_NAME") or os.environ.get(
        "AZURE_DEPLOYMENT_NAME"
    )
    if (
        deployment_name is not None
        and "model" in kwargs
        and kwargs["model"].startswith("azure/")
    ):
        kwargs["model"] = "azure/" + deployment_name

    if "use_azure_gateway" in kwargs:
        kwargs["model"] = kwargs["model"].replace("azure/", "")

        if "/openai/" in kwargs["api_base"]:
            if not kwargs["api_base"].endswith("/"):
                kwargs["api_base"] += "/"

            if "/deployments" not in kwargs["api_base"]:
                kwargs["api_base"] += "deployments/"

            kwargs["api_base"] += kwargs["model"]

        kwargs["client"] = azure_gateway_client(kwargs, is_async)

        del kwargs["api_base"]
        del kwargs["use_azure_gateway"]

    # Last, so that an operator's X_LITELLM_reasoning_effort counts as an
    # explicit choice and the azure rewrites above have already settled
    # which model the request actually names.
    kwargs = apply_tool_reasoning_compatibility(kwargs)
    # Same position for the same reason: the model name is now final, and an
    # explicit X_LITELLM_temperature has landed — a value the model refuses
    # is normalized rather than sent to fail.
    kwargs = apply_temperature_compatibility(
        kwargs, requested_model=requested_model
    )
    # Same position again: both sampling knobs have landed by now, wherever
    # each came from — an evaluator argument or a request's X_LITELLM_*
    # setting — so this is the first point the conflict is even visible.
    kwargs = apply_anthropic_sampling_compatibility(kwargs)
    # The limit can arrive from an evaluator argument or a request's
    # X_LITELLM_max_tokens, so this too waits until both have landed.
    kwargs = apply_output_tokens_parameter(kwargs, requested_model=requested_model)

    return kwargs, fence


def patch_litellm_embedding_params(kwargs):
    return _patch_litellm_embedding_params(kwargs)[0]


def _patch_litellm_embedding_params(kwargs) -> tuple[dict, Fence]:
    kwargs["drop_params"] = True

    request_env = current_request_env()

    embeddings_deployment = request_env.get(
        "AZURE_EMBEDDINGS_DEPLOYMENT_NAME"
    ) or os.environ.get("AZURE_EMBEDDINGS_DEPLOYMENT_NAME")
    if embeddings_deployment is not None:
        kwargs["model"] = "azure/" + embeddings_deployment

    request_credentials(kwargs)
    refuse_vertex_credentials_other_than_a_service_account_key(
        kwargs, request_env, "X_LITELLM_EMBEDDINGS_"
    )

    for key, value in {**os.environ, **request_env}.items():
        if key.startswith("X_LITELLM_EMBEDDINGS_"):
            replaced_key = key.replace("X_LITELLM_EMBEDDINGS_", "")
            # check if key is all uppercase, likely not a litellm key and got here by accident
            if replaced_key.isupper():
                continue
            kwargs[replaced_key] = convert_param_type(replaced_key, value)

    if "extra_headers" in kwargs and isinstance(kwargs["extra_headers"], str):
        kwargs["extra_headers"] = json.loads(kwargs["extra_headers"])
    refuse_request_endpoint_without_key(kwargs, request_env)

    return kwargs, egress_fence(kwargs, request_env)


# The unpatched litellm entry points. Tests replace these to capture the
# final call arguments after every patch above has been applied; nothing else
# should touch them.
originals: dict = {}


def patch_litellm_on_import() -> None:
    """Patch litellm the moment anything imports it; litellm itself loads only
    when an evaluator uses it."""
    when_imported("litellm", lambda _litellm: patch_litellm())


def patch_litellm():
    # Importing litellm here can run this function through the import hook first.
    import litellm
    import litellm.cost_calculator

    if originals:
        return
    # litellm loads .env at import, so the server environment can be fuller now.
    _alias_baseline_azure_env()
    install_egress_fence()
    # aiohttp keeps its own DNS cache and connection pool, which the fence cannot
    # judge; httpx connections are pinned and judged before every write.
    litellm.disable_aiohttp_transport = True
    register_langwatch_model_pricing()
    originals["completion"] = litellm.completion
    originals["acompletion"] = litellm.acompletion
    originals["embedding"] = litellm.embedding
    originals["completion_cost"] = litellm.cost_calculator.completion_cost

    def complete_with_auto_tool_choice(args, kwargs):
        responses = []
        for attempt in auto_tool_choice_attempts(kwargs):
            responses.append(originals["completion"](*args, **attempt))
            if calls_tool_completely(responses[-1], kwargs):
                break
        return with_usage_of(responses[-1], responses[:-1])

    async def acomplete_with_auto_tool_choice(args, kwargs):
        responses = []
        for attempt in auto_tool_choice_attempts(kwargs):
            responses.append(await originals["acompletion"](*args, **attempt))
            if calls_tool_completely(responses[-1], kwargs):
                break
        return with_usage_of(responses[-1], responses[:-1])

    def complete_forced(args, kwargs):
        response = originals["completion"](*args, **kwargs)
        if not needs_reminder(response, kwargs):
            return response
        return with_usage_of(originals["completion"](*args, **with_reminder(kwargs)), [response])

    async def acomplete_forced(args, kwargs):
        response = await originals["acompletion"](*args, **kwargs)
        if not needs_reminder(response, kwargs):
            return response
        retry = await originals["acompletion"](*args, **with_reminder(kwargs))
        return with_usage_of(retry, [response])

    def complete(args, kwargs):
        if kwargs.get("model") in forced_tool_choice_refusers and is_forced_tool_choice(
            kwargs.get("tool_choice")
        ):
            return complete_with_auto_tool_choice(args, kwargs)
        try:
            return complete_forced(args, kwargs)
        except Exception as exception:
            if not forced_tool_choice_refused(kwargs, exception):
                raise
            forced_tool_choice_refusers.add(kwargs.get("model"))
            return complete_with_auto_tool_choice(args, kwargs)

    async def acomplete(args, kwargs):
        if kwargs.get("model") in forced_tool_choice_refusers and is_forced_tool_choice(
            kwargs.get("tool_choice")
        ):
            return await acomplete_with_auto_tool_choice(args, kwargs)
        try:
            return await acomplete_forced(args, kwargs)
        except Exception as exception:
            if not forced_tool_choice_refused(kwargs, exception):
                raise
            forced_tool_choice_refusers.add(kwargs.get("model"))
            return await acomplete_with_auto_tool_choice(args, kwargs)

    def patched_completion(*args, **kwargs):
        requested_model = kwargs.get("model")
        kwargs, fence = _patch_litellm_params(kwargs)
        kwargs = without_redirects_for_engine_credential(kwargs, is_async=False)
        while True:
            try:
                with fence.active():
                    response = complete(args, kwargs)
                record_usage(requested_model, response)
                return fenced_lazy_stream(response, fence)
            except Exception as exception:
                _raise_egress_refusal(exception)
                adjusted = adjusted_after_refusal(kwargs, exception)
                if adjusted is None:
                    conflict = tool_reasoning_conflict(kwargs, exception)
                    if conflict is not None:
                        raise conflict from exception
                    raise
                kwargs = adjusted

    litellm.completion = patched_completion

    async def patched_acompletion(*args, **kwargs):
        requested_model = kwargs.get("model")
        # Judging a request-chosen endpoint may look its name up: off the event loop.
        kwargs, fence = await anyio.to_thread.run_sync(_patch_litellm_params, kwargs, True)
        kwargs = without_redirects_for_engine_credential(kwargs, is_async=True)
        while True:
            try:
                with fence.active():
                    response = await acomplete(args, kwargs)
                record_usage(requested_model, response)
                return fenced_lazy_stream(response, fence)
            except Exception as exception:
                _raise_egress_refusal(exception)
                adjusted = adjusted_after_refusal(kwargs, exception)
                if adjusted is None:
                    conflict = tool_reasoning_conflict(kwargs, exception)
                    if conflict is not None:
                        raise conflict from exception
                    raise
                kwargs = adjusted

    litellm.acompletion = patched_acompletion

    def patched_embedding(*args, **kwargs):
        requested_model = kwargs.get("model")
        kwargs, fence = _patch_litellm_embedding_params(kwargs)
        kwargs = without_redirects_for_engine_credential(kwargs, is_async=False)
        try:
            with fence.active():
                response = originals["embedding"](*args, **kwargs)
        except Exception as exception:
            _raise_egress_refusal(exception)
            raise
        record_usage(requested_model, response)
        return response

    litellm.embedding = patched_embedding

    # Fail silently if completion_cost fails
    def patched_completion_cost(*args, **kwargs):
        try:
            return originals["completion_cost"](*args, **kwargs)
        except Exception as e:
            warnings.warn(f"Failed to calculate completion_cost: {e}")
            return None

    litellm.cost_calculator.completion_cost = patched_completion_cost
