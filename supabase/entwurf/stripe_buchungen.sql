-- KAN-448: Stripe-Abrechnungen automatisch in die E&A buchen und dem Kunden im CRM zuordnen.
-- ENTWURF – wird per Supabase-MCP `apply_migration` (Name `stripe_buchungen`) eingespielt und danach
-- unter supabase/migrations/<version>_stripe_buchungen.sql abgelegt.
--
-- Grundregel: jede Stripe-Bewegung (Balance Transaction) verändert das Konto „Stripe“ um ihren
-- Nettobetrag – Zahlung = Einnahme + Gebühr als Ausgabe, Erstattung = Einnahme mit negativem
-- Betrag, Auszahlung = Umbuchung auf das Bankkonto.

-- 1) CRM: Stripe-Kunde an der Firma (wird beim ersten Treffer automatisch gesetzt)
alter table firmen add column if not exists stripe_customer_id text;
comment on column firmen.stripe_customer_id is
  'Stripe-Kunden-ID (cus_…) – automatisch über den verknüpften software:112-Mandanten bzw. die Kundennummer gesetzt (KAN-448)';
create unique index if not exists uq_firmen_stripe_customer on firmen (tenant_id, stripe_customer_id) where stripe_customer_id is not null;

-- 2) E&A: Herkunft „stripe“; Gegenbuchungen (Erstattung, Rückbuchung, erstattete Gebühr) tragen einen
--    negativen Betrag – nur für Stripe-Buchungen, alles andere bleibt ≥ 0
alter table ea_transaktionen drop constraint ea_transaktionen_import_quelle_check;
alter table ea_transaktionen add constraint ea_transaktionen_import_quelle_check
  check (import_quelle in ('manuell', 'csv', 'beleg', 'dauerauftrag', 'rechnung', 'eingangsrechnung', 'software112', 'stripe'));
alter table ea_transaktionen drop constraint ea_transaktionen_betrag_netto_check;
alter table ea_transaktionen add constraint ea_transaktionen_betrag_netto_check
  check (betrag_netto >= 0 or import_quelle = 'stripe');

-- 3) Umbuchungen: eindeutige Stripe-Referenz (Auszahlung po_…) gegen doppelte Buchung
alter table konto_umbuchungen add column if not exists stripe_ref text;
comment on column konto_umbuchungen.stripe_ref is 'Stripe-Referenz der Auszahlung (stripe:<Bewegung>) – eindeutig je Mandant';
create unique index if not exists uq_konto_umbuchungen_stripe_ref on konto_umbuchungen (tenant_id, stripe_ref) where stripe_ref is not null;

-- 4) Einstellungen: Konto „Stripe“ und Bankkonto der Auszahlungen
alter table tenant_einstellungen add column if not exists stripe_konto_id uuid references konten(id) on delete set null;
alter table tenant_einstellungen add column if not exists stripe_bank_konto_id uuid references konten(id) on delete set null;
comment on column tenant_einstellungen.stripe_konto_id is 'Verrechnungskonto „Stripe“: Zahlungen, Gebühren und Auszahlungen laufen darüber (KAN-448)';
comment on column tenant_einstellungen.stripe_bank_konto_id is 'Bankkonto, auf das Stripe auszahlt (Ziel der Umbuchung)';

-- 5) Ereignisprotokoll: jedes Stripe-Ereignis wird genau einmal verarbeitet
create table if not exists stripe_ereignisse (
  id             uuid        primary key default gen_random_uuid(),
  tenant_id      uuid        not null references tenants(id) on delete cascade,
  event_id       text        not null unique,
  typ            text        not null,
  objekt_id      text,
  livemode       boolean     not null default true,
  status         text        not null default 'in_arbeit' check (status in ('in_arbeit', 'verarbeitet', 'ignoriert', 'fehler')),
  fehler         text,
  versuche       integer     not null default 1,
  empfangen_am   timestamptz not null default now(),
  verarbeitet_am timestamptz
);
comment on table stripe_ereignisse is 'Empfangene Stripe-Webhook-Ereignisse (KAN-448) – event_id eindeutig, damit ein doppelt zugestelltes Ereignis nur einmal bucht';
create index if not exists idx_stripe_ereignisse_tenant on stripe_ereignisse (tenant_id, empfangen_am desc);
create index if not exists idx_stripe_ereignisse_objekt on stripe_ereignisse (objekt_id, typ);

