"""LangEvals prices LLM calls from LangWatch's own model catalog, and never
downloads LiteLLM's price list. No API keys and no network."""

import json
import os
import socket
import subprocess
import sys

import litellm
from litellm.cost_calculator import cost_per_token

from langevals_core.model_pricing import (
    PRICING_DIR_ENV,
    load_catalog,
    pricing_dir,
    register_langwatch_model_pricing,
    to_litellm_cost_map,
)


def write_catalog(directory, name, models):
    (directory / name).write_text(json.dumps({"models": models}))


def model(model_id, input_cost, output_cost, **extra):
    return {
        "id": model_id,
        "provider": model_id.split("/", 1)[0],
        "mode": extra.pop("mode", "chat"),
        "pricing": {
            "inputCostPerToken": input_cost,
            "outputCostPerToken": output_cost,
            **extra,
        },
    }


class TestToLitellmCostMap:
    def test_maps_prices_and_cache_fields(self):
        cost_map = to_litellm_cost_map(
            {
                "acme/acme-model-1": model(
                    "acme/acme-model-1",
                    0.001,
                    0.002,
                    inputCacheReadPerToken=0.0001,
                    inputCacheWritePerToken=0.0003,
                )
            }
        )

        assert cost_map == {
            "acme/acme-model-1": {
                "litellm_provider": "acme",
                "mode": "chat",
                "input_cost_per_token": 0.001,
                "output_cost_per_token": 0.002,
                "cache_read_input_token_cost": 0.0001,
                "cache_creation_input_token_cost": 0.0003,
            }
        }

    def test_skips_aliases_unsupported_modes_and_unpriced_models(self):
        unpriced = model("acme/unpriced", 0.1, 0.1)
        unpriced["pricing"] = {}
        cost_map = to_litellm_cost_map(
            {
                "~acme/alias": model("~acme/alias", 0.1, 0.1),
                "acme/image": model("acme/image", 0.1, 0.1, mode="image"),
                "acme/unpriced": unpriced,
                "acme/embed": model("acme/embed", 0.1, 0, mode="embedding"),
            }
        )

        assert list(cost_map) == ["acme/embed"]

    # @scenario "LangEvals never registers a router's negative rate with LiteLLM"
    def test_skips_a_router_priced_at_minus_one(self):
        cost_map = to_litellm_cost_map(
            {
                "acme/router": model("acme/router", -1, -1),
                "acme/priced": model("acme/priced", 0.001, 0.002, inputCacheReadPerToken=-1),
            }
        )

        assert list(cost_map) == ["acme/priced"]
        assert "cache_read_input_token_cost" not in cost_map["acme/priced"]

    # @scenario "LangEvals never registers a router's negative rate with LiteLLM"
    def test_skips_a_negative_rate_in_a_long_context_tier(self):
        cost_map = to_litellm_cost_map(
            {
                "acme/tiered": model(
                    "acme/tiered",
                    1e-7,
                    5e-7,
                    tiers=[
                        {
                            "promptTokensAbove": 100000,
                            "inputCostPerToken": -1,
                            "outputCostPerToken": 2.5e-6,
                        }
                    ],
                )
            }
        )

        entry = cost_map["acme/tiered"]
        assert "input_cost_per_token_above_100000_tokens" not in entry
        assert entry["output_cost_per_token_above_100000_tokens"] == 2.5e-6

    # @scenario "LangEvals never registers a router's negative rate with LiteLLM"
    def test_the_app_catalog_registers_no_negative_rate(self, monkeypatch):
        monkeypatch.delenv(PRICING_DIR_ENV, raising=False)
        directory = pricing_dir()
        assert directory is not None, "the app catalog should be found in a checkout"
        catalog = load_catalog(directory)
        routers = [
            model_id
            for model_id, entry in catalog.items()
            if entry["pricing"].get("inputCostPerToken", 0) < 0
        ]
        assert routers, "the app catalog should list at least one router"

        cost_map = to_litellm_cost_map(catalog)

        assert not set(routers) & set(cost_map)
        negative = [
            f"{model_id}.{field}"
            for model_id, entry in cost_map.items()
            for field, rate in entry.items()
            if isinstance(rate, (int, float)) and rate < 0
        ]
        assert negative == []


