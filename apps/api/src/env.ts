export interface SendJob {
  campaignId: string;
  messageIds: string[];
}

export interface Env {
  DB: D1Database;
  /** Newsletter-Bilder (R2, EU). Optional, bis der Bucket angelegt ist. */
  IMAGES?: R2Bucket;
  /** Automatische Datensicherung (R2 `pv-mail-backups`, EU, nur Admin-Worker). Optional, bis der Bucket angelegt ist. */
  BACKUPS?: R2Bucket;
  /** Dateien aus WhatsApp (R2 `pv-mail-whatsapp`, EU, nicht öffentlich, nur Admin-Worker). Optional, bis der Bucket angelegt ist. */
  WA_MEDIA?: R2Bucket;
  /** Versand-Queue (nur Admin-Worker). Nachrichten: { campaignId, messageIds }. */
  SEND_QUEUE?: Queue<SendJob>;
  /** Empfänger je Queue-Nachricht (Standard 10; Free-Tarif: ~10 ms CPU je Aufruf). */
  SEND_BATCH_SIZE?: string;
  /** "off" schaltet Öffnungs-/Klickmessung im Newsletter-Versand ab. */
  TRACKING?: string;
  /** "off" = keine utm_-Parameter an eigenen Website-Links. */
  UTM_TAGGING?: string;
  /** Zusätzliche eigene Domains für UTM (kommagetrennt), neben FORM_ALLOWED_ORIGINS. */
  UTM_HOSTS?: string;
  /** Höchstzahl Automations-Schritte je Minuten-Takt (Standard 8). */
  AUTOMATION_STEPS_PER_TICK?: string;
  ASSETS: Fetcher;

  ENVIRONMENT: string;
  /** "admin" (hinter Cloudflare Access) oder "public" (nur /u, /webhooks, /api/health). */
  WORKER_ROLE?: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** Nur bei ENVIRONMENT=development wirksam: lokaler Login ohne Access. */
  DEV_ACCESS_EMAIL?: string;

  PUBLIC_BASE_URL: string;
  /** Adresse des Admin-Cockpits für Links in Team-Mails (nur Admin-Worker). */
  ADMIN_BASE_URL?: string;
  MAIL_FROM_ADDRESS: string;
  MAIL_FROM_NAME: string;
  MAIL_REPLY_TO?: string;

  SES_REGION: string;
  SES_CONFIGURATION_SET?: string;
  SNS_ALLOWED_TOPIC_ARNS: string;

  /** Photovate PV2 (Supabase/PostgREST), nur Admin-Worker. */
  PHOTOVATE_REST_URL?: string;
  /** Öffentlicher Anon-Key aus der Photovate-Doku (kein Geheimnis). */
  PHOTOVATE_ANON_KEY?: string;
  /** Abgleich in Etappen: Datensätze je Seite (Standard 250) und Etappen je Aufruf (Standard 1). */
  SYNC_PAGE_SIZE?: string;
  SYNC_STEPS_PER_TICK?: string;

  /** Anmeldeformular (Double-Opt-in): erlaubte Website-Origins, kommagetrennt (https://www.example.de). */
  FORM_ALLOWED_ORIGINS?: string;
  /** Cloudflare Turnstile: öffentlicher Site-Key (kein Geheimnis). */
  TURNSTILE_SITE_KEY?: string;
  /** Link zur Datenschutzerklärung (im Formular und in der Bestätigungs-Mail). */
  PRIVACY_POLICY_URL?: string;
  /** Optional: eigener Einwilligungstext; sonst Standardtext aus src/doi/texts.ts. */
  NEWSLETTER_CONSENT_TEXT?: string;
  /** E-Mail-Adresse(n) des Teams für Benachrichtigungen über neue Leads (kommagetrennt). Leer = keine Benachrichtigung. */
  LEAD_NOTIFY_EMAIL?: string;
  /** Meta Graph API-Version für den Lead-Abruf, z. B. "v27.0". */
  META_GRAPH_VERSION?: string;
  /** Google Ads API-Version für das Werbe-Cockpit, z. B. "v26". */
  GOOGLE_ADS_API_VERSION?: string;
  /** Werbe-Cockpit: Uhrzeit (deutsche Zeit, 0–23), ab der der tägliche Abruf läuft. Standard 6. */
  ADS_SYNC_HOUR?: string;
  /** Optional: nur Leads dieser Facebook-Seiten annehmen (Seiten-IDs, kommagetrennt). Leer = alle. */
  META_PAGE_IDS?: string;

