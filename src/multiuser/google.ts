import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { newToken } from "./auth.js";
import { firebaseGoogleIdentity, managedAuth } from "./managed-auth.js";

const clientId = process.env.GOOGLE_CLIENT_ID;
const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
export const googleEnabled = Boolean(managedAuth && clientId && clientSecret);

export function googleRoutes(
  app: FastifyInstance,
  origin: URL,
  createSession: (req: FastifyRequest, reply: FastifyReply, identity: { localId: string; email: string }) => Promise<void>,
) {
  const secure = origin.protocol === "https:";
  if (!googleEnabled) return;
  const callback = new URL("/api/auth/google/callback", origin).href;
  const name = secure ? "__Host-jobhunter-google" : "jobhunter-google";
  const cookie = (value: string, maxAge: number) =>
    `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

  let attemptsInFlight = 0;

  app.get("/api/auth/google", async (_req, reply) => {
    const state = newToken();
    const verifier = newToken();
    const target = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    target.search = new URLSearchParams({
      client_id: clientId!, redirect_uri: callback, response_type: "code", scope: "openid email",
      state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return reply.header("Set-Cookie", cookie(`${state}.${verifier}`, 600)).redirect(target.href);
  });

  app.get<{ Querystring: { code?: string; state?: string } }>("/api/auth/google/callback", async (req, reply) => {
    const { code, state } = req.query;
    const value = req.headers.cookie?.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(name + "="))?.slice(name.length + 1);
    reply.header("Set-Cookie", cookie("", 0));
    const match = /^([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(value ?? "");
    if (!match || typeof code !== "string" || code.length > 4096 || typeof state !== "string" || !/^[a-f0-9]{64}$/.test(state) ||
        !timingSafeEqual(Buffer.from(match[1]!), Buffer.from(state))) {
      return reply.redirect("/login?google=cancelado");
    }
    if (attemptsInFlight >= 4) return reply.redirect("/login?google=indisponivel");
    attemptsInFlight++;
    try {
      const response = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({
          client_id: clientId!, client_secret: clientSecret!, redirect_uri: callback, code,
          code_verifier: match[2]!, grant_type: "authorization_code",
        }),
      });
      const result = await response.json() as { id_token?: string };
      const identity = response.ok && result.id_token && await firebaseGoogleIdentity(result.id_token, origin.origin);
      if (!identity) return reply.redirect("/login?google=indisponivel");
      await createSession(req, reply, identity);
      return reply.redirect("/painel");
    } catch {
      console.warn("[auth] Não foi possível concluir a entrada pelo Google.");
      return reply.redirect("/login?google=indisponivel");
    } finally {
      attemptsInFlight--;
    }
  });
}
