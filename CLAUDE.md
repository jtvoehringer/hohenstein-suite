# Hohenstein Suite – Projektkontext für Claude

## Auftraggeber / Nutzer
- Hohenstein Partner OG (bis 12/2026 „Hohenstein Consulting OG“, umbenannt weil der Name vergeben war) – Nutzer: Jörgen (jv@hohenstein-partner.at), Hannes (jg@hohenstein-partner.at), Paul (pd@hohenstein-partner.at); alle Admin.
- Anrede: Du. Sprache in UI und Code-Kommentaren: Deutsch mit echten Umlauten, österreichische Schreibweise (Jänner).

## Projekt
- Internes Dashboard: CRM (inkl. CSV-Import /crm/import und Visitenkarten-Scan /crm/kontakte/visitenkarte; Firmen mit
  `betriebsstandort`/`region` nach ÖWM-Logik – Betriebsstandort = generisches Weinbaugebiet inkl. Bergland, Region = Gebiet bzw. Bundesland, Migration 011 –
  sowie `quelle` als auswertbares Feld, Migration 012: ÖWM-Betriebssuche, Leadliste, Visitenkarten-Scan, CSV-Import, Manuell,
  und `account_manager` (uuid → auth.users, Migration 013): betreuendes Team-Mitglied, Zuordnung auf der Firmen-Detailseite,
  Filter in der Firmen-Liste, Spalte im CSV-Export; Auswahl über RPC `mandant_mitglieder`; Sammelaktionen in Firmen- und Kontakte-Liste:
  Klickboxen + Leiste „Pipeline" (je Auswahl eine Chance „<Kampagne> – <Name>", `createPipelineEintraegeFuerFirmen/-Kontakte`,
  `SammelChanceForm`) und „Löschen" (`deleteFirmen/deleteKontakte`); Produktkunde (Migration 020) auf Firmen und Kontakten:
  Toggle `produktkunde` + `produkte` jsonb [{produkt: software112|webpage|weinshop, kundennummer}] – Formularblock `ProduktkundeFelder`,
  Pills `ProduktPills`, Filter „Produktkunden"/Produkt-Select in beiden Listen, CSV-Spalten; Produktliste `PRODUKTE` in `lib/crm/types.ts`) · E-Mail (IMAP) · E&A-Rechnung · Fakturierung (Angebote/Rechnungen/Gutschriften, Offene Posten) · Aufgaben · Verwaltung der software:112-Demo. Referenzsystem: software:112 (Ordner „ERP Software112").
