-- PDF-Anhänge an Fakturierungsbelegen (Rechnungen/Angebote/Gutschriften) und Eingangsrechnungen.
-- belege → Datencenter-Ablage (ablage_dateien.beleg_id); Eingangsrechnungen → E&A-Belege
-- (ea_belege.eingangsrechnung_id), die beim Bezahlen an die E&A-Ausgabe gehängt werden. Idempotent.
alter table ablage_dateien add column if not exists beleg_id uuid references belege(id) on delete set null;
create index if not exists idx_abldat_beleg on ablage_dateien (beleg_id) where beleg_id is not null;
comment on table ablage_dateien is 'Datencenter: Dateien (Bucket datencenter); ordner_id NULL + firma_id/kontakt_id/aufgabe_id/beleg_id = Anhang an Firma, Kontakt, Aufgabe oder Fakturierungsbeleg';

alter table ea_belege add column if not exists eingangsrechnung_id uuid references eingangsrechnungen(id) on delete set null;
create index if not exists idx_eabel_er on ea_belege (eingangsrechnung_id) where eingangsrechnung_id is not null;
comment on column ea_belege.eingangsrechnung_id is 'Anhang einer Eingangsrechnung; beim Bezahlen wird ea_transaktion_id gesetzt';
