# CLAUDE.md – Projektgedächtnis

Eigene E-Mail-Marketing-Plattform (Newsletter, Automationen, Lead-Eingang, ähnlich Brevo), selbst betrieben.
**Kommunikation mit dem Nutzer auf Deutsch, Code und Bezeichner auf Englisch. Commit-Nachrichten auf Deutsch.**

## Kontext
- Firma aus der Photovoltaik-Branche, ca. 3.000 Kontakte, kleines internes Team als Nutzer.
- Führendes CRM: **Photovate 2** (REST-API mit API-Schlüssel). Doku: https://api.photovate.de/api-docs/ – **keine Endpunkte erfinden**, immer gegen die Doku prüfen.
- Lead-Quellen: Google-Ads-Lead-Formulare, Meta Lead Ads (Facebook/Instagram), eigene/externe Landingpages (senden an unseren Lead-Eingang).
- Weitere Kanäle später (zuerst WhatsApp über Meta Cloud API, evtl. SMS) → Versand, Lead-Eingang und Automationen **quellen- und kanalunabhängig** bauen.
- Unabhängig von Google Workspace (kein Google-Login). Google Ads bleibt Werbekanal.

## Technik (verbindlich)
- TypeScript, Cloudflare Workers + Hono (API)
- D1 (DB), Queues (gedrosselter Versand), Workflows (Automationen mit Wartezeiten), Cron Triggers (nächtlicher CRM-Abgleich, tägliche Werbe-Statistiken), R2 (Bilder)
- Admin: React + Vite, ausgeliefert über Workers Static Assets. Login über Cloudflare Access mit One-time PIN; JWT im Worker prüfen (`Cf-Access-Jwt-Assertion`).
- Versand: Amazon SES v2, Region **eu-north-1 (Stockholm)** – Entscheidung des Nutzers am 2026-12-09, weil das AWS-Projekt dort liegt (ursprünglich eu-central-1), signierte Requests mit aws4fetch. Bounces/Beschwerden über SNS-Webhook (Signatur prüfen).
- Spamschutz öffentlicher Formulare: Cloudflare Turnstile
- Tests: Vitest + Cloudflare-Workers-Integration (`@cloudflare/vitest-plugin`; der alte Name `@cloudflare/vitest-pool-workers` ist veraltet).
- Wenn etwas nicht funktioniert oder veraltet ist: **erst den Nutzer fragen, dann abweichen.**

## Gesamtplan
1. Fundament: Projektgerüst, Datenbank, Login, SES-Anbindung, Abmeldung, Sperrliste
2. Photovate-Sync: Adapter, Erstimport, Webhooks, nächtlicher Abgleich, Feld-Mapping
3. Einwilligung & Lead-Eingang: DOI mit Protokoll; öffentlicher Formular-Endpunkt (Turnstile, Einwilligungs-Häkchen, CORS nur freigegebene Domains); Google-Ads-Lead-Webhook (google_key, lead_id-Dedupe, Test-Leads); Meta-Lead-Ads-Webhook (Signatur, Abruf per leadgen_id über Graph API, regelmäßiger Abgleich); Lead mit Quelle/Kampagne/Klick-ID (gclid/fbclid) speichern und – sofern API erlaubt – als Kontakt nach Photovate
4. Newsletter: Drag-and-drop-Editor (MJML), Segmente, Testversand, Planung, Statistik
5. Automationen: Auslöser (neuer Lead, Photovate-Projektstatus), Warten, Bedingungen, Aktionen
6. Werbe-Cockpit: Kennzahlen aus Google Ads API / Meta Marketing API täglich; Steuerung (pausieren, Budget) nur nach Bestätigung; Aufträge als Conversions zurückmelden (Google Offline-Conversions, Meta CAPI)
7. WhatsApp als weiterer Kanal

**Stand:** Phase 1 abgenommen (siehe Abschnitt „Status“ unten).

