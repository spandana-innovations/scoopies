import pino from "pino";
import { config } from "../config";

export const logger = pino(
  config.isProduction
    ? { level: "info" }
    : {
        level: "debug",
        transport: {
          target: "pino-pretty",
          options: { colorize: true, translateTime: "SYS:HH:MM:ss" },
        },
      }
);

export type Logger = typeof logger;
