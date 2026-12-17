import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Config } from "../config.ts";
import { ApiError, badRequest, errorBody, notFound } from "../errors.ts";
import { AuditLog } from "../audit.ts";
import { Settings } from "../settings.ts";
import { AuthService, type OtpDelivery } from "../auth/service.ts";
import { Catalogue, NETWORKS } from "../catalogue/catalogue.ts";

// Plain Node http (zero runtime deps) for the skeleton. Modular services
// (auth/catalogue/...) are framework-agnostic, so swapping in Fastify/NestJS
// later only touches this file. See README justification.

export interface App {
  server: Server;
  auth: AuthService;
  catalogue: Catalogue;
  audit: AuditLog;
  settings: Settings;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) throw new Error("not object");
    return parsed as Record<string, unknown>;
  } catch {
    throw badRequest("JSON_INVALID");
  }
}
function send(res: ServerResponse, status: number, body: object, requestId: string): void {
  res.writeHead(status, { "content-type": "application/json", "x-request-id": requestId });
  res.end(JSON.stringify(body));
}
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

export function createApp(config: Config, deliverOtp?: OtpDelivery): App {
  const audit = new AuditLog();
  const settings = new Settings();
  const auth = new AuthService(config, audit, deliverOtp);
  const catalogue = new Catalogue();

  const server = createServer(async (req, res) => {
    const requestId = crypto.randomUUID();
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    try {
      // Public: health only (+ auth entry points below). Everything else = login wall.
      if (method === "GET" && (path === "/health" || path === "/v1/health")) {
        return send(res, 200, { ok: true, service: "omoodata-backend", version: "0.1.0", time: new Date().toISOString() }, requestId);
      }
      if (method === "POST" && path === "/v1/auth/signup") {
        const b = await readJson(req);
        const result = await auth.signup({ name: str(b.name), phone: str(b.phone), email: str(b.email), password: str(b.password) });
        return send(res, 201, result, requestId);
      }
      if (method === "POST" && path === "/v1/auth/login") {
        const b = await readJson(req);
        return send(res, 200, await auth.login({ identifier: str(b.identifier), password: str(b.password) }), requestId);
      }
      if (method === "POST" && path === "/v1/auth/refresh") {
        const b = await readJson(req);
        return send(res, 200, { tokens: auth.refreshTokens(str(b.refresh_token) ?? "") }, requestId);
      }
      if (method === "POST" && path === "/v1/auth/logout") {
        const b = await readJson(req);
        auth.logout(str(b.refresh_token) ?? "");
        return send(res, 200, { ok: true }, requestId);
      }
      if (method === "POST" && path === "/v1/auth/password-recovery/request") {
        const b = await readJson(req);
        return send(res, 200, auth.requestPasswordRecovery(str(b.identifier) ?? ""), requestId);
      }
      if (method === "POST" && path === "/v1/auth/password-recovery/reset") {
        const b = await readJson(req);
        return send(res, 200, await auth.resetPassword({ identifier: str(b.identifier), otp: str(b.otp), new_password: str(b.new_password) }), requestId);
      }

      // ---- Login wall: valid Bearer access token required below ----
      const header = req.headers.authorization ?? "";
      const user = auth.authenticate(header.startsWith("Bearer ") ? header.slice(7) : null);

      if (method === "GET" && path === "/v1/me") {
        return send(res, 200, { user: auth.publicUser(user) }, requestId);
      }
      if (method === "GET" && path === "/v1/catalogue/networks") {
        return send(res, 200, { networks: NETWORKS }, requestId);
      }
      if (method === "GET" && path === "/v1/catalogue/plans") {
        const network = url.searchParams.get("network") ?? undefined;
        return send(res, 200, { plans: catalogue.listPlans(network) }, requestId);
      }
      if (method === "POST" && path === "/v1/catalogue/quote") {
        const b = await readJson(req);
        // override_reason is admin-only; customers cannot override margin block.
        const override = user.role === "admin" || user.role === "owner" ? str(b.override_reason) : undefined;
        return send(res, 200, { quote: catalogue.quote({ plan_id: str(b.plan_id), recipient_phone: str(b.recipient_phone), payment_method: str(b.payment_method), override_reason: override }) }, requestId);
      }
      if (method === "GET" && path === "/v1/settings") {
        return send(res, 200, { settings: settings.all() }, requestId);
      }
      throw notFound();
    } catch (err) {
      if (err instanceof ApiError) return send(res, err.status, errorBody(err, requestId), requestId);
      console.error(requestId, err);
      return send(res, 500, errorBody(new ApiError(500, "INTERNAL", "error.validation"), requestId), requestId);
    }
  });

  return { server, auth, catalogue, audit, settings };
}