## Datenmodell (D1, `apps/api/migrations`)
Tabellen: contacts, consents, tags, contact_tags, segments, templates, campaigns, messages, events, automations, automation_runs, suppressions, sync_log, leads, ad_accounts, ad_campaign_stats; seit 0002 zusätzlich crm_deals, crm_lookups.
- IDs: ULID (TEXT). Zeitstempel: UTC, ISO-8601-Text (`2026-12-08T10:00:00.000Z`).
- Kontakt-Status: `none` (keine Einwilligung, Standard – Entscheidung 2026-12-09), `pending` (DOI ausstehend), `subscribed`, `unsubscribed`, `bounced`, `complained`. Photovate-Haken `newsletter` → nur `contacts.crm_newsletter_flag`, KEINE Einwilligung.
- Geburtsdatum (`contacts.birth_date`, YYYY-MM-DD in Europe/Berlin) wird auf Wunsch des Nutzers aus Photovate übernommen.
- **Migrationen: contacts NIE per DROP TABLE neu aufbauen** – D1 erzwingt Fremdschlüssel, DROP löst CASCADE/SET NULL aus (consents/contact_tags weg). Stattdessen Spalte tauschen (ADD COLUMN → UPDATE → DROP COLUMN → RENAME), siehe 0002.
- **Photovate-ID ist der fachliche Schlüssel** (nicht die E-Mail). `contacts.photovate_id` ist UNIQUE, aber nullable, solange ein Lead noch nicht nach Photovate übertragen wurde. Interne ULID ist Primärschlüssel.
- Kanalneutral: `messages`, `suppressions`, `consents` haben `channel` (`email` | `whatsapp` | `sms`) und `address` (normalisiert: E-Mail lowercase, Telefon E.164).
- `leads`: source, external_lead_id (UNIQUE je source), form_id, campaign_id, click_id + click_id_type (gclid/fbclid/…), raw_payload (JSON), contact_id, status.

## Struktur
```
apps/api        Hono-Worker (API, Webhooks, öffentliche Seiten, liefert Admin-Assets aus)
apps/admin      React + Vite (Build nach apps/admin/dist, wird vom Worker ausgeliefert)
packages/shared Gemeinsame Typen und Interfaces (CrmAdapter, LeadSource, Kanal-Typen) + Fakes
```
Routen-Bereiche im Worker:
- `/api/health` – öffentlich
- `/api/admin/*` – nur mit gültigem Cloudflare-Access-JWT
- `/webhooks/*` – öffentlich, eigene Signaturprüfung (SNS, später Google/Meta/Photovate)
- `/u/*` – öffentliche Abmeldung (signiertes Token)

## Regeln
- **Keine Geheimnisse im Code/Repo.** Nur `wrangler secret put` bzw. `.dev.vars` (gitignored). Der Nutzer trägt sie selbst ein. `.dev.vars.example` enthält nur Namen.
- **Vorher fragen**, bevor Cloud-Ressourcen angelegt, deployt, Konten geändert, Werbekampagnen verändert werden oder etwas Geld kostet.
- **DSGVO:** Daten nur in EU-Regionen (D1/R2 mit EU-Jurisdiktion, SES eu-north-1). Newsletter nur an `subscribed`. **Ein Lead ist keine Newsletter-Einwilligung.** Vor jedem Versand Sperrliste prüfen.
- Kleine, nachvollziehbare Git-Commits mit deutscher Beschreibung.

## Befehle
```bash
pnpm install
pnpm test          # alle Tests
pnpm typecheck
pnpm build         # Admin bauen
pnpm dev:api       # wrangler dev (lokal, D1 lokal)
```

