/**
 * The two LangWatch models rows: the owner's answer, read as one verdict with one reason.
 * Every reason is a setting someone chose, so it reads not checked, as the Connect row does.
 * Spec: specs/self-hosting/checkup/checkup.feature
 */
import type { ConnectServiceAccess } from "@langwatch/enterprise-licensing-contract";
import type { SelfHostedJudgeAccess } from "@langwatch/instant-eval-contract";
import { CHECKUP_DOCS, type CheckVerdict } from "@langwatch/ops-contract";

const TURN_CONNECT_ON =
  "Whoever runs the install turns Connect on (unset LANGWATCH_CONNECT_DISABLED) and allows outbound HTTPS to LangWatch.";

const JUDGE_REASONS: Readonly<
  Record<Exclude<SelfHostedJudgeAccess, "available">, { detail: string; fix: string }>
> = {
  not_in_license: {
    detail: "This organization's license does not include the Instant Evals judge.",
    fix: "An admin can activate a license that includes it in Settings, License.",
  },
  switched_off: {
    detail: "The Instant Evals judge is switched off for this organization.",
    fix: "An admin can switch it back on in Settings, Connect.",
  },
  not_connected: {
    detail:
      "This install judges through LangWatch, but cannot reach it with this license: Connect is switched off, or a license just switched on has not reached the judge yet.",
    fix: `${TURN_CONNECT_ON} A license switched on a moment ago takes up to a minute; open the checkup again then.`,
  },
  ask_operator: {
    detail: "This install is set to judge Instant Evals without LangWatch's model.",
    fix: "Ask whoever runs the install to set the Instant Evals judge to LangWatch.",
  },
};

const MANAGED_MODELS_REASONS: Readonly<
  Record<Exclude<ConnectServiceAccess, "available">, { detail: string; fix: string }>
> = {
  not_in_license: {
    detail: "This organization's license does not include managed models.",
    fix: "An admin can activate a license that includes them in Settings, License.",
  },
  switched_off: {
    detail: "Managed models are switched off for this organization.",
    fix: "An admin can switch them back on in Settings, Connect.",
  },
  not_connected: {
    detail: "Connect is switched off for this install, so it cannot use managed models.",
    fix: TURN_CONNECT_ON,
  },
};

export function langWatchJudgeVerdict(access: SelfHostedJudgeAccess): CheckVerdict {
  if (access === "available") {
    return {
      outcome: "verified",
      detail: "Instant Evals are judged by LangWatch's model, through Connect.",
    };
  }
  return { outcome: "unchecked", ...JUDGE_REASONS[access], docsPath: CHECKUP_DOCS.connect };
}

export function langWatchManagedModelsVerdict(access: ConnectServiceAccess): CheckVerdict {
  if (access === "available") {
    return {
      outcome: "verified",
      detail: "Managed models are available to this organization, through Connect.",
    };
  }
  return {
    outcome: "unchecked",
    ...MANAGED_MODELS_REASONS[access],
    docsPath: CHECKUP_DOCS.connect,
  };
}
