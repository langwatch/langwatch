import { Config, type ConfigOf, isSaas, publicBaseUrl } from "@langwatch/config";

/** The shared deployment origin its platform links are built on, and whether this is Cloud. */
export const monitorConfig = Config.define(() => ({
  publicBaseUrl,
  isSaas,
}));

export type MonitorServerConfig = ConfigOf<typeof monitorConfig>;
