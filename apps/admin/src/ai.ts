/** Gemeinsam für Blog und Newsletter: KI-Anbieter und ihre Fehlermeldungen. */
import type { AiProvider } from "@pv/shared";

export type Provider = AiProvider;
export const PROVIDER: Record<Provider, string> = { gemini: "Gemini", chatgpt: "ChatGPT" };

export const AI_ERRORS: Record<string, string> = {
  ai_not_configured: "Der Gemini-Schlüssel ist noch nicht hinterlegt.",
  ai_key: "Google lehnt den Gemini-Schlüssel ab. Bitte Schlüssel und Zahlungsart in Google AI Studio prüfen.",
  ai_quota: "Google nimmt gerade keine Anfragen an: Guthaben aufgebraucht oder Limit erreicht. Bitte in Google AI Studio nachsehen.",
  ai_blocked: "Gemini hat dazu nichts geliefert. Bitte anders formulieren.",
  ai_failed: "Gemini hat nicht richtig geantwortet. Bitte noch einmal versuchen.",
  ai_model: "Dieses Modell ist für Ihren Schlüssel nicht verfügbar. Bitte unter Einstellungen > KI-Texte ein anderes wählen.",
  ai_daily_limit: "Das Tageslimit für KI-Aufrufe ist erreicht. Morgen geht es weiter.",
};
export const AI_ERRORS_CHATGPT: Record<string, string> = {
  ai_key: "OpenAI lehnt den Schlüssel ab. Bitte den Schlüssel auf platform.openai.com prüfen.",
  ai_quota: "Bei OpenAI ist das Guthaben aufgebraucht oder ein Limit erreicht. Bitte auf platform.openai.com nachsehen.",
  ai_blocked: "ChatGPT hat dazu nichts geliefert. Bitte anders formulieren.",
  ai_failed: "ChatGPT hat nicht richtig geantwortet. Bitte noch einmal versuchen.",
};