class TestRegisterLangwatchModelPricing:
    # @scenario "LangEvals prices model calls from the LangWatch model catalog"
    def test_overlay_wins_and_litellm_prices_from_it(self, tmp_path, monkeypatch):
        write_catalog(
            tmp_path,
            "model-catalog.json",
            {"acme/acme-model-1": model("acme/acme-model-1", 0.5, 0.5)},
        )
        write_catalog(
            tmp_path,
            "model-catalog.overlay.json",
            {"acme/acme-model-1": model("acme/acme-model-1", 0.001, 0.002)},
        )
        monkeypatch.setenv(PRICING_DIR_ENV, str(tmp_path))

        assert register_langwatch_model_pricing() == 1
        entry = litellm.model_cost["acme/acme-model-1"]
        assert entry["input_cost_per_token"] == 0.001
        assert entry["output_cost_per_token"] == 0.002

    # @scenario "LangEvals prices model calls from the LangWatch model catalog"
    def test_the_app_catalog_prices_a_known_model(self, monkeypatch):
        monkeypatch.delenv(PRICING_DIR_ENV, raising=False)
        directory = pricing_dir()
        assert directory is not None, "the app catalog should be found in a checkout"
        pricing = load_catalog(directory)["openai/gpt-5-mini"]["pricing"]

        assert register_langwatch_model_pricing() > 100
        prompt, completion = cost_per_token(
            model="openai/gpt-5-mini", prompt_tokens=1000, completion_tokens=1000
        )

        assert prompt == pricing["inputCostPerToken"] * 1000
        assert completion == pricing["outputCostPerToken"] * 1000


    def test_maps_long_context_tiers_to_litellm_threshold_keys(self):
        cost_map = to_litellm_cost_map(
            {
                "anthropic/claude-haiku-5-5": model(
                    "anthropic/claude-haiku-5-5",
                    1e-7,
                    5e-7,
                    tiers=[
                        {
                            "promptTokensAbove": 100000,
                            "inputCostPerToken": 5e-7,
                            "outputCostPerToken": 2.5e-6,
                            "inputCacheReadPerToken": 5e-8,
                        }
                    ],
                )
            }
        )

        entry = cost_map["anthropic/claude-haiku-5-5"]
        assert entry["input_cost_per_token_above_100000_tokens"] == 5e-7
        assert entry["output_cost_per_token_above_100000_tokens"] == 2.5e-6
        assert entry["cache_read_input_token_cost_above_100000_tokens"] == 5e-8

    def test_the_app_catalog_prices_a_long_haiku_prompt_at_its_tier(self, monkeypatch):
        monkeypatch.delenv(PRICING_DIR_ENV, raising=False)
        assert register_langwatch_model_pricing() > 100

        short, _ = cost_per_token(
            model="anthropic/claude-haiku-5-5", prompt_tokens=100000, completion_tokens=0
        )
        long, _ = cost_per_token(
            model="anthropic/claude-haiku-5-5", prompt_tokens=150000, completion_tokens=0
        )

        assert short == 100000 * 1e-7
        assert long == 150000 * 5e-7


class TestOfflineDefaults:
    def run(self, env):
        code = (
            "import os, langevals_core.offline_defaults;"
            "print(os.environ['LITELLM_LOCAL_MODEL_COST_MAP'], os.environ['RAGAS_DO_NOT_TRACK'])"
        )
        return subprocess.run(
            [sys.executable, "-c", code],
            env={**os.environ, **env},
            capture_output=True,
            text=True,
            check=True,
        ).stdout.split()

    # @scenario "LangEvals never downloads the LiteLLM price list"
    def test_never_downloads_the_litellm_price_list(self):
        assert self.run({"LITELLM_LOCAL_MODEL_COST_MAP": "False"})[0] == "True"

    # @scenario "LangEvals sends no RAGAS analytics unless the operator opts in"
    def test_ragas_analytics_are_off_unless_opted_in(self):
        env = {k: v for k, v in os.environ.items() if k != "RAGAS_DO_NOT_TRACK"}
        code = (
            "import os, langevals_core.offline_defaults;"
            "print(os.environ['RAGAS_DO_NOT_TRACK'])"
        )
        default = subprocess.run(
            [sys.executable, "-c", code], env=env, capture_output=True, text=True, check=True
        ).stdout.strip()

        assert default == "true"
        assert self.run({"RAGAS_DO_NOT_TRACK": "false"})[1] == "false"

    # @scenario "LangEvals does not wait for the public suffix list"
    def test_does_not_wait_for_the_public_suffix_list(self):
        env = {k: v for k, v in os.environ.items() if k != "TLDEXTRACT_CACHE_TIMEOUT"}
        code = (
            "import os, langevals_core.offline_defaults;"
            "print(os.environ['TLDEXTRACT_CACHE_TIMEOUT'])"
        )

        def timeout(extra):
            return subprocess.run(
                [sys.executable, "-c", code],
                env={**env, **extra},
                capture_output=True,
                text=True,
                check=True,
            ).stdout.strip()

        assert float(timeout({})) <= 0.5
        assert timeout({"TLDEXTRACT_CACHE_TIMEOUT": "3"}) == "3"

        # A server that accepts the connection and never answers, as a blocked
        # network that drops packets does. Without the default this lookup hangs.
        with socket.create_server(("127.0.0.1", 0)) as silent:
            lookup = (
                "import langevals_core.offline_defaults, tldextract;"
                "extract = tldextract.TLDExtract(cache_dir=None, suffix_list_urls=["
                f"'http://127.0.0.1:{silent.getsockname()[1]}/list']);"
                "print(extract('mail.example.co.uk').suffix)"
            )
            answer = subprocess.run(
                [sys.executable, "-c", lookup],
                env=env,
                capture_output=True,
                text=True,
                check=True,
                timeout=30,
            )
        assert answer.stdout.strip() == "co.uk"
