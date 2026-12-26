import crypto from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

export type Role = "user" | "psychologist" | "scholar" | "admin" | "superadmin";
export interface Caller {
  id: string;
  role: Role;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

// the gateway strips client-sent identity headers and sets these from a verified JWT
export function callerOf(req: FastifyRequest): Caller | null {
  const id = req.headers["x-user-id"];
  if (typeof id !== "string" || !id) return null;
  const role = (req.headers["x-user-role"] as Role | undefined) ?? "user";
  return { id, role };
}

export function requireCaller(req: FastifyRequest, roles?: Role[]): Caller {
  const c = callerOf(req);
  if (!c) throw new HttpError(401, "unauthenticated");
  if (roles && !roles.includes(c.role)) throw new HttpError(403, "forbidden");
  return c;
}

export const isAdmin = (c: Caller) => c.role === "admin" || c.role === "superadmin";

export function requireAdmin(req: FastifyRequest): Caller {
  const c = requireCaller(req);
  if (!isAdmin(c)) throw new HttpError(403, "admin_only");
  return c;
}

// /internal/* is only for other services; constant-time compare of the shared token
export function requireInternal(req: FastifyRequest): void {
  const expected = process.env.INTERNAL_SERVICE_TOKEN ?? "";
  const got = req.headers["x-internal-token"];
  if (!expected || typeof got !== "string" || got.length !== expected.length) throw new HttpError(401, "internal_only");
  if (!crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected))) throw new HttpError(401, "internal_only");
}

export function errorHandler(err: Error & { statusCode?: number; validation?: unknown }, req: FastifyRequest, reply: FastifyReply) {
  if (err instanceof HttpError) return reply.code(err.status).send({ error: err.code, message: err.message });
  if (err.validation) return reply.code(400).send({ error: "invalid_request", message: err.message });
  if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: "bad_request", message: err.message });
  req.log.error({ err }, "unhandled error");
  return reply.code(500).send({ error: "internal_error" });
}
