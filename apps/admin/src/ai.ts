/** Gemeinsam für Blog und Newsletter: KI-Anbieter und ihre Fehlermeldungen. */
import type { AiProvider } from "@pv/shared";
import { request } from "./api";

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

/** Bild aus der Gemini-Antwort (Base64) als Datei. */
export async function geminiImage(prompt: string): Promise<File> {
  const data = await request<{ steps?: { type?: string; content?: { type?: string; data?: string; mime_type?: string }[] }[] }>("/api/admin/blog/ai/image", { method: "POST", body: JSON.stringify({ prompt }) });
  const img = (data.steps ?? [])
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? [])
    .filter((c) => c.type === "image" && c.data)
    .at(-1);
  if (!img?.data) throw new Error(AI_ERRORS.ai_blocked);
  const type = img.mime_type ?? "image/jpeg";
  const bytes = Uint8Array.from(atob(img.data), (ch) => ch.charCodeAt(0));
  return new File([bytes], `KI-Bild.${type === "image/png" ? "png" : "jpg"}`, { type });
}
