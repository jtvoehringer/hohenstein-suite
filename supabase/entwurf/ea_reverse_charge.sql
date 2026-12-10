-- E&A: Eingangsleistungen mit Reverse Charge (Übergang der Steuerschuld, § 19 Abs. 1 UStG) in der UVA
-- ENTWURF – wird per Supabase-MCP `apply_migration` (Name `ea_reverse_charge`) eingespielt und danach
-- unter supabase/migrations/<version>_ea_reverse_charge.sql abgelegt.
--
-- Eine Ausgabe mit 0 % USt kann als Reverse-Charge-Leistung gekennzeichnet werden (z. B. Stripe-Gebühren
-- von Stripe Payments Europe Ltd., Irland). Die UVA weist dafür die geschuldete Steuer (Kz 057) und die
-- gleich hohe Vorsteuer (Kz 066) aus; gerechnet wird mit dem Normalsteuersatz 20 %.

-- 1) Kennzeichen an der Buchung
alter table ea_transaktionen add column if not exists reverse_charge boolean not null default false;
comment on column ea_transaktionen.reverse_charge is
  'Eingangsleistung mit Übergang der Steuerschuld (Reverse Charge, § 19 Abs. 1 UStG): Ausgabe mit 0 % USt; die UVA weist 20 % als Steuerschuld (Kz 057) und als Vorsteuer (Kz 066) aus.';
alter table ea_transaktionen drop constraint if exists ea_transaktionen_reverse_charge_check;
alter table ea_transaktionen add constraint ea_transaktionen_reverse_charge_check
  check (not reverse_charge or (typ = 'ausgabe' and ust_satz = 0 and not erfolgsneutral));

-- 2) UVA-Meldung: Bemessungsgrundlage, Steuerschuld (Kz 057) und Vorsteuer (Kz 066)
alter table ea_uva add column if not exists rc_bmgl numeric not null default 0;
alter table ea_uva add column if not exists rc_ust  numeric not null default 0;
alter table ea_uva add column if not exists rc_vst  numeric not null default 0;
comment on column ea_uva.rc_bmgl is 'Bemessungsgrundlage der Reverse-Charge-Eingangsleistungen (netto)';
comment on column ea_uva.rc_ust  is 'Steuerschuld gemäß § 19 Abs. 1 zweiter Satz UStG (Kz 057)';
comment on column ea_uva.rc_vst  is 'Vorsteuer betreffend die Steuerschuld gemäß § 19 Abs. 1 zweiter Satz UStG (Kz 066)';
-- Zahllast samt Reverse Charge (bei voller Abzugsfähigkeit heben sich Kz 057 und Kz 066 auf);
-- ust_gesamt und vst_gesamt (Kz 060) bleiben ohne Reverse Charge
alter table ea_uva alter column zahllast
  set expression as (((ust_10 + ust_13) + ust_20 + rc_ust) - ((vst_10 + vst_13) + vst_20 + rc_vst));

-- 3) Berechnung: drei weitere Ausgabespalten (Rückgabetyp ändert sich → neu anlegen)
drop function if exists berechne_ea_uva(uuid, smallint, text);
create function berechne_ea_uva(p_tenant_id uuid, p_jahr smallint, p_zeitraum text)
returns table(bmgl_0 numeric, bmgl_10 numeric, bmgl_13 numeric, bmgl_20 numeric,
              ust_10 numeric, ust_13 numeric, ust_20 numeric,
              vst_10 numeric, vst_13 numeric, vst_20 numeric,
              rc_bmgl numeric, rc_ust numeric, rc_vst numeric)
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
    coalesce(sum(case when t.typ='ausgabe'  and t.ust_satz=20 then round(t.ust_betrag * t.abzugsfaehig_pct / 100, 2) else 0 end), 0),
    -- Reverse Charge: 20 % der Bemessungsgrundlage als Steuerschuld und (anteilig abzugsfähig) als Vorsteuer
    coalesce(sum(case when t.reverse_charge then t.betrag_netto else 0 end), 0),
    coalesce(sum(case when t.reverse_charge then round(t.betrag_netto * 0.20, 2) else 0 end), 0),
    coalesce(sum(case when t.reverse_charge then round(round(t.betrag_netto * 0.20, 2) * t.abzugsfaehig_pct / 100, 2) else 0 end), 0)
  from ea_transaktionen t
  where t.tenant_id = p_tenant_id and t.datum between v_von and v_bis
    and not t.erfolgsneutral;
end;
$$;
revoke execute on function berechne_ea_uva(uuid, smallint, text) from public, anon;
grant execute on function berechne_ea_uva(uuid, smallint, text) to authenticated, service_role;

-- 4) Bereits gebuchte Stripe-Gebühren kennzeichnen (offener Zeitraum; gesperrte Buchungen bleiben unberührt)
update ea_transaktionen set reverse_charge = true
where import_quelle = 'stripe' and typ = 'ausgabe' and ust_satz = 0 and bank_ref like 'stripe:fee:%'
  and not is_locked and not reverse_charge;
