import pino from "pino";

// boot-time logger; fastify's own request logger takes over once the app is built
export const logger = pino({ level: process.env.LOG_LEVEL ?? "info", base: { service: "payment-service" } });
