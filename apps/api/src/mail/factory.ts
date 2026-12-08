import type { Env } from "../env.js";
import type { MailProvider } from "./mail-provider.js";
import { SesMailProvider } from "./ses-provider.js";

export function createMailProvider(env: Env): MailProvider {
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) {
    throw new Error("AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY sind nicht gesetzt.");
  }
  return new SesMailProvider({
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    region: env.SES_REGION || "eu-central-1",
    configurationSet: env.SES_CONFIGURATION_SET,
  });
}
