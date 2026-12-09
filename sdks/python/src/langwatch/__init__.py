from warnings import warn
from ._lazy import lazy_attribute

# Eager: `login` names both this function and its submodule, and a lazy export would
# lose to the submodule once anything imported `langwatch.login` first.
from .login import login
from .state import get_api_key, get_endpoint
from .__version__ import __version__

# Imported eagerly rather than lazily like the facades: a webhook receiver
# verifies a delivery inside a request handler and never calls setup(), and
# the module costs nothing to import, being standard library only.
from .api_errors import (
    LangWatchApiAuthenticationError,
    LangWatchApiConflictError,
    LangWatchApiError,
    LangWatchApiNotFoundError,
    LangWatchApiPlanLimitError,
    LangWatchApiServerError,
    LangWatchApiValidationError,
)
from .webhook_signature import (
    WEBHOOK_DELIVERY_ID_HEADER,
    WEBHOOK_EVENT_ID_HEADER,
    WEBHOOK_SIGNATURE_DEFAULT_TOLERANCE_SECONDS,
    WEBHOOK_SIGNATURE_HEADER,
    WebhookSignatureExpiredError,
    WebhookSignatureHeaderError,
    WebhookSignatureMismatchError,
    WebhookSignatureVerificationError,
    verify_webhook_signature,
)


# Type hints for IntelliSense (only imported for typing)
from typing import TYPE_CHECKING

# Type hints for IntelliSense (only imported for typing)
if TYPE_CHECKING:
    from .telemetry.tracing import trace
    from .telemetry.sampling import sampling_rate
    from .telemetry.context import get_current_trace, get_current_span
    from .telemetry.span import span
    from .utils.initialization import ensure_setup, setup
    from .prompts.types import FetchPolicy
    from .agent import AgentCall, AgentReply, Message, Param, connect_agent
    from langwatch import agent
    import langwatch.evaluations as evaluations
    import langwatch.experiment as experiment
    import langwatch.workflow as workflow
    import langwatch.evaluation as evaluation  # Deprecated, use experiment
    import langwatch.dataset as dataset
    import langwatch.dspy as dspy
    import langwatch.langchain as langchain
    from .prompts.prompt_facade import PromptsFacade
    from .evaluators.evaluator_api_service import EvaluatorApiService
    from .agents import AgentsFacade
    from .scenarios import ScenariosFacade
    from .suites import SuitesFacade
    from .run_plans import RunPlansFacade
    from .test_suites import TestSuitesFacade
    from .triggers import TriggersFacade
    from .workflows import WorkflowsFacade
    from .dashboards import DashboardsFacade
    from .analytics_reports import AnalyticsReportsFacade
    from .annotations import AnnotationsFacade
    from .graphs import GraphsFacade
    from .model_providers import ModelProvidersFacade
    from .analytics import AnalyticsFacade
    from .traces import TracesFacade
    from .monitors import MonitorsFacade
    from .virtual_keys import VirtualKeysFacade
    from .gateway_budgets import GatewayBudgetsFacade
    from .spend_events import SpendEventsFacade
    from .webhooks import WebhooksFacade
    from .secrets import SecretsFacade
    from .teams import TeamsFacade
    from .projects import ProjectsFacade

    # Type hint for the prompts service specifically
    # required to get the instance typing correct
    prompts: PromptsFacade
    evaluators: EvaluatorApiService
    agents: AgentsFacade
    scenarios: ScenariosFacade
    suites: SuitesFacade
    run_plans: RunPlansFacade
    test_suites: TestSuitesFacade
    triggers: TriggersFacade
    workflows: WorkflowsFacade
    dashboards: DashboardsFacade
    analytics_reports: AnalyticsReportsFacade
    annotations: AnnotationsFacade
    graphs: GraphsFacade
    model_providers: ModelProvidersFacade
    analytics: AnalyticsFacade
    traces: TracesFacade
    monitors: MonitorsFacade
    virtual_keys: VirtualKeysFacade
    gateway_budgets: GatewayBudgetsFacade
    spend_events: SpendEventsFacade
    webhooks: WebhooksFacade
    secrets: SecretsFacade
    teams: TeamsFacade
    projects: ProjectsFacade


# Resolved on first use, so `import langwatch` stays cheap: the code sandbox imports
# `langwatch.agent._connector_block` cold for every connector block it runs (ADR-226).
_LAZY_ATTRIBUTES = {
    "trace": ".telemetry.tracing",
    "sampling_rate": ".telemetry.sampling",
    "get_current_trace": ".telemetry.context",
    "get_current_span": ".telemetry.context",
    "span": ".telemetry.span",
    "ensure_setup": ".utils.initialization",
    "setup": ".utils.initialization",
    "FetchPolicy": ".prompts.types",
    "AgentCall": ".agent",
    "AgentReply": ".agent",
    "Message": ".agent",
    "Param": ".agent",
    "connect_agent": ".agent",
}

# Lazy loading configuration
_LAZY_MODULES = {
    "braids": "langwatch.braids",
    "evaluations": "langwatch.evaluations",
    "experiment": "langwatch.experiment",
    "workflow": "langwatch.workflow",
    "evaluation": "langwatch.evaluation",  # Deprecated, use experiment
    "dataset": "langwatch.dataset",
    "dspy": "langwatch.dspy",  # Special handling
    "langchain": "langwatch.langchain",  # Special handling
}


