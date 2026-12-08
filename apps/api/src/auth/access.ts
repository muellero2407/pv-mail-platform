import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../env.js";
import type { AppEnv } from "../types.js";

/**
 * Prüft das von Cloudflare Access ausgestellte JWT.
 * https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 *
 * - Header `Cf-Access-Jwt-Assertion` (bevorzugt) oder Cookie `CF_Authorization`
 * - Signatur gegen JWKS von https://<team>/cdn-cgi/access/certs
 * - `iss` = https://<team>, `aud` = AUD-Tag der Access-Anwendung, `exp` gültig
 * Fehlt die Konfiguration, wird jede Anfrage abgelehnt (fail closed).
 */
const jwksCache = new Map<string, JWTVerifyGetKey>();

export function remoteAccessKeys(env: Env): JWTVerifyGetKey {
  const team = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  let jwks = jwksCache.get(team);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
    jwksCache.set(team, jwks);
  }
  return jwks;
}

export function normalizeTeamDomain(value: string): string {
  return value.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

export function accessAuth(getKeys: (env: Env) => JWTVerifyGetKey = remoteAccessKeys): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const env = c.env;

    // Lokale Entwicklung ohne Access: nur bei ENVIRONMENT=development UND localhost.
    const host = new URL(c.req.url).hostname;
    if (env.ENVIRONMENT === "development" && env.DEV_ACCESS_EMAIL && (host === "localhost" || host === "127.0.0.1")) {
      c.set("user", { email: env.DEV_ACCESS_EMAIL, sub: "dev" });
      return next();
    }

    if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
      return c.json({ error: "access_not_configured" }, 503);
    }
    const token = c.req.header("cf-access-jwt-assertion") ?? getCookie(c, "CF_Authorization");
    if (!token) return c.json({ error: "unauthorized" }, 401);

    try {
      const team = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
      const { payload } = await jwtVerify(token, getKeys(env), {
        issuer: `https://${team}`,
        audience: env.ACCESS_AUD,
        algorithms: ["RS256"],
      });
      const email = typeof payload.email === "string" ? payload.email : null;
      if (!email || !payload.sub) return c.json({ error: "unauthorized" }, 401);
      c.set("user", { email, sub: payload.sub });
    } catch {
      return c.json({ error: "unauthorized" }, 401);
    }
    return next();
  };
}
