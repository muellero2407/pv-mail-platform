/**
 * Cloudflare Turnstile: serverseitige Prüfung des Tokens (Siteverify).
 * Ohne Secret-Key wird jede Anfrage abgelehnt (fail closed).
 */
export type TurnstileVerifier = (secret: string | undefined, token: string, ip: string | null) => Promise<boolean>;

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export const verifyTurnstile: TurnstileVerifier = async (secret, token, ip) => {
  if (!secret || !token || token.length > 2048) return false;
  const body = new FormData();
  body.append("secret", secret);
  body.append("response", token);
  if (ip) body.append("remoteip", ip);
  try {
    const res = await fetch(SITEVERIFY, { method: "POST", body, redirect: "manual" });
    if (!res.ok) return false;
    const data = (await res.json()) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
};