## Status
- **Phase 1: abgenommen am 2026-12-09.** Testmail: SPF/DKIM (news.mueller-systems.eu)/DMARC PASS, Posteingang. Bounce über SES-Simulator → `suppressions` (hard_bounce).
- Repo: https://github.com/muellero2407/pv-mail-platform (privat, Branch `main`).
- **Domain: `mueller-systems.eu`** – liegt bei **DomainFactory** (Nameserver domaincontrol.com), E-Mail läuft über Google Workspace. **Weg 1 gewählt:** KEIN Nameserver-Umzug; Worker auf workers.dev, Access per Self-hosted-App + Bypass für `/u`, `/webhooks`, `/api/health`; SES-DNS-Einträge für `news.mueller-systems.eu` trägt der Nutzer bei DomainFactory ein. Weg 2 (Umzug, `admin.`/`go.`) evtl. später.
- Nutzer ist kein Entwickler → Schritt für Schritt anleiten, keine lokalen Befehle voraussetzen. Claude in Chrome ist in dieser Cloud-Sitzung nicht verfügbar; Cloudflare-MCP-Login aus der Cloud-Sitzung klappte nicht.
- AWS: Konto existiert („neue AWS Experience“ mit Projekt, Region eu-north-1). **SES-Produktionszugang bereits gewährt** (50.000 Mails/24 h, 14/s, Tarif „Essentials“). DNS-Einträge (3× DKIM, MAIL FROM MX+TXT, DMARC) bei DomainFactory angelegt am 2026-12-09. AWS-Agenten-Toolkit bewusst NICHT eingerichtet – Nutzer wird per Konsole angeleitet (keine AWS-Credentials in der Cloud-Sitzung).
- Absendername: „Müller systems GmbH“ (Schreibweise auf Wunsch des Nutzers 2026-12-09, kleines „s“) (MAIL_FROM_NAME, Umlaut wird RFC-2047-kodiert).
- SNS-Topic: `arn:aws:sns:eu-north-1:453388807338:ses-events`, Configuration Set `pv-mail-default`.
- IAM-Benutzer `pv-mail-worker` mit Access Key angelegt (Schlüssel nur beim Nutzer; kommt als Worker-Secret über das Cloudflare-Dashboard).
- D1 `pv-mail-eu` (Gerichtsbarkeit EU): database_id `2c37d521-d2e5-4f04-b0da-909b6d0d8842`. Alte DB `pv-mail` (ohne Gerichtsbarkeit, nur leere Tabellen) wird gelöscht.
- Deploy-Plan: Cloudflare Workers Builds (GitHub-Repo verbunden), Deploy-Befehl `pnpm run deploy:ci`; D1 legt der Nutzer im Dashboard an (EU).
- Worker live: https://pv-mail-platform.mueller-1ae.workers.dev (= PUBLIC_BASE_URL). Secrets setzt der Nutzer im Dashboard (Typ Geheimnis).
- Zero Trust Free aktiv, Team-Domain `mueller-systems.cloudflareaccess.com`.
- Access auf workers.dev aktiv (Umfang: gesamter Traffic, Richtlinie „E-Mail-Domäne“ mueller-systems.eu), AUD in wrangler.jsonc.
- **Zwei Worker** (Access-Bypass per Pfad auf workers.dev nicht möglich): `pv-mail-platform` (Admin, Access) und `pv-mail-public` (`--env public`, WORKER_ROLE=public, nur /u, /webhooks, /api/health). PUBLIC_BASE_URL = https://pv-mail-public.mueller-1ae.workers.dev. Public-Worker braucht Secret UNSUBSCRIBE_SECRET (gleicher Wert).
- Workers Builds setzt `WRANGLER_CI_OVERRIDE_NAME`/`WRANGLER_CI_MATCH_TAG` → jeder Deploy ginge auf `pv-mail-platform`. Darum läuft `deploy --env public` in `deploy:ci` mit `env -u …` (sonst überschreibt der Public-Deploy den Admin-Worker).
- SNS-Abo HTTPS → https://pv-mail-public.mueller-1ae.workers.dev/webhooks/ses bestätigt. **Rohnachrichtenzustellung muss AUS sein** (sonst fehlt Signatur → Worker lehnt ab: „Feld Type fehlt“).
- Workers fetch: `redirect: "error"` wirft in workerd → immer `"manual"` verwenden.
- Noch zu prüfen durch Nutzer: alte D1 `pv-mail` löschen; Gerichtsbarkeit EU bei `pv-mail-eu` bestätigen.
- **Photovate-API (geprüft 2026-12-09):** Es gibt zwei APIs. (1) „Photovate APIv2“ (`https://api.photovate.de/v0/clients/{clientID}`, Spez. `api.photovate.de/api-docs/openapi.yaml`): nur Kontakte auflisten/abrufen/anlegen, Deals/Angebote anlegen/abrufen; kein updated_at, keine Webhooks. (2) **„PV2 Supabase API“ (Beta)** – gewählt: PostgREST `https://wciphslhsvbebhtdedsz.supabase.co/rest/v1/<tabelle>`, Header `apikey: <Anon-Key, öffentlich in der Doku>` + `Authorization: Bearer <API-Token>` (Token ohne Ablauf, NICHT nur-lesen; Secret `PHOTOVATE_API_TOKEN` nur im Admin-Worker). Spez. `api.photovate.de/api-docs/pv2_supabase_api.yaml` ist **unvollständig** (z. B. fehlt `newsletter`) → Felder live prüfen, nichts raten.
- Relevante Quellen: View `enhanced_contacts` (u. a. id, type customer|contact|representative, first_name, last_name, company_name, primary_email, all_emails, primary_phone, street, postal_code, city, country_code, tags, archive, **newsletter (bool)**, updated_at = timestamp OHNE Zeitzone), Tabellen `deals` (status_id, project_type_id, source_id, updated_at), `deal_statuses`, `sources`, `tags`, `notes`. Keine Webhooks → Polling. IBAN/Steuernr./Notizen/Geo NICHT abfragen; Geburtsdatum (`date_of_birth`) seit 2026-12-09 auf Wunsch des Nutzers ja.
- Bestand 2026-12-09: 4.377 Kontakte (3.007 Personen, 1.370 Firmen), 2.715 mit E-Mail, 9 archiviert, **newsletter=true nur 2** (Haken praktisch ungenutzt; Abonnenten liegen in HubSpot/Hostinger Reach).
- Netzwerk-Secret für `wciphslhsvbebhtdedsz.supabase.co` ist in der Cloud-Umgebung „Marketingplattform“ hinterlegt (Proxy injiziert Bearer) → Live-Abfragen nur lesend, Ausgaben ohne Personendaten.
- **Abgleich (2c, `apps/api/src/crm/sync.ts`):** Workers **Free-Tarif (~10 ms CPU/Aufruf)** → Job in Etappen (sync_log-Zeile, Stufe+Cursor als JSON in `cursor`, Sperre `locked_until`). Cron `* * * * *` nur Admin-Worker (env public: `crons: []`). Vollabgleich nachts 01–05 Uhr dt. Zeit (≥ 20 h seit letztem), sonst Änderungsabgleich alle 15 min (ab letztem Erfolg − 2 h). `SYNC_PAGE_SIZE` (250), `SYNC_STEPS_PER_TICK` (1) als Vars. Status nie aus CRM; unverändert = kein Schreiben (crm_hash); Löschmarkierung nur nach fehlerfreiem Vollabgleich; Verknüpfung per E-Mail nur bei eindeutigem Treffer. Ereignisse `crm.deal.status_changed` / `crm.deal.created` (nicht beim Erstimport) für Phase 5.
- D1-Falle: LIKE-Muster max. 50 Bytes („pattern too complex“) → Suche per `instr()`.
- Neuer Cron-Trigger brauchte nach dem Deploy ca. 15–20 min, bis er lief (Logs: Zeile `* * * * *`). Erstimport am 2026-12-09 erfolgreich: 4.377 Kontakte, 2.707 mit E-Mail, 1.801 Projekte.
- Intl-Falle: `de-DE` mit nur `hour` liefert „02 Uhr“ → Stunde per `formatToParts` (siehe `berlinHourOf`).
- HubSpot: 3.327 Kontakte, 2.712 Marketingkontakte mit Bestätigungsstatus. Export-Spalten (englisch): „Marketing email confirmation status“ (`User clicked confirmation` = echter DOI; `Customer marked confirmed` = nur markiert, KEIN Nachweis), „Unsubscribed from all email“, „Opted out of email: Marketing Information“, Bounce/Quarantäne-Spalten, „Legal basis …“, „First Conversion (Date)“, „Additional email addresses“, „Date of birth“. DOI-Datum fehlt im CSV (nur via API).
- Phase 2: 2a Adapter ✔, 2b Migration 0002 ✔ (Commit 6cf0ee9), 2c Abgleich ✔ (Migration 0003), 2d Admin-Seite „Photovate“ ✔ (`/api/admin/crm/*`: status, test, sync, sync/step, contacts; geöffnete Seite treibt laufenden Abgleich per `sync/step` voran, auch ohne Cron). 2e HubSpot-Import ✔ (Migration 0004 `consents.details`; Seite `#/import`: CSV wird im Browser gelesen (`packages/shared/src/hubspot.ts`), nur benötigte Felder in Blöcken à 100 an `/api/admin/import/hubspot/{preview,start,commit,finish,history}`; Regeln in `apps/api/src/import/hubspot.ts`: Opt-out → Sperrliste unsubscribe, Bounce/Quarantäne → hard_bounce, nur „User clicked confirmation“ → subscribed + Consent (method import, source hubspot), Verknüpfung nur über Haupt-E-Mail, Photovate-Stammdaten bleiben, ohne Nachweis nur auf Wunsch als `none`; jeder Block plant neu → Wiederholung unschädlich; Protokoll in sync_log system `hubspot`). Option „externer Nachweis“ (2026-12-09, Wunsch des Nutzers: es gibt Nachweise außerhalb von HubSpot): Pflichttext ≥ 10 Zeichen → alle Kontakte der Datei ohne HubSpot-DOI (markiert oder leer) werden angemeldet, Sperren/Opt-outs/Bounces ausgenommen (Nutzer: „alle bis auf die Sperrliste“); Consent-details `evidence: external` + `externalEvidence`. HubSpot-Import vom Nutzer am 2026-12-09 ausgeführt (Ergebnis: siehe Seite „HubSpot-Import“ → Bisherige Importe). 2f Probelauf ✔ (nur lesend, `apps/api/src/crm/writeback.ts`, `GET /api/admin/crm/writeback`: set_flag, clear_flag, create, review = E-Mail steht in Photovate als weitere Adresse → nicht automatisch anlegen, flag_no_consent = nur Hinweis, excluded = manuell „nicht übertragen“ (Migration 0005 `writeback_excluded_at/_by`, umkehrbar); Listen bearbeitbar: Suche, Mehrfachauswahl, `POST …/writeback/exclude` und `…/writeback/delete` (`removeContacts`: in ALLEN Karten und je Zeile in der Kontaktliste; ohne photovate_id → löschen samt Consents, Ereignis `contact.deleted` ohne PII; MIT photovate_id → nur Einwilligung entfernen: Status none, Consent revoked/admin, Ereignis `contact.consent_removed`, **KEINE Sperrliste** – Entscheidung des Nutzers 2026-12-09). Kontaktliste `/crm/contacts` zeigt alle Kontakte, auch „nur bei uns“.). Nutzer hat Photovate-Support zum Schreibformat angefragt (2026-12-09). Plan danach: 2f Rückübertragung nach Photovate (newsletter-Haken setzen, neue Kontakte mit Quelle „Newsletter Hubspot“; Format von rpc/create_contact undokumentiert → beim Support erfragen), erst nach Freigabe.

