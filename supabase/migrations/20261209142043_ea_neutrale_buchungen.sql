-- E&A: erfolgsneutrale Buchungen (Einlagen/Entnahmen, Kapitalzufuhr der Gesellschafter)
-- Neuer Kategorietyp 'neutral': Buchungen in solchen Kategorien bewegen nur das Geldkonto,
-- zählen aber weder als Betriebseinnahme/-ausgabe (E&A-Ergebnis) noch für die UVA (nicht steuerbar).

-- 1) Kategorietyp erweitern
alter table ea_kategorien drop constraint ea_kategorien_typ_check;
alter table ea_kategorien add constraint ea_kategorien_typ_check
  check (typ in ('einnahme', 'ausgabe', 'beides', 'neutral'));

-- 2) Kennzeichen je Buchung (per Trigger aus der Kategorie abgeleitet)
alter table ea_transaktionen add column erfolgsneutral boolean not null default false;
comment on column ea_transaktionen.erfolgsneutral is
  'Erfolgsneutrale Buchung (Kategorie vom Typ neutral, z. B. Einlage/Entnahme): nicht im E&A-Ergebnis, nicht in der UVA; USt immer 0 %.';

create or replace function ea_transaktion_neutral_setzen()
returns trigger language plpgsql set search_path = public as $$
begin
  new.erfolgsneutral := new.kategorie_id is not null and exists (
    select 1 from public.ea_kategorien k where k.id = new.kategorie_id and k.typ = 'neutral');
  if new.erfolgsneutral then
    -- nicht steuerbar: keine USt/VSt, nicht abzugsfähig
    new.ust_satz := 0;
    new.abzugsfaehig_pct := 0;
  end if;
  return new;
end;
$$;
revoke execute on function ea_transaktion_neutral_setzen() from public, anon, authenticated;

-- Name so gewählt, dass der Trigger vor ea_transaktionen_sperre läuft (alphabetisch)
create trigger ea_transaktionen_neutral before insert or update on ea_transaktionen
  for each row execute function ea_transaktion_neutral_setzen();

-- 3) Kategorie darf nicht zwischen „neutral“ und erfolgswirksam wechseln, solange Buchungen daran hängen
create or replace function ea_kategorie_typwechsel_pruefen()
returns trigger language plpgsql set search_path = public as $$
begin
  if (old.typ = 'neutral') <> (new.typ = 'neutral')
     and exists (select 1 from public.ea_transaktionen t where t.kategorie_id = old.id) then
    raise exception 'Die Kategorie hat bereits Buchungen – der Typ kann nicht zwischen „Erfolgsneutral“ und Einnahme/Ausgabe wechseln.';
  end if;
  return new;
end;
$$;
revoke execute on function ea_kategorie_typwechsel_pruefen() from public, anon, authenticated;

create trigger ea_kategorien_typwechsel before update of typ on ea_kategorien
  for each row execute function ea_kategorie_typwechsel_pruefen();

-- 4) UVA: erfolgsneutrale Buchungen ausnehmen
create or replace function berechne_ea_uva(p_tenant_id uuid, p_jahr smallint, p_zeitraum text)
returns table(bmgl_0 numeric, bmgl_10 numeric, bmgl_13 numeric, bmgl_20 numeric,
              ust_10 numeric, ust_13 numeric, ust_20 numeric,
              vst_10 numeric, vst_13 numeric, vst_20 numeric)
language plpgsql security definer set search_path = public as $$
declare
  v_von date; v_bis date;
begin
  perform public.pruefe_tenant_zugriff(p_tenant_id);
  if p_zeitraum in ('Q1','Q2','Q3','Q4') then
    v_von := make_date(p_jahr, (case p_zeitraum when 'Q1' then 1 when 'Q2' then 4 when 'Q3' then 7 else 10 end), 1);
    v_bis := (v_von + interval '3 months' - interval '1 day')::date;
  else
    v_von := make_date(p_jahr, p_zeitraum::smallint, 1);
    v_bis := (v_von + interval '1 month' - interval '1 day')::date;
  end if;
  return query
  select
    coalesce(sum(case when t.typ='einnahme' and t.ust_satz=0  then t.betrag_netto else 0 end), 0),
    coalesce(sum(case when t.typ='einnahme' and t.ust_satz=10 then t.betrag_netto else 0 end), 0),
    coalesce(sum(case when t.typ='einnahme' and t.ust_satz=13 then t.betrag_netto else 0 end), 0),
    coalesce(sum(case when t.typ='einnahme' and t.ust_satz=20 then t.betrag_netto else 0 end), 0),
    coalesce(sum(case when t.typ='einnahme' and t.ust_satz=10 then t.ust_betrag else 0 end), 0),
    coalesce(sum(case when t.typ='einnahme' and t.ust_satz=13 then t.ust_betrag else 0 end), 0),
    coalesce(sum(case when t.typ='einnahme' and t.ust_satz=20 then t.ust_betrag else 0 end), 0),
    coalesce(sum(case when t.typ='ausgabe'  and t.ust_satz=10 then round(t.ust_betrag * t.abzugsfaehig_pct / 100, 2) else 0 end), 0),
    coalesce(sum(case when t.typ='ausgabe'  and t.ust_satz=13 then round(t.ust_betrag * t.abzugsfaehig_pct / 100, 2) else 0 end), 0),
    coalesce(sum(case when t.typ='ausgabe'  and t.ust_satz=20 then round(t.ust_betrag * t.abzugsfaehig_pct / 100, 2) else 0 end), 0)
  from ea_transaktionen t
  where t.tenant_id = p_tenant_id and t.datum between v_von and v_bis
    and not t.erfolgsneutral;
end;
$$;
revoke execute on function berechne_ea_uva(uuid, smallint, text) from public, anon;
grant execute on function berechne_ea_uva(uuid, smallint, text) to authenticated, service_role;

-- 5) Standardkategorien (Vorlage, EKR Klasse 9 – Privat/Gesellschafter-Verrechnung)
insert into ea_kategorien (tenant_id, typ, name, konto_nr, ust_satz_std, abzugsfaehig_pct, sortierung) values
  (null, 'neutral', 'Kapitaleinlage Gesellschafter', 9610, 0, 0, 900),
  (null, 'neutral', 'Entnahme Gesellschafter',       9600, 0, 0, 910);

-- …und für bestehende Mandanten mit eigenen Kategorien gleich ergänzen
insert into ea_kategorien (tenant_id, typ, name, konto_nr, ust_satz_std, abzugsfaehig_pct, sortierung, aktiv)
select t.tenant_id, v.typ, v.name, v.konto_nr, 0, 0, v.sortierung, true
from (select distinct tenant_id from ea_kategorien where tenant_id is not null) t
cross join (values
  ('neutral', 'Kapitaleinlage Gesellschafter', 9610, 900),
  ('neutral', 'Entnahme Gesellschafter',       9600, 910)
) as v(typ, name, konto_nr, sortierung)
on conflict (tenant_id, name) do nothing;