# Mapping of facade attribute names to their (module_path, class_name) for lazy instantiation
_LAZY_FACADES = {
    "prompts": (".prompts.prompt_facade", "PromptsFacade"),
    "evaluators": (".evaluators.evaluator_api_service", "EvaluatorApiService"),
    "agents": (".agents", "AgentsFacade"),
    "scenarios": (".scenarios", "ScenariosFacade"),
    "suites": (".suites", "SuitesFacade"),
    "run_plans": (".run_plans", "RunPlansFacade"),
    "test_suites": (".test_suites", "TestSuitesFacade"),
    "triggers": (".triggers", "TriggersFacade"),
    "workflows": (".workflows", "WorkflowsFacade"),
    "dashboards": (".dashboards", "DashboardsFacade"),
    "analytics_reports": (".analytics_reports", "AnalyticsReportsFacade"),
    "annotations": (".annotations", "AnnotationsFacade"),
    "graphs": (".graphs", "GraphsFacade"),
    "model_providers": (".model_providers", "ModelProvidersFacade"),
    "analytics": (".analytics", "AnalyticsFacade"),
    "traces": (".traces", "TracesFacade"),
    "monitors": (".monitors", "MonitorsFacade"),
    "virtual_keys": (".virtual_keys", "VirtualKeysFacade"),
    "gateway_budgets": (".gateway_budgets", "GatewayBudgetsFacade"),
    "spend_events": (".spend_events", "SpendEventsFacade"),
    "webhooks": (".webhooks", "WebhooksFacade"),
    "secrets": (".secrets", "SecretsFacade"),
    "cache": (".cache", "CacheFacade"),
    "teams": (".teams", "TeamsFacade"),
    "projects": (".projects", "ProjectsFacade"),
}


def __getattr__(name: str):
    if name == "endpoint":
        return get_endpoint()
    if name == "api_key":
        return get_api_key()
    if name in _LAZY_MODULES:
        if name == "dspy":
            return _get_dspy()
        elif name == "langchain":
            return _get_langchain()
        else:
            # Regular module import
            import importlib

            module = importlib.import_module(_LAZY_MODULES[name])
            # Cache it in the module globals for subsequent access
            globals()[name] = module
            return module
    elif name in _LAZY_FACADES:
        import importlib

        module_path, class_name = _LAZY_FACADES[name]
        module = importlib.import_module(module_path, package=__name__)
        facade_cls = getattr(module, class_name)
        svc = facade_cls.from_global()
        globals()[name] = svc  # Cache for subsequent access
        return svc

    return lazy_attribute(
        package=__name__, namespace=globals(), attributes=_LAZY_ATTRIBUTES, name=name
    )


def _get_dspy():
    if hasattr(_get_dspy, "_cached"):
        return _get_dspy._cached

    dspy_available = False
    try:
        import dspy as original_dspy

        dspy_available = True
    except AttributeError as err:
        import pydantic

        if pydantic.__version__.startswith("1."):
            warn(
                "LangWatch detected installed DSPy, however DSPy is not compatible with pydantic 1.x. Please upgrade to pydantic 2.x to use LangWatch DSPy."
            )
        else:
            raise err
    except ImportError:
        pass

    result = None
    if dspy_available:
        try:
            from langwatch.dspy import langwatch_dspy

            result = langwatch_dspy
        except ImportError:
            warn(
                "DSPy seems to be installed but we couldn't import langwatch.dspy, please check your dspy dependency installation."
            )

    _get_dspy._cached = result
    globals()["dspy"] = result
    return result


def _get_langchain():
    if hasattr(_get_langchain, "_cached"):
        return _get_langchain._cached

    langchain_available = False
    try:
        import langchain as original_langchain

        langchain_available = True
    except ImportError:
        pass

    result = None
    if langchain_available:
        try:
            import langwatch.langchain as langwatch_langchain

            result = langwatch_langchain
        except ImportError:
            warn(
                "LangChain seems to be installed but we couldn't import langwatch.langchain, please check your langchain dependency installation."
            )

    _get_langchain._cached = result
    globals()["langchain"] = result
    return result


__all__ = [
    "setup",
    "trace",
    "span",
    "login",
    "endpoint",
    "api_key",
    "__version__",
    "sampling_rate",
    "ensure_setup",
    "get_current_trace",
    "get_current_span",
    "experiment",
    "workflow",
    "evaluation",  # Deprecated, use experiment
    "dataset",
    "evaluations",
    "braids",
    "langchain",
    "dspy",
    "FetchPolicy",
    "connect_agent",
    "AgentCall",
    "AgentReply",
    "Message",
    "Param",
    "agent",
    "agents",
    "scenarios",
    "suites",
    "run_plans",
    "test_suites",
    "triggers",
    "workflows",
    "dashboards",
    "analytics_reports",
    "annotations",
    "graphs",
    "model_providers",
    "analytics",
    "traces",
    "virtual_keys",
    "gateway_budgets",
    "spend_events",
    "webhooks",
    "secrets",
    "cache",
    "monitors",
    "teams",
    "projects",
    "verify_webhook_signature",
    "WebhookSignatureVerificationError",
    "WebhookSignatureHeaderError",
    "WebhookSignatureExpiredError",
    "WebhookSignatureMismatchError",
    "WEBHOOK_SIGNATURE_HEADER",
    "WEBHOOK_SIGNATURE_DEFAULT_TOLERANCE_SECONDS",
    "WEBHOOK_DELIVERY_ID_HEADER",
    "WEBHOOK_EVENT_ID_HEADER",
    "LangWatchApiError",
    "LangWatchApiValidationError",
    "LangWatchApiAuthenticationError",
    "LangWatchApiPlanLimitError",
    "LangWatchApiNotFoundError",
    "LangWatchApiConflictError",
    "LangWatchApiServerError",
]
