/**
 * "What are the most valuable things we can set up for you today?": a
 * multi-pick card grid whose order carries meaning — the first pick is next.
 */
import { Box, chakra, Flex, Grid, Text } from "@langwatch/design-system/primitives";
import {
  GUIDED_PATH_DESCRIPTIONS,
  GUIDED_PATH_TITLES,
  type GuidedPath,
} from "@langwatch/onboarding-contract";
import { useEffect, useState } from "react";
import { useAnalytics } from "react-contextual-analytics";

import { useFrozenOnceTyped } from "../../behavior/use-frozen-once-typed.ts";
import { valueSegments } from "../../model/copy.ts";
import { guidedPathsOffered } from "../../model/offered-guided-paths.ts";
import { LangWatchLogoTile } from "./langwatch-logo-tile.tsx";
import { NextButton } from "./next-button.tsx";
import { TakeoverRow } from "./takeover-row.tsx";
import { Typewriter } from "./typewriter.tsx";

/** Models draws the LangWatch mark instead of an image. */
const PATH_ICONS: Record<Exclude<GuidedPath, "models">, string> = {
  llmops: "/images/onboarding/guided/icon-evals.png",
  coding: "/images/external-icons/claude-code.svg",
  gateway: "/images/onboarding/guided/icon-gateway.png",
  governance: "/images/onboarding/guided/icon-governance.png",
};

function PathTile({ id }: { id: GuidedPath }) {
  if (id === "models") return <LangWatchLogoTile />;
  return (
    <Flex
      w="40px"
      h="40px"
      flexShrink={0}
      align="center"
      justify="center"
      overflow="hidden"
      borderRadius="12px"
      bg="bg.muted"
    >
      <chakra.img src={PATH_ICONS[id]} alt="" w="28px" h="28px" objectFit="contain" />
    </Flex>
  );
}

/**
 * Fills the slot Next takes once something is picked, so the page never just ends. Part of the
 * LangWatch Models offer: with it off the screen is exactly what it was before.
 */
function PickHint({
  typed,
  offered,
  picked,
}: {
  typed: boolean;
  offered: boolean;
  picked: number;
}) {
  if (!typed || !offered || picked > 0) return null;
  return (
    <Flex position="absolute" top={8} left={0} h="42px" align="center">
      <Text textStyle="label" color="fg.subtle" data-testid="value-hint">
        Pick at least one to continue.
      </Text>
    </Flex>
  );
}

export function ValueScreen({
  firstName,
  target,
  initialPicks = [],
  modelsOffered = false,
  fading,
  onNext,
}: {
  /** Absent when the account has no name: the question then leaves it out. */
  firstName: string | undefined;
  /** Who this is for: the organization name, or "you". */
  target: string;
  initialPicks?: GuidedPath[];
  /** LangWatch Models is offered as a fifth card; frozen once the question has typed. */
  modelsOffered?: boolean;
  fading: boolean;
  onNext: (paths: GuidedPath[]) => void;
}) {
  const { emit } = useAnalytics();
  const [typed, setTyped] = useState(false);
  const [picks, setPicks] = useState<GuidedPath[]>(initialPicks);
  // A flag that answers late must not make a card pop in, so the list is fixed once typed.
  const offered = useFrozenOnceTyped({ value: modelsOffered || initialPicks.includes("models") });
  const cards = guidedPathsOffered({ modelsOffered: offered.current });

  useEffect(() => {
    emit("viewed", "value");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const segments = valueSegments({ name: firstName, target });

  const toggle = (id: GuidedPath) => {
    setPicks((current) => {
      if (current.includes(id)) {
        emit("deselected", "path", { path: id });
        return current.filter((p) => p !== id);
      }
      emit("selected", "path", { path: id, order: current.length + 1 });
      return [...current, id];
    });
  };

  return (
    <TakeoverRow fading={fading} maxWidth={720}>
      <Box minH="84px" textStyle="takeoverQuestion" color="fg" data-testid="value-line">
        <Typewriter
          segments={segments}
          speed={26}
          onDone={() => {
            setTyped(true);
            offered.freeze();
          }}
        />
      </Box>
      <Grid
        mt={7}
        templateColumns={{ base: "minmax(0, 1fr)", md: "repeat(2, minmax(0, 1fr))" }}
        gap={3}
        transition="all 0.5s ease"
        opacity={typed ? 1 : 0}
        transform={typed ? "translateY(0)" : "translateY(12px)"}
        pointerEvents={typed ? "auto" : "none"}
        aria-hidden={!typed}
        data-testid="value-cards"
      >
        {cards.map((id) => {
          const order = picks.indexOf(id);
          const picked = order >= 0;
          return (
            <chakra.button
              key={id}
              type="button"
              aria-pressed={picked}
              aria-label={GUIDED_PATH_TITLES[id]}
              onClick={() => toggle(id)}
              position="relative"
              gridColumn={id === "models" ? "1 / -1" : undefined}
              display="flex"
              alignItems="flex-start"
              gap={3}
              textAlign="left"
              borderRadius="16px"
              border="1px solid"
              borderColor={picked ? "orange.muted" : "border"}
              bg={picked ? "orange.subtle/60" : "bg.panel/85"}
              backdropFilter="blur(4px)"
              px={4}
              py={4}
              pr={10}
              cursor="pointer"
              transition="all 0.15s ease"
              _hover={{
                transform: "translateY(-2px)",
                boxShadow: "0 8px 28px var(--chakra-colors-takeover-lift)",
                borderColor: picked ? "orange.muted" : "fg",
              }}
            >
              <Flex
                position="absolute"
                top="14px"
                right="14px"
                w="20px"
                h="20px"
                align="center"
                justify="center"
                borderRadius="6px"
                border="1px solid"
                borderColor={picked ? "takeover.badge" : "border.emphasized"}
                bg={picked ? "takeover.badge" : "bg.panel"}
                color={picked ? "fg.onColor" : "transparent"}
                textStyle="takeoverBadge"
                transition="all 0.15s ease"
                data-testid={`pick-order-${id}`}
              >
                {picked ? order + 1 : ""}
              </Flex>
              <PathTile id={id} />
              <Box minW={0}>
                {id === "models" ? (
                  <Flex align="center" gap={2}>
                    <Text textStyle="takeoverCardTitle" color="fg">
                      {GUIDED_PATH_TITLES[id]}
                    </Text>
                    <Text
                      as="span"
                      textStyle="takeoverBadge"
                      color="orange.fg"
                      bg="orange.subtle"
                      borderRadius="6px"
                      px={1.5}
                    >
                      New
                    </Text>
                  </Flex>
                ) : (
                  <Text textStyle="takeoverCardTitle" color="fg">
                    {GUIDED_PATH_TITLES[id]}
                  </Text>
                )}
                <Text mt={0.5} textStyle="takeoverCardBody" color="fg.muted">
                  {GUIDED_PATH_DESCRIPTIONS[id]}
                </Text>
              </Box>
            </chakra.button>
          );
        })}
      </Grid>
      <Box position="relative">
        <NextButton
          show={picks.length > 0}
          onClick={() => {
            emit("clicked", "next", { screen: "value", paths: picks });
            onNext(picks);
          }}
        />
        <PickHint typed={typed} offered={offered.current} picked={picks.length} />
      </Box>
    </TakeoverRow>
  );
}
