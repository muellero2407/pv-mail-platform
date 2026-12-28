import type { CrmAdapter } from "@pv/shared";
import type { JWTVerifyGetKey } from "jose";
import type { Env } from "./env.js";
import type { MailProvider } from "./mail/mail-provider.js";
import type { CertFetcher } from "./sns/verify.js";
import type { TurnstileVerifier } from "./doi/turnstile.js";
import type { Account } from "./auth/users.js";

export interface AccessUser {
  email: string;
  sub: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { user: AccessUser; account: Account };
};

/** Austauschbare Abhängigkeiten (für Tests). */
export interface AppDeps {
  accessKeys?: (env: Env) => JWTVerifyGetKey;
  mailProvider?: (env: Env) => MailProvider;
  fetchSnsCert?: CertFetcher;
  confirmSnsSubscription?: (subscribeUrl: string) => Promise<void>;
  /** CRM-Adapter statt Photovate (Tests). */
  crmAdapter?: (env: Env) => CrmAdapter;
  /** Turnstile-Prüfung (Tests). */
  verifyTurnstile?: TurnstileVerifier;
  /** Abrufe bei der Meta Graph API (Tests). */
  metaFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Abrufe bei Google Ads / Meta Marketing API (Tests). */
  adsFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Schreibende Abrufe bei Photovate (Tests). */
  crmFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Abruf von Video-Vorschaubildern (Tests). */
  videoFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Abruf der Kartenquelle (Protomaps) für die eigene Hintergrundkarte (Tests). */
  mapFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Abrufe bei der WhatsApp Cloud API (Tests). */
  whatsappFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Google Gemini für den Blog (Tests). */
  geminiFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** OpenAI (ChatGPT) für den Blog (Tests). */
  openaiFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Anstoß zum Neuaufbau der Website (Tests). */
  websiteFetch?: (input: string, init?: RequestInit) => Promise<Response>;
}