- Supabase-Projekt `hohenstein-suite` (Ref `usvniwfqozqkxdhjjumm`, eu-central-1). Vercel aus GitHub `main`.
- Ein Mandant: `11111111-1111-4111-8111-111111111111` Hohenstein Partner OG (E&A-Betriebsbeginn 01.01.2026).
- Demo-Umgebung = Mandant „Weingut Musterhof (Demo)" `33333333-3333-4333-8333-333333333333` im software:112-Projekt
  (`zwcsgnemijkpyxrqykul`); Zugriff über `src/lib/s112/admin.ts` (Service-Role; nur dieser Mandant darf verändert werden,
  dort liegt auch der produktive „Sandbox"-Mandant!). SQL: `supabase/s112/demo_musterhof.sql`. Vorführ-Zugänge (nur Team): Tabelle `demo_zugaenge` (gueltig_bis NULL = unbefristet).
- Demo-Bereich ist adminOnly (nur Management-Team, zum Vorführen bei Kundenterminen); KEINE Zugänge für Interessenten –
  das läuft später über die Hohenstein-Homepage. Design: ausschließlich HC CD; ICP-CD nur für den „powered by ICP Solutions"-Hinweis.
- Fakturierung: `belege`/`beleg_positionen`/`beleg_zahlungen`, Nummern über RPC `get_next_belegnummer`;
  Zahlung bucht automatisch eine E&A-Einnahme (`import_quelle='rechnung'`). Nummernkreis/Standardtexte in /einstellungen (Karte „Fakturierung").
- Serientermine (Migration 014): Termine mit Wiederholung (täglich/wöchentlich/14-tägig/monatlich, Enddatum Pflicht, max. 2 Jahre)
  werden beim Anlegen als materialisierte Einzeltermine mit gemeinsamer `serie_id` + `serie_regel` erzeugt (createAktivitaet);
  Bearbeiten/Verschieben wirkt je Instanz, Löschen bietet „diesen / ab diesem / ganze Serie" (deleteAktivitaetSerie).
- Morgenbericht auf der Übersicht (/dashboard, nur Hohenstein-Mandant, Schreibberechtigte; `dashboard/MorgenberichtKarte.tsx`, per Suspense
  gestreamt): links Testzugänge über hohenstein-partner.at (`trial_anfragen` + `demo_zugaenge`, letzte 14 Tage, Bot-Ablehnungen ausgeblendet,
  letzte Anmeldung via `s112LetzteAnmeldungen`), rechts Healthstatus software:112 (`src/lib/s112/health.ts`: App-Ping S112_APP_URL,
  DB-Antwortzeit, aktive Mandanten/Stripe-Status, `system_ereignisse` 24 h inkl. Smoke-Test, `morgenberichte`-Cron heute vs. gestern,
  offene `stripe_zahlungen_log`; Smoke-Test läuft in software:112 nur manuell unter Admin → System) mit Gesamtampel; links darunter Block „Support-Tickets“
  (Jira: Kennzahlen, max. 6 offene Tickets nach SLA-Dringlichkeit mit CRM-Kunde) und eigene Support-Ampel im Kopf. Trial-API: /api/public/trial (Website-Formular → Firma/Kontakt/Demo-User/Mails).
- Trialzugänge – Ablauf und Nachfassen (seit 04.12.2026, Migration `trial_nachfassen`): `demo_zugaenge.trial` kennzeichnet Selbstregistrierungen
  über hohenstein-partner.at. Der Cron /api/cron/demo-zugaenge (täglich 05:30 UTC, „heute“ = Kalendertag in Wien über `src/lib/datum/wien.ts`)
  sperrt abgelaufene Zugänge; bei Trialzugängen bekommt der Account Manager (fix Paul, `src/lib/public/trialNachfassen.ts`, Env
  `TRIAL_ACCOUNT_MANAGER_EMAIL`/`_NAME`) eine CRM-Aufgabe „Testzugang abgelaufen – nachfassen“ samt Glocke und E-Mail, und der Interessent
  `TRIAL_ERINNERUNG_TAGE` (Standard 3) Tage vor Ablauf eine Erinnerungsmail (`sendeTrialErinnerungMail`, Reply-To = Account Manager; einmal je
  Laufzeit über `erinnerung_gesendet_am`, Verlängern setzt zurück). Trialanfragen setzen `firmen.account_manager` auf Paul, wenn noch leer.
  Kalendertage nie über `new Date().toISOString().slice(0, 10)` – `heuteWien()`/`plusTage()` verwenden.
- Benachrichtigungen (Migration 022, `src/lib/benachrichtigungen/server.ts`): Ereignisse „Aufgabe zugewiesen", „Aufgabe für alle"
  (`aufgaben.fuer_alle`, Verantwortlich „– Alle –") und „@Erwähnung" (Vorname oder voller Name der Team-Mitglieder in Aufgaben-
  Beschreibung und Termin-Beschreibung, nur neue Erwähnungen beim Bearbeiten) werden über Kanäle zugestellt: App (Tabelle
  `benachrichtigungen`, Glocke in der Kopfleiste über /api/dashboard/hinweise, gelesen via POST /api/benachrichtigungen) und E-Mail
  (Brevo, `sendeSystemMail`; je Benutzer abschaltbar über `profiles.benachrichtigung_email` im Profil). Empfänger-Mails über
  RPC `mandant_mitglieder_mit_email` (nur Service-Role). Auslöser wird nie selbst benachrichtigt; Zustellung ist best effort.
  WhatsApp als weiterer Kanal wäre über die Meta WhatsApp Business Cloud API ergänzbar (Kanal-Liste in `Ereignis.kanaele`).
- Reporting (/reporting, Übersicht → Reporting): Unternehmens-Cockpit je Geschäftsjahr mit Stichtag – KPIs (Einnahmen/Aufwendungen/Ergebnis
  netto, Liquidität, Forderungen, Verbindlichkeiten), Vermögensübersicht als Nebenrechnung zur E&A (Anlagevermögen zu Buchwerten,
  Umlaufvermögen = Kontensalden + offene Ausgangsrechnungen, Verbindlichkeiten = offene Eingangsrechnungen + USt-Saldo-Schätzung),
  Monatsverlauf, Kategorien mit Vorjahr, Konten, USt/UVA; Daten in `reporting/_data.ts`, Druck/PDF über Print-CSS.
- Anlagenverzeichnis (Migrationen 017/018, /buchhaltung/anlagen, übernommen aus KPS Smart Buchhaltung Wellen 7/7b/8):
  Tabelle `anlagen` mit AfA-Methode linear | degressiv (max. 30 %, Wechsel auf linear) | gwg, Halbjahresregel bei Zugang 2. HJ /
  Abgang 1. HJ, Konto-Nr. (Kontenklasse 0), Abgang mit Datum/Erlös; Verknüpfung Anlage ↔ Anschaffungsbuchung (`anlagen.transaktion_id`,
  Kandidaten = Ausgaben in Kategorien mit konto_nr 1–999; Buchungsliste zeigt Badges „Anlage"/„Anlage anlegen"/„AfA", BuchungForm leitet
  bei neuer Kontenklasse-0-Ausgabe zu `/buchhaltung/anlagen?buchung=<id>`). AfA-Buchung am Jahresende (`bucheAfa`/`afaZuruecknehmen`):
  je Anlage eine Ausgabe „Abschreibung (AfA)" (Systemkategorie 7010, 0 % USt, ohne Konto, `ea_transaktionen.anlage_id`, eindeutig je Jahr).
  Anlagenspiegel druckbar (A4 quer) unter /buchhaltung/anlagen/spiegel?jahr=. Reporting rechnet AfA-Buchungen aus den Aufwendungen heraus und
  zeigt „Ergebnis nach AfA" (= Ergebnis + Anlagenkäufe Kontenklasse 0 − AfA laut Verzeichnis). Buchwert-Semantik: AfA wird jährlich per
  31.12. gebucht, im laufenden Jahr gilt der Buchwert 1.1. Berechnung in `src/lib/ea/anlagen.ts`.
- Datencenter (Migration 016): Tab /datencenter mit Ordnerbaum (`ablage_ordner`) + Dateien (`ablage_dateien`, Bucket `datencenter`, 50 MB);
  Datei-Anhänge an Firmen/Kontakten/Aufgaben laufen über dieselbe Ablage (firma_id/kontakt_id/aufgabe_id – Migration 021, Karte
  „Dateien"/„Anhänge" auf den Detailseiten bzw. im Aufgaben-Panel, `DateienKarte`; im Datencenter unter „Anhänge (CRM & Aufgaben)");
  Termine nutzen weiter `aktivitaet_dokumente`. Upload geht DIREKT aus dem Browser in den Bucket
  (signierte Upload-URL, `src/lib/datencenter/upload.ts`, zweistufige JSON-API /api/datencenter/datei start/fertig) – Vercel-Functions
  nehmen nur 4,5 MB Body an; Download/Löschen über /api/datencenter/datei/[id]. Bucket ohne MIME-Allowlist (Migration 019), API sperrt ausführbare Dateien.
- Gemeinsame Mailbox (Migration 015): zusätzlich zu den persönlichen Postfächern eine team-weite Verbindung je Mandant
  (`user_email_connections.gemeinsam`, z. B. office@hohenstein-partner.at); aktive Mailbox wählt das Cookie `hs_mail_konto`
  (Umschalter im Posteingang neben der Adresse), Einrichtung unter Nachrichten → E-Mail-Konto → Gemeinsame Mailbox.
- Slack: Symbol in der Kopfleiste neben der Glocke öffnet den Team-Channel (Workspace icp-consultants.slack.com; Deep-Link `slack://channel`, Fallback `…/archives/<Channel>`; IDs in `Topbar.tsx`).
- Passkeys (wie software:112 KAN-287): Supabase-Passkeys (Beta, supabase-js ≥ 2.116, Browser-Client mit `auth.experimental.passkey`),
  Knopf „Mit Passkey anmelden“ auf /login, Einrichten/Entfernen im Profil (`profil/PasskeyVerwaltung.tsx`, `src/lib/auth/passkey.ts`);
  im Supabase-Dashboard unter Authentication → Passkeys mit RP-ID und Origin `suite.hohenstein-partner.at` freigeschaltet (seit 10.12.2026; Passkeys gelten nur unter dieser Adresse).
- Support (/support, Bereich „Support“): Tickets aus Jira Service Management (jorgena.atlassian.net, Projekt `SUP` „software112 Support“)
  über die REST-API (`src/lib/support/jira.ts`, 60 s gecacht; Jira ist nicht per iframe einbettbar) – Kennzahlen, Ansichten
  Offen/Ohne Bearbeiter/Erledigt/Alle, Klick öffnet das Ticket in Jira. Tickets kommen v. a. aus software:112 („Problem melden“, KAN-230:
  Kunde als kostenloser JSM-Kunde, Organisation = Betrieb, Kontextzeile „Betrieb: <Name> (<Mandanten-ID>)“ in der Beschreibung).
  Zuordnung `crmZuordnungFuerTickets` (`src/lib/support/crm.ts`): Mandanten-ID → `firmen.s112_tenant_id`, sonst Organisation →
  s112-Mandant gleichen Namens → Firma bzw. CRM-Firma gleichen Namens, sonst Melder-E-Mail → Kontakt/Firma;
  Karte „Support-Tickets“ auf Firmen-/Kontakt-Detailseiten (`components/support/SupportTicketsKarte.tsx`, Suspense-Slot `supportKarte`).
  Env: `JIRA_EMAIL`, `JIRA_API_TOKEN` (Agent im Projekt), optional `JIRA_SITE_URL`, `JIRA_SUPPORT_PROJECT`, `JIRA_CLOUD_ID` (Service-Konto, scoped Token).
- Adresse der Suite (KAN-446): seit 10.12.2026 `https://suite.hohenstein-partner.at` (CNAME bei World4You, Nameserver bleiben dort). Links in E-Mails entstehen aus `NEXT_PUBLIC_APP_URL`; der Proxy leitet
  die in `SUITE_ALTE_HOSTS` genannten früheren Hosts mit 308 dorthin weiter (`src/lib/app/alteAdresse.ts`, `/api` ausgenommen – Website-Formular,
  Cron und Webhooks; `hohenstein-suite.vercel.app` bleibt dafür erreichbar). Bei einem Adresswechsel mitziehen: Supabase Auth (Site URL, Redirect-URLs,
  Passkey-RP-ID und -Origin – Passkeys neu anlegen), Website (`assets/site.js` `API_BASE` und `connect-src` in `.htaccess`); `TRIAL_ALLOWED_ORIGINS` bleibt.
- PWA: Manifest `src/app/manifest.ts`, Apple-Metadaten in `src/app/layout.tsx`, öffentliche Installationsanleitung /installieren (Link fürs Team).
- PDF-Anhänge (Migrationen `beleg_anhaenge_rechnungen`, `anhaenge_anlagen_dauerauftraege`): E&A-Buchungen und Eingangsrechnungen hängen Belege über
  `ea_belege` (Bucket `ea-belege`, Upload /api/buchhaltung/belege mit `transaktion_id` bzw. `eingangsrechnung_id`, ohne KI, max. 4 MB; Öffnen über
  /api/buchhaltung/belege/[id]); beim Bezahlen einer Eingangsrechnung wandern ihre Belege an die E&A-Ausgabe, Zahlung zurücknehmen löst sie wieder.
  Komponente `components/ea/BuchungBelege.tsx` (Buchungsformular, Eingangsrechnungs-Dialog). Fakturierungsbelege (Rechnung/Angebot/Gutschrift),
  Anlagen und Daueraufträge nutzen die Datencenter-Ablage (`ablage_dateien.beleg_id/anlage_id/dauerauftrag_id`; `DateienKarte` bzw. `components/ui/AnhangFeld.tsx`).
- Stripe-Buchungen (KAN-448, `src/lib/stripe/`): Zahlungen der software:112-Kunden (Stripe-Konto der OG) werden ohne Handgriff in die E&A gebucht.
  Webhook /api/stripe/webhook (eigene Signaturprüfung, Ereignis-ID eindeutig in `stripe_ereignisse`, bei Fehler 500 → Stripe stellt erneut zu) lädt die
  Objekte immer frisch per REST (`api.ts`, feste API-Version, kein SDK) und bucht je Balance-Transaction (`buchen.ts`, `stripe_bewegungen`): Zahlung =
  Einnahme(n) je Erlösart/Steuersatz am Zahlungstag (Kategorien „SaaS Erlöse software:112“ bzw. „Erlöse aus Premium-Support software:112“, Preis-IDs in
  `STRIPE_PRICE_PREMIUM_SUPPORT`) samt Stripe-Rechnungs-PDF als Beleg und Firma, Gebühr = Ausgabe „Zahlungsgebühren“ (0 %, `reverse_charge`), Erstattung/Rückbuchung = Einnahme mit negativem Betrag (nur `import_quelle='stripe'`), Auszahlung = Umbuchung Konto „Stripe“ → Bank
  (`konto_umbuchungen.stripe_ref`). Jede Bewegung verändert das Konto „Stripe“ genau um ihr Netto; im abgeschlossenen Zeitraum wird am heutigen Tag gebucht.
  Idempotenz über `ea_transaktionen.bank_ref` (`stripe:<in_…|ch_…|bt_…>`). Firma über `firmen.stripe_customer_id`, sonst Kunden-Metadaten `tenant_id` →
  `firmen.s112_tenant_id`, sonst Kundennummer; ohne Treffer Status „nicht zugeordnet“ + Aufgabe, Zuordnung von Hand unter /software112 (Karte
  „Stripe-Buchungen“). Fehlgeschlagene Zahlung: keine Buchung, Aktivität + Aufgabe für den Account Manager. Täglicher Abgleich /api/cron/stripe-abgleich
  (14 Tage; `?seit=JJJJ-MM-TT` für den einmaligen Import). CRM-Karte „Abrechnung“ (`components/stripe/AbrechnungKarte.tsx`), Morgenbericht-Zeile „Stripe“.
  Rechenregeln in Cent in `plan.ts`. Env: `STRIPE_SECRET_KEY` (eingeschränkter Schlüssel, nur lesend), `STRIPE_WEBHOOK_SECRET`, optional `STRIPE_TENANT_ID`.
  Tests: `npm test` (node:test, Attrappen in `scripts/tests/attrappen.mjs`) – nach jeder Änderung an `src/lib/stripe` ausführen.
- Reverse Charge bei Eingangsleistungen (Migration `ea_reverse_charge`): `ea_transaktionen.reverse_charge` – nur Ausgaben mit 0 % USt (CHECK,
  `reverseChargeMoeglich` in `lib/ea/types.ts`), Haken im Buchungsformular, Stripe-Gebühren automatisch. `berechne_ea_uva` liefert dazu `rc_bmgl`,
  `rc_ust` (Kz 057) und `rc_vst` (Kz 066, anteilig abzugsfähig), gerechnet mit 20 % (`REVERSE_CHARGE_UST_SATZ`); `ea_uva.zahllast` enthält beide,
  `ust_gesamt`/`vst_gesamt` (Kz 060) nicht. Nicht in Kz 000.
- Verbindlichkeiten: `eingangsrechnungen` (/rechnungen/verbindlichkeiten); Bezahlen bucht E&A-Ausgabe (`import_quelle='eingangsrechnung'`),
  Zahlung zurücknehmen löscht sie (nur wenn nicht gesperrt). Fällige Eingangs-/überfällige Ausgangsrechnungen erscheinen in der Hinweis-Glocke.

## Tech-Konventionen
- Next.js 16 App Router, TypeScript, Tailwind 3 (Farbpräfix `hs-…`, Tokens lt. hohenstein-CD), Supabase SSR.
- `(supabase.from('tabelle') as any)` Muster; `tenant_id` immer aus `getCurrentMembership()` (server-only, `src/lib/auth/roles.ts`).
- Rollen `admin | mitarbeiter | leser`; `canWrite` / `canAdmin`. `lib/auth/roles` nie in Client-Komponenten importieren.
- Navigation zentral in `src/lib/navigation/index.ts`; Layout `src/app/(dashboard)/layout.tsx`, Kopfleiste/TabNav in `src/components/layout/`.
- DB-Funktionen: `set search_path = public`, `revoke execute from public, anon`, `pruefe_tenant_zugriff(p_tenant_id, rollen)` als erste Zeile.
- Gesperrte Buchungen (`is_locked`) sind per Trigger geschützt; UVA erst nach Monatsabschlüssen (RPC `sperre_ea_uva`).
- Details zur Portierung/Schema: `PORTIERUNG.md`.
- Migrationen: `supabase/migrations/` enthält genau die Remote-Historie als `<version>_<name>.sql` (Version = Zeitstempel aus `supabase_migrations.schema_migrations`), Projekt-Ref `usvniwfqozqkxdhjjumm`. Die älteren, handnummerierten Dateien liegen unverändert in `supabase/migrations_legacy/` (bis 24.09.2026; „Migration 013“ usw. = diese Dateien).
  Neue Migrationen per Supabase-MCP `apply_migration` mit `<name>` einspielen – nicht im SQL Editor, der schreibt keine Historie –, danach die von `list_migrations` gemeldete Version übernehmen und die Datei exakt als `supabase/migrations/<version>_<name>.sql` speichern; keine eigene Nummer oder Zeitstempel erfinden. Prüfen mit `npx supabase migration list` (lokal = remote).
  Neuaufbau einer Datenbank: alle Dateien aus `migrations_legacy/` in Reihenfolge, danach nur die Dateien aus `migrations/` mit Version nach `20260923190450`.

## Arbeitsweise
- Claude schreibt Code + SQL und spielt Migrationen direkt über den Supabase-MCP ein; geänderte Dateien liefert Claude direkt
  in den Projektordner. Jörgen committet und pusht dann mit `.\push.ps1 "Beschreibung"` (= git add -A, commit, push) –
  Vercel deployt automatisch.
- Umsetzungsentscheidungen direkt umsetzen; Rückmeldung erfolgt auf der Live-Version.