- **Phase 3a Anmeldeformular (DOI) ✔** (vom Nutzer getestet 2026-12-09: Mail mit Logo, Bestätigung, Löschen): Public-Worker `/f/newsletter` (Seite, `?embed=1&source=`), `POST /f/subscribe` (JSON, CORS nur `FORM_ALLOWED_ORIGINS` + eigene Origin, Turnstile fail closed, Honeypot `website`), `GET/POST /f/confirm/<token>` (Knopf gegen Link-Scanner). Code: `apps/api/src/doi/*`, `routes/forms.ts`, `lib/signed-id.ts` (Kontexte `unsubscribe:v1:` / `doi:v1:`, Secret UNSUBSCRIBE_SECRET). Kontakt → pending, Consent `requested` (form, IP, UA, details.textVersion/pageUrl/privacyPolicyUrl) → Mail (transactional, `allowSuppressionReasons ["unsubscribe"]`) → Consent `confirmed` (doi_link), subscribed, unsubscribe-Sperre entfernt (hard_bounce/complaint nie). Link 7 Tage, max. 1 Mail/10 min, 5/Tag, Antwort verrät nicht, ob Adresse bekannt. Einwilligungstext-Vorschlag `CONSENT_TEXT_VERSION 2026-12-09` (rechtlich vom Nutzer prüfen lassen). Turnstile-Site-Key eingetragen (Widget „Newsletter-Formular“). Website-Domains bestätigt (mueller-systems.eu, www.); seit 2026-12-12 auch diy-solar-guide.com (+ www.) für das eingebettete Anfrageformular. Secrets TURNSTILE_SECRET_KEY/AWS_* im Public-Worker gesetzt. PRIVACY_POLICY_URL = https://mueller-systems.eu/datenschutzerklaerung/.
- **Phase 3b Google-Ads-Lead-Webhook** (Code 2026-12-09): `POST /webhooks/google-ads/leads` (Public-Worker). Format geprüft gegen developers.google.com/google-ads/webhook/docs/implementation (Host in Cloud-Umgebung freigegeben). `apps/api/src/leads/google-ads.ts` (`GoogleAdsLeadSource` implementiert `LeadSource`; int64-IDs als Text; google_key in konstanter Zeit gegen Secret `GOOGLE_ADS_LEAD_KEY` (kommagetrennt), nie gespeichert), `leads/service.ts` `ingestLead` (quellenneutral, auch für Meta/Landingpages): Dedupe (source, external_lead_id), Test-Lead ohne Kontakt, Kontakt per E-Mail sonst Telefon, neu → Status `none`, KEIN Consent, Photovate-Kontakte nicht verändern, Ereignis `lead.received` ohne PII. Antworten 200 {} / 4xx {message} / 503 ohne Schlüssel. Admin-Seite `#/leads` (`/api/admin/leads`). Übertragung von Leads nach Photovate: erst nach Photovate-Support-Antwort. Nutzer hat (noch) KEIN Google-Lead-Formular → Webhook bereit, Schwerpunkt Website.
- **Phase 3c Website-Lead-Eingang** (Wunsch des Nutzers 2026-12-09, „B“): `/f/anfrage` (Formular: Name, E-Mail/Telefon, PLZ/Ort, Interesse PV/Speicher/Wallbox/Wärmepumpe, Nachricht, optional Newsletter → DOI), `POST /f/lead` (CORS+Turnstile), `POST /webhooks/leads` (Header x-lead-key = `LANDINGPAGE_LEAD_KEY`). Code `leads/landingpage.ts` (`parseLandingLead`, `normalizePhone` → E.164, 0… = +49), `routes/lead-form.ts`, `leads/notify.ts` (Team-Mail an Var `LEAD_NOTIFY_EMAIL`, transactional, Fehler nur geloggt). Einbau-Snippet auf Admin-Seite Leads (liest gclid/fbclid/utm nur aus der aktuellen URL, speichert seit 2026-12-10 NICHTS im Browser wegen § 25 TDDDG; 90-Tage-Speicherung nur mit Cookie-Banner-Einwilligung nachrüsten; iframe-Höhe per postMessage `pv-anfrage-height`).
- **Phase 3d Meta Lead Ads** (Code 2026-12-12): `GET/POST /webhooks/meta/leads` (Public-Worker). Format geprüft gegen developers.facebook.com (Webhooks Getting Started, Webhooks for Leadgen, Lead Ads Retrieving; Hosts developers.facebook.com + graph.facebook.com in Cloud-Umgebung freigegeben; Feld-Referenzseiten laden nur per JS → nur in Anleitungen genannte Felder verwendet). `leads/meta-ads.ts`: Signatur HMAC-SHA256 (`META_APP_SECRET`), GET-Prüfung (`META_VERIFY_TOKEN`), Abruf je leadgen_id per Graph (`META_PAGE_ACCESS_TOKEN`, `META_GRAPH_VERSION` v27.0), int64-IDs als Text, Abruffehler → 500 (Meta wiederholt 36 h), Testtool-Leads `<test lead…>` = Test, `META_PAGE_IDS` optional. Meta-App „pv-mail Leads“ (Business, Anwendungsfall „Anzeigen-Leads“, unveröffentlicht – App-Review NICHT nötig, nur eigene Seite), Webhook Page/leadgen bestätigt, App per `POST 1561646734109635/subscribed_apps?subscribed_fields=leadgen` mit Seite „Müller systems GmbH“ (ID 1561646734109635 = `META_PAGE_IDS`) verbunden (2026-12-12). Systemnutzer „pv-mail“ (Seite: Leads + Werbeanzeigen); dessen Token wartet auf Freigabe durch Dritte → dann `META_PAGE_ACCESS_TOKEN`, Test-Lead, App veröffentlichen (sonst nur Test-Webhooks). Die alte „Conversions API Application“ (Pixel/CAPI) NICHT anfassen. Regelmäßiger Abgleich per Bulk Read (`/<FORM_ID>/leads`) erst bei Bedarf.
- **Öffnungs-/Klick-Tracking (Plan, Wunsch des Nutzers 2026-12-10):** Phase 4: eigenes Tracking (Pixel + Weiterleitungslinks über Public-Worker, Kennung je Empfänger ohne PII im Link), Interessen je Button (→ contact_tags, z. B. „Interesse: Wärmepumpe“), Apple-MPP-Vorabladungen und Scanner-Klicks erkennen/getrennt ausweisen, Statistik je Newsletter/Kontakt, Segmente nach Interesse. Phase 5: Auslöser „Klick auf Interesse X“ → Vertrieb benachrichtigen/Folge-Mail (Öffnung nur nachrangig, wegen MPP). Einwilligungstext seit Fassung `2026-12-10` mit Tracking-Satz. **Entscheidung des Nutzers 2026-12-10:** HubSpot-Bestandskontakte gelten als in Tracking eingewilligt (HubSpot hat bereits getrackt) → personenbezogene Auswertung auch für sie; Nachweis = HubSpot-Einwilligungstext beim Nutzer.
- **Website-Besuche bekannter Kontakte (Plan, Wunsch des Nutzers 2026-12-10, nach Phase-4-Klicktracking):** First-Party-Skript auf der WordPress-Website meldet Seitenaufrufe an den Public-Worker; Wiedererkennung nach Klick auf Newsletter-Link (signierte Kennung, keine PII in URL) oder nach Formular-Absenden; Anzeige im Kontaktverlauf („5 Besuche/14 Tage, 3× Wärmepumpe“), Auslöser in Phase 5 („3× Seite X → Vertrieb informieren“). **Nur mit Cookie-Banner-Einwilligung** (§ 25 TDDDG, wie Meta-Pixel) – Banner-Plugin beim Nutzer erfragen (Borlabs/Complianz/Real Cookie Banner/CookieYes …). Daten bleiben bei uns (EU), nicht an Meta/Google. Meta/Google liefern KEINE Personendaten (Social-Media-Ansichten nicht erfassbar). Weitere Ideen: Phase 6 Conversions zurück (CAPI/Offline, gehasht, ggf. `_fbp`/`_fbc` nur mit Einwilligung), später Segmente als Custom Audiences (Einwilligung klären).
- **Nächste Schritte (Stand Ende 2026-12-09):** (1) `LEAD_NOTIFY_EMAIL` = info@mueller-systems.eu (2026-12-10). (2) Website = **WordPress** → Einbau-Code per Block „Individuelles HTML“ (Anleitung gegeben 2026-12-10); Live-Test steht aus. (3) Einwilligungstext + Datenschutzhinweis im Anfrageformular rechtlich prüfen lassen (Nutzer). (4) Danach Phase 3d Meta Lead Ads. Offen beim Nutzer außerdem: Antwort Photovate-Support (Schreibformat), alte D1 `pv-mail` löschen, EU-Gerichtsbarkeit `pv-mail-eu` bestätigen.

