-- PDF-Anhänge an Anlagen (Anlagenverzeichnis) und Daueraufträgen (z. B. Vertrag) über die Datencenter-Ablage. Idempotent.
alter table ablage_dateien add column if not exists anlage_id uuid references anlagen(id) on delete set null;
alter table ablage_dateien add column if not exists dauerauftrag_id uuid references ea_dauerauftraege(id) on delete set null;
create index if not exists idx_abldat_anlage on ablage_dateien (anlage_id) where anlage_id is not null;
create index if not exists idx_abldat_dauerauftrag on ablage_dateien (dauerauftrag_id) where dauerauftrag_id is not null;
comment on table ablage_dateien is 'Datencenter: Dateien (Bucket datencenter); ordner_id NULL + firma_id/kontakt_id/aufgabe_id/beleg_id/anlage_id/dauerauftrag_id = Anhang an Firma, Kontakt, Aufgabe, Fakturierungsbeleg, Anlage oder Dauerauftrag';