  // Secrets
  AWS_ACCESS_KEY_ID?: string;
  AWS_SECRET_ACCESS_KEY?: string;
  UNSUBSCRIBE_SECRET?: string;
  PHOTOVATE_API_TOKEN?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Schlüssel aus dem Google-Ads-Lead-Formular (google_key); mehrere kommagetrennt (Schlüsselwechsel). Nur Public-Worker. */
  GOOGLE_ADS_LEAD_KEY?: string;
  /** Schlüssel für Website-Anfragen von Servern (Header x-lead-key), mehrere kommagetrennt. Nur Public-Worker. */
  LANDINGPAGE_LEAD_KEY?: string;
  /** Meta Lead Ads: App-Geheimnis (Signatur X-Hub-Signature-256), mehrere kommagetrennt. Nur Public-Worker. */
  META_APP_SECRET?: string;
  /** Meta Lead Ads: selbst gewählter Prüftext („Verifizierungstoken“ im Webhook-Setup). Nur Public-Worker. */
  META_VERIFY_TOKEN?: string;
  /** Meta Lead Ads: dauerhaftes Zugriffstoken (Systemnutzer bzw. Seite) mit leads_retrieval. Nur Public-Worker. */
  META_PAGE_ACCESS_TOKEN?: string;
  /** WhatsApp Cloud API: Systemnutzer-Token (whatsapp_business_messaging, whatsapp_business_management). Nur Admin-Worker. */
  WHATSAPP_ACCESS_TOKEN?: string;
  /** WhatsApp: ID der Telefonnummer („Phone number ID“, keine Telefonnummer). Beide Worker (Var). */
  WHATSAPP_PHONE_NUMBER_ID?: string;
  /** WhatsApp: ID des WhatsApp-Business-Kontos (Vorlagen, Verbindungsprüfung). Var. */
  WHATSAPP_BUSINESS_ACCOUNT_ID?: string;
  /** WhatsApp: Graph-Version (Standard wie META_GRAPH_VERSION). Var. */
  WHATSAPP_GRAPH_VERSION?: string;
  /** WhatsApp-Webhook: App-Geheimnis der App mit WhatsApp (sonst META_APP_SECRET), mehrere kommagetrennt. Nur Public-Worker. */
  WHATSAPP_APP_SECRET?: string;
  /** WhatsApp-Webhook: selbst gewählter Prüftext (Verify token). Nur Public-Worker. */
  WHATSAPP_VERIFY_TOKEN?: string;
  /** Werbe-Cockpit Meta: Systemnutzer-Token mit ads_read (nur lesen). Nur Admin-Worker. */
  META_ADS_ACCESS_TOKEN?: string;
  /** Werbe-Cockpit Google: kompletter JSON-Schlüssel des Dienstkontos (Google Cloud). Nur Admin-Worker. */
  GOOGLE_ADS_SERVICE_ACCOUNT?: string;
  /** Fahrstrecke: API-Schlüssel von OpenRouteService (HeiGIT, kostenloses Konto). Nur Admin-Worker. */
  ORS_API_KEY?: string;
  /** Blog: Schlüssel der Gemini API (Google AI Studio, bezahlter Zugang). Nur Admin-Worker. */
  GEMINI_API_KEY?: string;
  /** Blog: Schlüssel der OpenAI API für die zweite Textvariante (ChatGPT). Nur Admin-Worker, optional. */
  OPENAI_API_KEY?: string;
  /** Blog: Deploy-Hook der Website (Workers Builds) – wer die Adresse kennt, kann den Aufbau starten. Nur Admin-Worker. */
  WEBSITE_DEPLOY_HOOK_URL?: string;
  /** Blog: Adresse der Website für Links im Cockpit. Var. */
  WEBSITE_URL?: string;
  /** Blog: anderes Bildmodell als die Vorgabe in src/blog/gemini.ts. Var, optional. Textmodelle: Einstellungen → KI-Texte. */
  GEMINI_IMAGE_MODEL?: string;
  /** Optional: Basis-Adresse der OpenRouteService-API (Standard https://api.heigit.org/openrouteservice). */
  ORS_BASE_URL?: string;
}
