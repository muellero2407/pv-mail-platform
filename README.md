# E-Mail-Marketing-Plattform (selbst betrieben)

Newsletter, Automationen und Lead-Eingang für ca. 3.000 Kontakte. Basis: Cloudflare Workers (Hono, D1, Queues, Workflows, R2) und Amazon SES (eu-central-1). Führendes CRM ist Photovate 2.

> Projektkontext, Datenmodell, Gesamtplan und Regeln stehen in [`CLAUDE.md`](./CLAUDE.md).

## Inhalt
1. [Aufbau](#aufbau)
2. [Lokale Entwicklung](#lokale-entwicklung)
3. [Einrichtung Cloudflare](#einrichtung-cloudflare)
4. [Einrichtung AWS / SES](#einrichtung-aws--ses)
5. [DNS-Einträge für die Versand-Subdomain](#dns-einträge-für-die-versand-subdomain)
6. [Secrets und Variablen](#secrets-und-variablen)
7. [Deploy](#deploy)
8. [Abnahme Phase 1](#abnahme-phase-1)
9. [Früh beantragen](#früh-beantragen)
10. [Datenschutz-Hinweise](#datenschutz-hinweise)

---

## Aufbau

```
apps/api        Cloudflare Worker (Hono): Admin-API, Webhooks, Abmeldung; liefert die Admin-Oberfläche aus
apps/admin      React + Vite (Build nach apps/admin/dist)
packages/shared Gemeinsame Typen, Schnittstellen CrmAdapter / LeadSource (+ Fakes)
```

| Pfad | Zugriff | Zweck |
|---|---|---|
| `GET /api/health` | öffentlich | Health-Check (inkl. D1) |
| `/api/admin/*` | Cloudflare Access (JWT-Prüfung im Worker) | Admin-API, z. B. `POST /api/admin/test-mail` |
| `POST /webhooks/ses` | öffentlich, SNS-Signaturprüfung | Bounces/Beschwerden/Zustellungen von SES |
| `GET/POST /u/:token` | öffentlich, HMAC-signiertes Token | Abmeldeseite und One-Click-Abmeldung (RFC 8058) |
| alles andere | Cloudflare Access | Admin-Oberfläche |

Empfohlen sind **zwei Hostnamen** auf denselben Worker:
- `admin.example.de` → hinter Cloudflare Access (Login per One-time PIN)
- `go.example.de` → öffentlich (Abmeldelinks, Webhooks, später Lead-Formulare)

Auf beiden Hostnamen prüft der Worker selbst das Access-JWT für `/api/admin/*` und die Oberfläche. Ohne Login gibt es dort also nichts zu sehen, selbst wenn Access falsch konfiguriert ist. Fehlt `ACCESS_TEAM_DOMAIN` oder `ACCESS_AUD`, lehnt der Worker alle Admin-Anfragen ab.

## Lokale Entwicklung

Voraussetzungen: Node.js ≥ 22, pnpm 10.

```bash
pnpm install
pnpm test                         # alle Tests (Vitest im Workers-Runtime)
pnpm typecheck
```

API lokal starten (D1 läuft lokal, nichts in der Cloud):

```bash
cp apps/api/.dev.vars.example apps/api/.dev.vars   # Werte selbst eintragen
pnpm --filter @pv/api db:migrate:local
pnpm dev:api                                       # http://localhost:8787
pnpm dev:admin                                     # http://localhost:5173 (Proxy auf /api)
```

Mit `ENVIRONMENT=development` und `DEV_ACCESS_EMAIL` in `.dev.vars` ist auf `localhost` kein Access-Login nötig. In Produktion wird das ignoriert.
Echte Testmails gehen lokal nur mit gültigen AWS-Schlüsseln in `.dev.vars`.

---

## Einrichtung Cloudflare

> ⚠️ Die folgenden Schritte legen Ressourcen in eurem Cloudflare-Konto an. Workers Paid (5 USD/Monat) wird für Queues und Workflows in späteren Phasen gebraucht. Für Phase 1 genügen Workers Free und Zero Trust Free (bis 50 Nutzer).

### 1. Domain
Die Zone `example.de` muss bei Cloudflare verwaltet werden, damit Custom Domains für den Worker funktionieren. Liegt die Hauptdomain woanders, reicht auch eine eigene Domain nur für die Plattform.

### 2. Zero Trust und One-time PIN
1. Dashboard → **Zero Trust** → Team-Namen wählen (z. B. `firma` → Team-Domain `firma.cloudflareaccess.com`).
2. **Settings → Authentication → Login methods → Add new → One-time PIN.**
   Keine Google- oder anderen Identity-Provider hinzufügen. One-time PIN schickt einen Code an jede E-Mail-Adresse, unabhängig vom Mailanbieter.
3. **Access → Applications → Add an application → Self-hosted**
   - Name: `Mail-Plattform Admin`
   - Domain: `admin.example.de` (ganzer Hostname, ohne Pfad)
   - Session Duration: z. B. 24 h
   - Identity providers: nur **One-time PIN**, „Instant Auth“ aktivieren
   - Policy „Team“: Action **Allow**, Include → **Emails** (einzelne Adressen eintragen) oder **Emails ending in** `@example.de`
4. In der Übersicht der Anwendung den **Application Audience (AUD) Tag** kopieren und als `ACCESS_AUD` eintragen (siehe [Secrets und Variablen](#secrets-und-variablen)).
5. **`go.example.de` darf von keiner Access-Anwendung abgedeckt sein.** Sonst kommen SNS-Webhooks und Abmeldungen nicht mehr durch.

### 3. D1-Datenbank (EU)
```bash
cd apps/api
npx wrangler login
npx wrangler d1 create pv-mail --jurisdiction eu
```
Die ausgegebene `database_id` in `apps/api/wrangler.jsonc` eintragen. Danach:
```bash
pnpm --filter @pv/api db:migrate:remote
```

### 4. Custom Domains
In `apps/api/wrangler.jsonc` den Block `routes` einkommentieren und die Hostnamen anpassen. Die DNS-Einträge für Custom Domains legt Cloudflare beim Deploy selbst an.

### 5. Weg 1 (aktuell): Betrieb unter workers.dev ohne Domain-Umzug
Die Domain `mueller-systems.eu` bleibt bei DomainFactory. Website und E-Mail (Google Workspace) bleiben unverändert.
Der Worker läuft unter `https://pv-mail-platform.<account-subdomain>.workers.dev`. `preview_urls` ist aus.

**Cloudflare Access für den workers.dev-Hostnamen** (nach dem ersten Deploy):
1. Zero Trust → **Access → Applications → Add an application → Self-hosted**
   - Name `Mail-Plattform`, Domain = workers.dev-Hostname **ohne Pfad**, Policy „Team“ (Allow, Emails), Login nur **One-time PIN**.
2. Drei weitere Self-hosted-Anwendungen auf **demselben Hostnamen mit Pfad**, jeweils Policy-Action **Bypass**, Include **Everyone**:
   - Pfad `u` (Abmeldung)
   - Pfad `webhooks` (SNS)
   - Pfad `api/health`
   Spezifischere Pfade haben Vorrang vor der Hauptanwendung. So bleiben diese Endpunkte öffentlich, alles andere verlangt den Login.
3. AUD-Tag der Hauptanwendung als `ACCESS_AUD` eintragen. Der Worker prüft das JWT zusätzlich selbst.
4. `PUBLIC_BASE_URL` in `wrangler.jsonc` auf `https://pv-mail-platform.<account-subdomain>.workers.dev` setzen und erneut deployen.

> Falls die Oberfläche für workers.dev-Hostnamen keine pfadbezogenen Bypass-Anwendungen zulässt, muss Weg 2 (eigene Domain auf Cloudflare) gewählt werden.

**DNS-Einträge bei DomainFactory** (DNS-Verwaltung → „Nameserver-Eintrag anlegen“). Im Feld *Hostname* wird nur der Teil **vor** `.mueller-systems.eu` eingetragen:

| Hostname (DomainFactory) | Typ | Wert |
|---|---|---|
| `<token1>._domainkey.news` | CNAME | `<token1>.dkim.amazonses.com` |
| `<token2>._domainkey.news` | CNAME | `<token2>.dkim.amazonses.com` |
| `<token3>._domainkey.news` | CNAME | `<token3>.dkim.amazonses.com` |
| `bounce.news` | MX | `feedback-smtp.eu-central-1.amazonses.com` (Priorität 10) |
| `bounce.news` | TXT | `v=spf1 include:amazonses.com ~all` |
| `_dmarc.news` | TXT | `v=DMARC1; p=none; rua=mailto:<postfach>@mueller-systems.eu` |

Bestehende Einträge (MX, SPF, `google._domainkey`, Website) **nicht ändern**.

---

## Einrichtung AWS / SES

> ⚠️ SES kostet pro Mail (derzeit ca. 0,10 USD je 1.000 Mails). Alle Ressourcen in **eu-central-1 (Frankfurt)** anlegen.

### 1. Domain-Identität mit Easy DKIM
1. AWS-Konsole → Region **Europe (Frankfurt) eu-central-1** → **Amazon SES → Configuration → Identities → Create identity → Domain**.
2. Domain: `news.example.de` (Versand-Subdomain, damit die Reputation der Hauptdomain geschützt bleibt).
3. **Easy DKIM**, Schlüssellänge **RSA_2048_BIT**, „Publish DNS records to Route53“ deaktivieren (DNS liegt bei Cloudflare).
4. **Custom MAIL FROM domain**: `bounce.news.example.de`, Verhalten bei MX-Fehler: „Use default MAIL FROM“.
5. Die angezeigten DNS-Einträge eintragen (siehe [DNS-Einträge](#dns-einträge-für-die-versand-subdomain)). Nach einigen Minuten bis Stunden steht der Status auf „Verified“.

### 2. Configuration Set mit Ereignissen
1. **SNS → Topics → Create topic** (Standard), Name `ses-events`, Region eu-central-1.
2. Signaturversion auf SHA-256 stellen (der Worker akzeptiert auch v1, v2 ist aber sicherer):
   ```bash
   aws sns set-topic-attributes --region eu-central-1 \
     --topic-arn arn:aws:sns:eu-central-1:<ACCOUNT_ID>:ses-events \
     --attribute-name SignatureVersion --attribute-value 2
   ```
3. **SES → Configuration sets → Create set**, Name `pv-mail-default` (= `SES_CONFIGURATION_SET`).
4. Im Set → **Event destinations → Add destination**: Ereignistypen **Bounces, Complaints, Deliveries, Rejects** (optional Delivery delays) → Ziel **Amazon SNS** → Topic `ses-events`. SES ergänzt die Topic-Policy dabei selbst.
5. Topic-ARN als `SNS_ALLOWED_TOPIC_ARNS` eintragen und **deployen**. Erst danach abonnieren:
6. **SNS → Topic `ses-events` → Create subscription** → Protokoll **HTTPS** → Endpoint `https://go.example.de/webhooks/ses`, „Enable raw message delivery“ **aus**. Der Worker prüft die Signatur und bestätigt das Abo selbst. Der Status wechselt dann auf „Confirmed“.

### 3. Sperrliste auf Kontoebene
**SES → Configuration → Account dashboard → Suppression list**: „Bounces and complaints“ aktiviert lassen. Unsere eigene Tabelle `suppressions` ist die führende Sperrliste. Die SES-Liste dient nur als zweites Netz.

### 4. IAM-Benutzer mit minimalen Rechten
**IAM → Users → Create user** `pv-mail-worker` (kein Konsolenzugang) mit dieser Inline-Policy:
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["ses:SendEmail"],
    "Resource": [
      "arn:aws:ses:eu-central-1:<ACCOUNT_ID>:identity/news.example.de",
      "arn:aws:ses:eu-central-1:<ACCOUNT_ID>:configuration-set/pv-mail-default"
    ]
  }]
}
```
Unter **Security credentials → Create access key** einen Schlüssel anlegen und als Secrets `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` setzen. Den Schlüssel nirgends sonst speichern.

> Hinweis: In der Sandbox schickt SES nur an verifizierte Adressen und den Mailbox-Simulator. Für die Abnahme von Phase 1 reicht das, wenn ihr eure eigene Empfängeradresse unter **Identities → Email address** verifiziert.

### 5. Produktionszugang beantragen
**SES → Account dashboard → Request production access**. Bewährte Angaben:
- Mail type: **Marketing** (auch transaktionale Mails wie Double-Opt-in)
- Website-URL: eure Firmenwebsite
- Use case (auf Englisch formulieren), sinngemäß:
  - B2C/B2B-Newsletter einer PV-Firma an ca. 3.000 Bestandskunden und Interessenten, ca. 2–4 Aussendungen im Monat.
  - Empfänger nur mit nachgewiesener Einwilligung (Double-Opt-in mit Protokoll), keine gekauften Listen.
  - Bounces und Beschwerden kommen über SNS sofort auf eine eigene Sperrliste. Vor jedem Versand wird gegen diese Liste geprüft.
  - Abmeldung per One-Click (RFC 8058, `List-Unsubscribe-Post`) und Link in jeder Mail.
  - Versand von einer eigenen Subdomain mit DKIM, SPF (Custom MAIL FROM) und DMARC.
- Antwort meist innerhalb von 24–48 h. Rückfragen von AWS zügig beantworten.

---

## DNS-Einträge für die Versand-Subdomain

Beispiel mit `news.example.de`, alle Einträge bei Cloudflare **„DNS only“ (graue Wolke)**:

| Typ | Name | Wert | Zweck |
|---|---|---|---|
| CNAME | `<token1>._domainkey.news.example.de` | `<token1>.dkim.amazonses.com` | DKIM (3 Einträge, Werte aus der SES-Konsole) |
| CNAME | `<token2>._domainkey.news.example.de` | `<token2>.dkim.amazonses.com` | DKIM |
| CNAME | `<token3>._domainkey.news.example.de` | `<token3>.dkim.amazonses.com` | DKIM |
| MX | `bounce.news.example.de` | `10 feedback-smtp.eu-central-1.amazonses.com` | Custom MAIL FROM (Bounces) |
| TXT | `bounce.news.example.de` | `v=spf1 include:amazonses.com ~all` | SPF für MAIL FROM (DMARC-aligned) |
| TXT | `_dmarc.news.example.de` | `v=DMARC1; p=none; rua=mailto:dmarc@example.de; adkim=r; aspf=r` | DMARC |

- **DMARC:** Mit `p=none` anfangen und die Berichte 2–4 Wochen beobachten. Danach auf `p=quarantine` und später `p=reject` umstellen. Der `rua`-Empfänger sollte auf der eigenen Domain liegen. Für eine fremde Domain ist ein zusätzlicher Autorisierungseintrag nötig.
- Hat die Hauptdomain bereits einen DMARC-Eintrag, gilt dieser auch für Subdomains, solange `news.` keinen eigenen hat.
- **SPF auf `news.example.de` selbst** ist nicht nötig, weil der Envelope-Absender `bounce.news.example.de` ist.

---

## Secrets und Variablen

**Secrets** (niemals ins Repo, nur so setzen):
```bash
cd apps/api
npx wrangler secret put AWS_ACCESS_KEY_ID
npx wrangler secret put AWS_SECRET_ACCESS_KEY
npx wrangler secret put UNSUBSCRIBE_SECRET     # mind. 32 Zeichen, z. B.: openssl rand -base64 48
```
> `UNSUBSCRIBE_SECRET` nicht wechseln: Bereits verschickte Abmeldelinks werden sonst ungültig.

**Variablen** (nicht geheim, in `apps/api/wrangler.jsonc` unter `vars`):

| Variable | Beispiel | Bedeutung |
|---|---|---|
| `ACCESS_TEAM_DOMAIN` | `firma.cloudflareaccess.com` | Zero-Trust-Team-Domain |
| `ACCESS_AUD` | `3f2a…` | AUD-Tag der Access-Anwendung |
| `PUBLIC_BASE_URL` | `https://go.example.de` | Basis für Abmeldelinks |
| `MAIL_FROM_ADDRESS` | `newsletter@news.example.de` | Absender (Domain muss in SES verifiziert sein) |
| `MAIL_FROM_NAME` | `Beispiel Solar` | Anzeigename (Umlaute erlaubt) |
| `MAIL_REPLY_TO` | `info@example.de` | optional |
| `SES_REGION` | `eu-central-1` | Nur EU-Regionen werden akzeptiert |
| `SES_CONFIGURATION_SET` | `pv-mail-default` | Configuration Set mit SNS-Ereignissen |
| `SNS_ALLOWED_TOPIC_ARNS` | `arn:aws:sns:eu-central-1:…:ses-events` | Erlaubte Topics (kommagetrennt) |

## Deploy

```bash
pnpm install
pnpm test
pnpm --filter @pv/api deploy     # baut apps/admin und deployt den Worker
```

---

## Abnahme Phase 1

1. **Login:** `https://admin.example.de` öffnen, E-Mail-Adresse eingeben und den PIN aus der Mail eintragen. Danach erscheint die Startseite mit deiner Adresse.
2. **Testmail mit DKIM:** Auf der Startseite „Testmail senden“ an ein eigenes Postfach schicken, z. B. bei Gmail oder Outlook.
   - In Gmail: Mail öffnen → ⋮ → **Original anzeigen**. Dort muss stehen: `DKIM: 'PASS' mit Domain news.example.de`, `SPF: PASS`, `DMARC: PASS`.
   - Im Header-Quelltext muss `List-Unsubscribe: <https://go.example.de/u/…>` und `List-Unsubscribe-Post: List-Unsubscribe=One-Click` stehen. Außerdem prüfen, ob `list-unsubscribe` in der `h=`-Liste der DKIM-Signatur von `news.example.de` vorkommt, sonst funktioniert One-Click bei Gmail und Yahoo nicht.
3. **Bounce-Test:** „Testmail senden“ an `bounce@simulator.amazonses.com`. Nach wenigen Sekunden prüfen:
   ```bash
   cd apps/api
   npx wrangler d1 execute pv-mail --remote \
     --command "SELECT address, reason, source, created_at FROM suppressions"
   ```
   Erwartet: `bounce@simulator.amazonses.com | hard_bounce | ses_sns`. Ein zweiter Versand an diese Adresse wird mit „steht auf der Sperrliste“ abgelehnt.
   Zum Wiederholen den Eintrag löschen:
   `--command "DELETE FROM suppressions WHERE address='bounce@simulator.amazonses.com'"`
4. Optional die Beschwerde mit `complaint@simulator.amazonses.com` testen. Erwartet wird `reason = complaint`.
5. **Abmeldung:** In der Testmail auf „Abmelden“ klicken und bestätigen. Die Adresse steht danach mit `reason = unsubscribe` in `suppressions`.

Fehlersuche: `npx wrangler tail` zeigt die Logs des Workers live, z. B. „SNS-Abo bestätigt“ oder „SNS-Prüfung fehlgeschlagen“.

---

## Früh beantragen

Diese Freigaben dauern Tage bis Wochen. Am besten parallel zu Phase 1 und 2 starten:

### Meta (Facebook/Instagram Lead Ads, später WhatsApp)
1. **Business-Verifizierung** im Meta Business Manager (Handelsregisterauszug, Firmenadresse, Domain-Verifizierung). Ohne sie gibt es keinen erweiterten Zugriff (Advanced Access).
2. **Meta-App** vom Typ *Business* unter developers.facebook.com anlegen, mit dem Business-Konto verknüpfen. Datenschutzerklärung und eine Anleitung zur Datenlöschung müssen öffentlich erreichbar sein.
3. **App Review** für die Berechtigungen:
   - `leads_retrieval` – Leads per `leadgen_id` abrufen
   - `pages_manage_ads` – Lead-Formulare und Webhook-Abo der Seite verwalten
   - dazu üblicherweise `pages_show_list`, `pages_read_engagement`, `ads_read` (und `ads_management` für die Steuerung in Phase 6)
   Für jede Berechtigung ist ein Screencast nötig, der die Nutzung zeigt. Den liefern wir in Phase 3. Den Antrag erst stellen, wenn der Webhook-Endpunkt läuft. Die Business-Verifizierung aber **sofort** starten.
4. Für Phase 7: **WhatsApp Business Account**, Telefonnummer und Anzeigename freigeben lassen.

### Google Ads API
1. Ein **Google-Ads-Verwaltungskonto (MCC)** anlegen, falls noch keins existiert, und das Werbekonto verknüpfen.
2. Im MCC unter **Tools → API-Center** den **Entwickler-Token** beantragen. Er startet mit *Testzugriff* (nur Testkonten). **Basic Access** für Produktionskonten beantragen, mit kurzer Beschreibung des Tools: Kennzahlen lesen, Offline-Conversions hochladen, Pausieren/Budget nur nach manueller Bestätigung.
3. Für OAuth wird ein **Google-Cloud-Projekt** mit OAuth-Client gebraucht. Dafür reicht ein normales Google-Konto mit Zugriff auf das Ads-Konto, Google Workspace ist **nicht** nötig.
4. Der **Lead-Formular-Webhook** (Phase 3) braucht keinen API-Zugang, nur URL und `google_key` im Lead-Formular.

### Weitere
- **Photovate 2:** API-Schlüssel mit Lese- und Schreibrechten für Kontakte und Aktivitäten anfordern. Klären, ob Photovate Webhooks anbietet und wie sie signiert sind. Grundlage ist die Doku unter https://api.photovate.de/api-docs/.
- **AWS SES:** Produktionszugang (siehe oben).

---

## Datenschutz-Hinweise

- **Speicherorte:** D1 mit `--jurisdiction eu`, R2 (später) mit `jurisdiction: eu`, SES und SNS in eu-central-1. Der Worker lehnt SES-Regionen außerhalb der EU ab.
- **Verarbeitung:** Cloudflare Workers laufen im globalen Edge-Netz. Anfragen können also außerhalb der EU *verarbeitet* werden, auch wenn die Daten in der EU *gespeichert* sind. Eine reine EU-Verarbeitung (Regional Services) gibt es nur im Enterprise-Tarif. Das gehört ins Verzeichnis der Verarbeitungstätigkeiten.
- **Auftragsverarbeitung:** AVV/DPA mit Cloudflare (im Dashboard abschließbar) und AWS (GDPR DPA in den AWS Service Terms) dokumentieren.
- **Einwilligung:** Newsletter gehen nur an Kontakte mit Status `subscribed`. Ein Lead ist keine Newsletter-Einwilligung. Abmeldungen werden mit Zeitpunkt, Methode, IP und User-Agent in `consents` protokolliert.
- **Abmeldelinks** enthalten keine personenbezogenen Daten, sondern nur die Nachrichten-ID und eine HMAC-Signatur.
