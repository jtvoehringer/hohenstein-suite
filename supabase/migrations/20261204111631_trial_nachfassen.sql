-- Trialzugänge: Nachfassen (Erinnerungsmail vor Ablauf, Aufgabe für den Account Manager bei Ablauf)
-- trial                  = Selbstregistrierung über hohenstein-partner.at (nur für diese wird nachgefasst)
-- erinnerung_gesendet_am = Erinnerungsmail an den Interessenten verschickt (je Laufzeit einmal;
--                          Verlängern bzw. erneute Registrierung setzt den Wert zurück)
alter table public.demo_zugaenge
  add column if not exists trial boolean not null default false,
  add column if not exists erinnerung_gesendet_am timestamptz;

update public.demo_zugaenge
   set trial = true
 where trial = false and notizen like 'Selbstregistrierung über hohenstein-partner.at%';

comment on column public.demo_zugaenge.trial is 'Selbstregistrierung über die Website (Trialzugang) – Grundlage für das Nachfassen';
comment on column public.demo_zugaenge.erinnerung_gesendet_am is 'Erinnerungsmail vor Ablauf an den Interessenten verschickt';