-- 6) Bewegungen: was zu welcher Stripe-Bewegung gebucht wurde (Grundlage für Abgleich, CRM-Karte, Morgenbericht)
create table if not exists stripe_bewegungen (
  id                 uuid        primary key default gen_random_uuid(),
  tenant_id          uuid        not null references tenants(id) on delete cascade,
  bt_id              text        not null,
  typ                text        not null,
  art                text        not null check (art in ('zahlung', 'korrektur', 'auszahlung', 'rueckholung', 'gebuehr', 'unbekannt', 'ohne_stripe')),
  status             text        not null check (status in ('gebucht', 'nicht_zugeordnet', 'offen')),
  betrag             numeric(12,2) not null,
  gebuehr            numeric(12,2) not null default 0,
  datum              date        not null,
  quelle_id          text,
  stripe_customer_id text,
  kunde_name         text,
  firma_id           uuid        references firmen(id) on delete set null,
  invoice_id         text,
  rechnungsnummer    text,
  buchung_ref        text,
  aufgabe_id         uuid        references aufgaben(id) on delete set null,
  hinweis            text,
  erstellt_am        timestamptz not null default now(),
  unique (tenant_id, bt_id)
);
comment on table stripe_bewegungen is 'Stripe-Bewegungen (Balance Transactions) und ihr Buchungsstand in der E&A (KAN-448)';
create index if not exists idx_stripe_bewegungen_tenant on stripe_bewegungen (tenant_id, datum desc);
create index if not exists idx_stripe_bewegungen_firma on stripe_bewegungen (firma_id);
create index if not exists idx_stripe_bewegungen_kunde on stripe_bewegungen (tenant_id, stripe_customer_id);
create index if not exists idx_stripe_bewegungen_aufgabe on stripe_bewegungen (aufgabe_id);

-- Lesen: Team-Mitglieder des Mandanten; Schreiben ausschließlich per Service-Role (Webhook, Cron)
alter table stripe_ereignisse enable row level security;
alter table stripe_bewegungen enable row level security;
drop policy if exists "stripe_ereignisse_select" on stripe_ereignisse;
create policy "stripe_ereignisse_select" on stripe_ereignisse for select to authenticated
  using (user_has_role_in_tenant(tenant_id, array['admin', 'mitarbeiter', 'leser']));
drop policy if exists "stripe_bewegungen_select" on stripe_bewegungen;
create policy "stripe_bewegungen_select" on stripe_bewegungen for select to authenticated
  using (user_has_role_in_tenant(tenant_id, array['admin', 'mitarbeiter', 'leser']));
revoke all on stripe_ereignisse, stripe_bewegungen from anon, authenticated;
grant select on stripe_ereignisse, stripe_bewegungen to authenticated;
grant all on stripe_ereignisse, stripe_bewegungen to service_role;

-- 7) Kategorien (Vorlage und Hohenstein-Mandant) – Namen laut Entscheidung im Ticket (13.11.2026)
insert into ea_kategorien (tenant_id, typ, name, konto_nr, ust_satz_std, abzugsfaehig_pct, sortierung)
select t.tenant_id, k.typ, k.name, k.konto_nr, k.ust_satz_std, 100, k.sortierung
from (values (null::uuid), ('11111111-1111-4111-8111-111111111111'::uuid)) as t(tenant_id)
cross join (values
  ('einnahme', 'SaaS Erlöse software:112',                 4110, 20, 21),
  ('einnahme', 'Erlöse aus Premium-Support software:112',  4120, 20, 22),
  ('ausgabe',  'Zahlungsgebühren',                         7710,  0, 191)
) as k(typ, name, konto_nr, ust_satz_std, sortierung)
where not exists (
  select 1 from ea_kategorien e where e.name = k.name and e.tenant_id is not distinct from t.tenant_id);

-- 8) Konto „Stripe“ für die Hohenstein Partner OG; Bankkonto = das einzige aktive Girokonto
insert into konten (tenant_id, name, typ, eroeffnungsdatum, eroeffnungssaldo, sortierung)
select '11111111-1111-4111-8111-111111111111', 'Stripe', 'sonstiges', date '2026-12-09', 0, 50
where not exists (select 1 from konten where tenant_id = '11111111-1111-4111-8111-111111111111' and name = 'Stripe');

update tenant_einstellungen e set
  stripe_konto_id = (select id from konten where tenant_id = e.tenant_id and name = 'Stripe'),
  stripe_bank_konto_id = coalesce(e.stripe_bank_konto_id, (
    select id from konten where tenant_id = e.tenant_id and typ = 'giro' and aktiv
    and (select count(*) from konten k2 where k2.tenant_id = e.tenant_id and k2.typ = 'giro' and k2.aktiv) = 1))
where e.tenant_id = '11111111-1111-4111-8111-111111111111' and e.stripe_konto_id is null;
