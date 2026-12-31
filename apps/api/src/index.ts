import { createApp } from "./app.js";
import { processSendJob, runCampaignTick } from "./campaigns/sending.js";
import { runAutomationTick } from "./automations/engine.js";
import { runAnniversaryTick } from "./automations/anniversaries.js";
import { runCrmTick } from "./crm/run.js";
import { runCrmWriteTick } from "./crm/writes.js";
import { runRegistrationPullTick } from "./mastr/photovate-docs.js";
import { runAdsTick } from "./ads/sync.js";
import { runConversionTick } from "./ads/conversions.js";
import { runScoringTick } from "./scoring/engine.js";
import { runEnrichmentTick } from "./enrichment/engine.js";
import { runWebVisitCleanupTick } from "./web/visits.js";
import { runBackupTick } from "./backup/auto.js";
import { runWhatsAppAutoTick } from "./whatsapp/icebreakers.js";
import { runWhatsAppNotifyTick } from "./whatsapp/notify.js";
import { runWhatsAppMediaTick } from "./whatsapp/media.js";
import { runWhatsAppConsentTick } from "./whatsapp/consent.js";
import { runTeamNotifyTick } from "./notify/tick.js";
import { runAppointmentTick } from "./appointments/sync.js";
import type { Env, SendJob } from "./env.js";

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      (async () => {
        // Zuerst der (leichte) Newsletter-Takt: geplante Newsletter starten, hängende Päckchen neu einreihen.
        await runCampaignTick(env).catch((e: unknown) => {
          console.error("Newsletter-Takt fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // WhatsApp-Eisbrecher früh im Takt: automatische Antwort möglichst schnell (Anfrage danach für Scoring/Automationen).
        await runWhatsAppAutoTick(env).catch((e: unknown) => {
          console.error("WhatsApp-Eisbrecher fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // Einwilligung: Knopf-Antworten/„Stopp“ auswerten, Bestätigungsanfragen nach Formular senden.
        await runWhatsAppConsentTick(env).catch((e: unknown) => {
          console.error("WhatsApp-Einwilligung fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        await runWhatsAppMediaTick(env).catch((e: unknown) => {
          console.error("WhatsApp-Dateien fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        await runWhatsAppNotifyTick(env).catch((e: unknown) => {
          console.error("WhatsApp-Benachrichtigung fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        await runTeamNotifyTick(env).catch((e: unknown) => {
          console.error("Persönliche Benachrichtigungen fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // Lead-Scoring vor den Automationen: „heiß“-Ereignisse werden so im selben Takt aufgenommen.
        await runScoringTick(env).catch((e: unknown) => {
          console.error("Lead-Scoring fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        await runEnrichmentTick(env).catch((e: unknown) => {
          console.error("Anreicherung fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // Einmal am Tag: Geburtstage und Anlagen-Jahrestage als Ereignisse für die Automationen.
        await runAnniversaryTick(env).catch((e: unknown) => {
          console.error("Jahrestage fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        await runAutomationTick(env).catch((e: unknown) => {
          console.error("Automationen-Takt fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        await runAdsTick(env).catch((e: unknown) => {
          console.error("Werbe-Abruf fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        await runConversionTick(env).catch((e: unknown) => {
          console.error("Conversion-Rückmeldung fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // Registrierungsbestätigungen aus den Photovate-Dokumenten (Standard aus, nur lesend).
        await runRegistrationPullTick(env).catch((e: unknown) => {
          console.error("MaStR-Dokumente aus Photovate fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // Schreiben nach Photovate (Standard aus) vor dem Abgleich: so liest der Abgleich die Änderungen gleich zurück.
        await runCrmWriteTick(env).catch((e: unknown) => {
          console.error("Photovate-Schreiben fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // Alte Website-Besuche löschen (Aufbewahrungsfrist aus den Einstellungen).
        await runWebVisitCleanupTick(env).catch((e: unknown) => {
          console.error("Website-Besuche aufräumen fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // Terminbestätigungen: Photovate-Kalender lesen (alle 5 Minuten), Vorschläge zur Freigabe – sendet nie selbst.
        await runAppointmentTick(env).catch((e: unknown) => {
          console.error("Termin-Abgleich fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        await runCrmTick(env).catch((e: unknown) => {
          console.error("Photovate-Abgleich fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
        // Nächtliche Datensicherung nach R2 (in Etappen, zuletzt – stört so keinen anderen Takt).
        await runBackupTick(env).catch((e: unknown) => {
          console.error("Datensicherung fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        });
      })(),
    );
  },
  /** Newsletter-Versand: je Queue-Nachricht ein Päckchen Empfänger (siehe campaigns/sending.ts). */
  async queue(batch, env) {
    if (env.WORKER_ROLE === "public") {
      batch.retryAll();
      return;
    }
    for (const msg of batch.messages) {
      try {
        const r = await processSendJob(env, msg.body);
        if (r.action === "retry") msg.retry({ delaySeconds: r.delaySeconds });
        else msg.ack();
      } catch (e) {
        console.error("Newsletter-Päckchen fehlgeschlagen:", e instanceof Error ? e.message : String(e));
        msg.retry({ delaySeconds: 60 });
      }
    }
  },
} satisfies ExportedHandler<Env, SendJob>;
