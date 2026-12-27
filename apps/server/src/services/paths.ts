import { join } from "node:path";

import type { LangwatchPaths } from "../shared/paths.ts";

export type ServiceName =
  | "postgres"
  | "redis"
  | "clickhouse"
  | "nlpgo"
  | "aigateway"
  | "go"
  | "langwatch"
  | "langyagent";

export type ServicePaths = {
  log(name: ServiceName): string;
  pid(name: ServiceName): string;
  redisConf: string;
  clickhouseConfigDir: string;
};

export function servicePaths(p: LangwatchPaths): ServicePaths {
  const root = p.root;
  return {
    log: (name) => join(p.logs, `${name}.log`),
    pid: (name) => join(root, "run", `${name}.pid`),
    redisConf: join(root, "data", "redis", "redis.conf"),
    clickhouseConfigDir: join(root, "data", "clickhouse", "config"),
  };
}