## Architektur-Entscheidungen (Phase 1)
- Ein Code für zwei Worker (Admin mit Access, Public mit WORKER_ROLE=public); `run_worker_first: true` → auch Admin-Assets nur mit Access-JWT. Bei Weg 2 später zwei Hostnamen `admin.`/`go.`.
- Access-JWT: `jose` mit Remote-JWKS, `iss`/`aud`/`exp`/RS256; fail closed ohne Konfiguration. Dev-Bypass nur bei `ENVIRONMENT=development` + localhost.
- Versand immer über `SendService` (apps/api/src/mail/send-service.ts): Nachricht protokollieren → Sperrliste → bei `campaign`/`automation` Status `subscribed` erzwingen → List-Unsubscribe-Header → Provider.
- `MailProvider`-Interface; SES v2 `SendEmail` (Simple + `Headers`) via aws4fetch, nur EU-Regionen.
- SNS: eigener kleiner DER-Parser für das Zertifikat (keine Laufzeit-Abhängigkeit), Host-Whitelist `sns.<region>.amazonaws.com`, Topic-Whitelist `SNS_ALLOWED_TOPIC_ARNS`.
- Abmelde-Token = `<messageId>.<HMAC-SHA256>` (keine PII im Link). GET zeigt nur Bestätigung (Link-Scanner), POST meldet ab.
- Tests: `app.request(path, init, env)` mit injizierten Abhängigkeiten (`AppDeps` in apps/api/src/types.ts). Speicher ist zwischen Tests NICHT isoliert → eindeutige Adressen/IDs je Test verwenden.
