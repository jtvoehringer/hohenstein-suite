// IMAP-Hilfsfunktionen (imapflow + mailparser). Server-only – wird nur aus
// Route-Handlern aufgerufen. Pro Request wird eine Verbindung geöffnet und
// am Ende wieder geschlossen (mitImap).
import { ImapFlow, type ListResponse, type FetchMessageObject, type MessageAddressObject } from 'imapflow'
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser'
import type { OrdnerInfo, NachrichtKurz, NachrichtDetail, AnhangInfo } from './types'
import { sanitizeHtml, htmlZuText } from './html'

export type ImapZugang = {
  host: string
  port: number
  user: string
  pass: string
}

/** Standardordner-Namen (Fallback, wenn der Server keine SPECIAL-USE-Flags liefert) */
const ORDNER_NAMEN: Record<string, string[]> = {
  '\\Sent':    ['Sent', 'Sent Items', 'Sent Messages', 'Gesendet', 'Gesendete Elemente', 'Gesendete Objekte'],
  '\\Drafts':  ['Drafts', 'Entwürfe'],
  '\\Trash':   ['Trash', 'Deleted Items', 'Deleted Messages', 'Gelöschte Elemente', 'Gelöschte Objekte', 'Papierkorb'],
  '\\Junk':    ['Junk', 'Junk E-mail', 'Junk Email', 'Junk-E-Mail', 'Spam', 'Spamverdacht'],
  '\\Archive': ['Archive', 'Archiv'],
}

const ANZEIGE_NAMEN: Record<string, string> = {
  '\\Inbox':   'Posteingang',
  '\\Sent':    'Gesendet',
  '\\Drafts':  'Entwürfe',
  '\\Trash':   'Papierkorb',
  '\\Junk':    'Spam',
  '\\Archive': 'Archiv',
}

const SPECIAL_REIHENFOLGE = ['\\Inbox', '\\Sent', '\\Drafts', '\\Archive', '\\Junk', '\\Trash']

/** Neuen, noch nicht verbundenen Client erzeugen (mit Timeouts, ohne Logging) */
export function imapClient(z: ImapZugang): ImapFlow {
  const port = Number(z.port) || 993
  return new ImapFlow({
    host: z.host,
    port,
    secure: port === 993,           // 143 → STARTTLS, falls vom Server angeboten
    auth: { user: z.user, pass: z.pass },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 90_000,
    clientInfo: { name: 'Hohenstein Suite', vendor: 'Hohenstein Partner OG' },
  })
}

/** Verbindung öffnen, Callback ausführen, Verbindung garantiert schließen */
export async function mitImap<T>(z: ImapZugang, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = imapClient(z)
  // Fehler-Events abfangen, sonst wirft Node bei einem unbehandelten 'error' den Prozess
  client.on('error', () => { /* wird über die Promise-Ablehnung des jeweiligen Befehls gemeldet */ })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    try { await client.logout() } catch { client.close() }
  }
}

/** Nur Login prüfen (für „Verbindung testen") */
export async function imapPruefen(z: ImapZugang): Promise<void> {
  await mitImap(z, async () => { /* Login genügt */ })
}

// ── Ordner ───────────────────────────────────────────────────────────────────

function specialUseAusName(l: ListResponse): string | null {
  if (l.specialUse) return l.specialUse
  if (l.path.toUpperCase() === 'INBOX') return '\\Inbox'
  const name = l.name.toLowerCase()
  for (const [flag, namen] of Object.entries(ORDNER_NAMEN)) {
    if (namen.some(n => n.toLowerCase() === name)) return flag
  }
  return null
}

/** Namensraum-Präfix ohne Trenner (z. B. „INBOX“ bei Dovecot mit „INBOX.“) – dieser Elternteil zählt in der Anzeige nicht */
type Namensraum = { prefix?: string; delimiter?: string } | undefined
/** imapflow setzt `namespace` nach dem Login, die Typdefinition kennt das Feld nicht */
const namensraum = (client: ImapFlow): Namensraum => (client as unknown as { namespace?: Namensraum }).namespace

function namensraumWurzel(client: ImapFlow): string | null {
  const ns = namensraum(client)
  if (!ns?.prefix) return null
  const p = ns.delimiter && ns.prefix.endsWith(ns.delimiter) ? ns.prefix.slice(0, -ns.delimiter.length) : ns.prefix
  return p || null
}

/**
 * Alle Mailboxen inkl. Zähler als Baum in Anzeigereihenfolge (wie software:112):
 * oberste Ebene Standardordner zuerst, dann alphabetisch; Unterordner direkt
 * unter ihrem Elternordner, alphabetisch.
 */
export async function listeOrdner(client: ImapFlow): Promise<OrdnerInfo[]> {
  const liste = await client.list({ statusQuery: { messages: true, unseen: true } })
  const wurzel = namensraumWurzel(client)
  const alle = new Set(liste.map(l => l.path))
  const elternVon = (l: ListResponse): string | null => {
    const pp = l.parentPath || ''
    if (!pp) return null
    if (wurzel && pp.toUpperCase() === wurzel.toUpperCase() && pp.toUpperCase() === 'INBOX') return null
    return pp
  }
  const ordner: OrdnerInfo[] = liste
    .filter(l => !l.flags.has('\\Noselect') && !l.flags.has('\\NonExistent'))
    .map(l => {
      const su = specialUseAusName(l)
      const eltern = elternVon(l)
      return {
        path: l.path,
        name: su && ANZEIGE_NAMEN[su] && (su === '\\Inbox' || !eltern) ? ANZEIGE_NAMEN[su] : l.name,
        specialUse: su,
        unread: l.status?.unseen ?? 0,
        total: l.status?.messages ?? 0,
        ebene: 0,
        eltern: eltern && alle.has(eltern) ? eltern : null,
        trenner: l.delimiter || '/',
        eigen: !su && l.path.toUpperCase() !== 'INBOX',
        hatUnterordner: liste.some(k => k.parentPath === l.path && !k.flags.has('\\NonExistent')),
      }
    })
  // Nur der erste Ordner je Spezialfunktion bekommt den lokalisierten Namen
  const gesehen = new Set<string>()
  for (const o of ordner) {
    if (!o.specialUse) continue
    if (gesehen.has(o.specialUse)) { o.specialUse = null; o.eigen = true; o.name = o.path.split(o.trenner).pop() ?? o.path }
    else gesehen.add(o.specialUse)
  }
  // Baum aufbauen
  const kinderVon = new Map<string | null, OrdnerInfo[]>()
  const pfade = new Set(ordner.map(o => o.path))
  for (const o of ordner) {
    const key = o.eltern && pfade.has(o.eltern) ? o.eltern : null
    if (!kinderVon.has(key)) kinderVon.set(key, [])
    kinderVon.get(key)!.push(o)
  }
  const oben = (a: OrdnerInfo, b: OrdnerInfo) => {
    const ai = a.specialUse ? SPECIAL_REIHENFOLGE.indexOf(a.specialUse) : -1
    const bi = b.specialUse ? SPECIAL_REIHENFOLGE.indexOf(b.specialUse) : -1
    if (ai !== -1 && bi !== -1) return ai - bi
    if (ai !== -1) return -1
    if (bi !== -1) return 1
    return a.name.localeCompare(b.name, 'de')
  }
  const aus: OrdnerInfo[] = []
  const besucht = new Set<string>()
  const gehe = (eltern: string | null, ebene: number) => {
    const kinder = [...(kinderVon.get(eltern) ?? [])].sort(eltern === null ? oben : (a, b) => a.name.localeCompare(b.name, 'de'))
    for (const k of kinder) {
      if (besucht.has(k.path)) continue
      besucht.add(k.path)
      aus.push({ ...k, ebene, eltern: eltern })
      if (ebene < 8) gehe(k.path, ebene + 1)
    }
  }
  gehe(null, 0)
  for (const o of ordner) if (!besucht.has(o.path)) aus.push({ ...o, ebene: 0, eltern: null })
  return aus
}

// ── Ordner verwalten ─────────────────────────────────────────────────────────

/** Ordnernamen prüfen – gibt eine Fehlermeldung oder null zurück */
export function ordnerNameFehler(name: string, trenner: string): string | null {
  const n = name.trim()
  if (!n) return 'Bitte einen Ordnernamen eingeben.'
  if (n.length > 80) return 'Der Ordnername ist zu lang (höchstens 80 Zeichen).'
  if (trenner && n.includes(trenner)) return `Der Ordnername darf kein „${trenner}“ enthalten.`
  if (/[*%\\"\x00-\x1f]/.test(n)) return 'Der Ordnername enthält unzulässige Zeichen (* % \\ " oder Steuerzeichen).'
  if (n.toUpperCase() === 'INBOX') return 'Dieser Name ist reserviert.'
  return null
}

async function ordnerEintrag(client: ImapFlow, path: string): Promise<ListResponse | null> {
  const liste = await client.list()
  return liste.find(l => l.path === path) ?? null
}

async function trennerDesServers(client: ImapFlow): Promise<string> {
  const ns = namensraum(client)
  if (ns?.delimiter) return ns.delimiter
  const liste = await client.list()
  return liste.find(l => l.delimiter)?.delimiter ?? '/'
}

/** Neuen Ordner anlegen – auf oberster Ebene oder unter einem bestehenden Ordner */
export async function ordnerAnlegen(client: ImapFlow, name: string, eltern: string | null): Promise<string> {
  let pfad: string
  if (eltern) {
    const e = await ordnerEintrag(client, eltern)
    if (!e) throw new Error('Der übergeordnete Ordner wurde nicht gefunden.')
    const t = e.delimiter || await trennerDesServers(client)
    const f = ordnerNameFehler(name, t); if (f) throw new Error(f)
    pfad = `${e.path}${t}${name.trim()}`
  } else {
    const t = await trennerDesServers(client)
    const f = ordnerNameFehler(name, t); if (f) throw new Error(f)
    pfad = name.trim()   // imapflow ergänzt das Namensraum-Präfix (z. B. „INBOX.“)
  }
  const r = await client.mailboxCreate(pfad)
  if (r && !r.created) throw new Error('Ein Ordner mit diesem Namen existiert bereits.')
  try { await client.mailboxSubscribe(r?.path ?? pfad) } catch { /* Abo ist optional */ }
  return r?.path ?? pfad
}

/** Eigenen Ordner umbenennen (bleibt an seiner Stelle im Baum) */
export async function ordnerUmbenennen(client: ImapFlow, path: string, neuerName: string): Promise<string> {
  const e = await ordnerEintrag(client, path)
  if (!e) throw new Error('Der Ordner wurde nicht gefunden.')
  if (path.toUpperCase() === 'INBOX' || specialUseAusName(e)) throw new Error('Standardordner können nicht umbenannt werden.')
  const t = e.delimiter || await trennerDesServers(client)
  const f = ordnerNameFehler(neuerName, t); if (f) throw new Error(f)
  const neu = e.parentPath ? `${e.parentPath}${t}${neuerName.trim()}` : neuerName.trim()
  if (neu === path) return path
  const r = await client.mailboxRename(path, neu)
  return r?.newPath ?? neu
}

/**
 * Eigenen Ordner löschen. Enthaltene Nachrichten wandern vorher in den
 * Papierkorb (wie in Outlook), damit nichts unbemerkt verloren geht.
 * Ordner mit Unterordnern werden abgelehnt.
 */
export async function ordnerLoeschen(client: ImapFlow, path: string): Promise<{ verschoben: number }> {
  const liste = await client.list()
  const e = liste.find(l => l.path === path)
  if (!e) throw new Error('Der Ordner wurde nicht gefunden.')
  if (path.toUpperCase() === 'INBOX' || specialUseAusName(e)) throw new Error('Standardordner können nicht gelöscht werden.')
  if (liste.some(l => l.parentPath === path)) throw new Error('Der Ordner enthält Unterordner – bitte zuerst diese löschen oder verschieben.')
  let verschoben = 0
  const trash = liste.find(l => specialUseAusName(l) === '\\Trash' && !l.flags.has('\\Noselect'))?.path ?? null
  const lock = await client.getMailboxLock(path)
  try {
    const anzahl = client.mailbox ? client.mailbox.exists : 0
    if (anzahl > 0) {
      if (!trash) throw new Error('Der Ordner enthält Nachrichten und es gibt keinen Papierkorb – bitte die Nachrichten zuerst verschieben.')
      const r = await client.messageMove('1:*', trash)
      if (!r) throw new Error('Die Nachrichten konnten nicht in den Papierkorb verschoben werden.')
      verschoben = anzahl
    }
  } finally { lock.release() }
  try { await client.mailboxUnsubscribe(path) } catch { /* optional */ }
  await client.mailboxDelete(path)
  return { verschoben }
}

/** Pfad eines Spezialordners (z.B. '\\Trash') ermitteln – null wenn nicht vorhanden */
export async function findeSpezialOrdner(client: ImapFlow, specialUse: string): Promise<string | null> {
  const liste = await client.list()
  const treffer = liste.find(l => specialUseAusName(l) === specialUse && !l.flags.has('\\Noselect'))
  return treffer?.path ?? null
}

// ── Nachrichtenliste ─────────────────────────────────────────────────────────

function isoDatum(d: Date | string | undefined): string {
  const dt = d ? new Date(d) : new Date(0)
  return Number.isNaN(dt.getTime()) ? new Date(0).toISOString() : dt.toISOString()
}

function adresse(a: MessageAddressObject[] | undefined): string {
  return (a ?? []).map(x => x.address ?? '').filter(Boolean).join(', ')
}

function hatAnhang(msg: FetchMessageObject): boolean {
  const bs = msg.bodyStructure
  if (!bs) return false
  const stack = [bs]
  while (stack.length) {
    const n = stack.pop()!
    if (n.disposition && n.disposition.toLowerCase() === 'attachment') return true
    if (n.childNodes) stack.push(...n.childNodes)
  }
  return false
}

/** Seite einer Mailbox laden – neueste zuerst */
export async function ladeNachrichtenListe(
  client: ImapFlow, folder: string, page: number, pageSize: number,
): Promise<{ total: number; messages: NachrichtKurz[] }> {
  const lock = await client.getMailboxLock(folder)
  try {
    const mailbox = client.mailbox
    const total = mailbox ? mailbox.exists : 0
    if (total === 0) return { total: 0, messages: [] }
    const ende  = total - page * pageSize
    if (ende < 1) return { total, messages: [] }
    const start = Math.max(1, ende - pageSize + 1)
    const rows = await client.fetchAll(`${start}:${ende}`, { uid: true, envelope: true, flags: true, size: true, bodyStructure: true })
    const messages: NachrichtKurz[] = rows.map(m => ({
      uid: m.uid,
      betreff: m.envelope?.subject?.trim() || '(kein Betreff)',
      von: m.envelope?.from?.[0]?.address ?? '',
      vonName: m.envelope?.from?.[0]?.name ?? '',
      an: adresse(m.envelope?.to),
      datum: isoDatum(m.envelope?.date ?? m.internalDate),
      gelesen: m.flags?.has('\\Seen') ?? false,
      beantwortet: m.flags?.has('\\Answered') ?? false,
      hatAnhang: hatAnhang(m),
      groesse: m.size ?? null,
    }))
    messages.sort((a, b) => b.uid - a.uid)
    return { total, messages }
  } finally {
    lock.release()
  }
}

// ── Einzelne Nachricht ───────────────────────────────────────────────────────

function addrText(a: AddressObject | AddressObject[] | undefined): string {
  if (!a) return ''
  const list = Array.isArray(a) ? a : [a]
  return list.map(x => x.text).filter(Boolean).join(', ')
}

function ersteAdresse(a: AddressObject | AddressObject[] | undefined): { address: string; name: string } {
  if (!a) return { address: '', name: '' }
  const list = Array.isArray(a) ? a : [a]
  const v = list[0]?.value?.[0]
  return { address: v?.address ?? '', name: v?.name ?? '' }
}

/** Nur Adressen (ohne Namen) einer Adress-Liste */
export function nurAdressen(a: AddressObject | AddressObject[] | undefined): string[] {
  if (!a) return []
  const list = Array.isArray(a) ? a : [a]
  return list.flatMap(x => x.value.map(v => v.address ?? '').filter(Boolean))
}

/** Rohquelle laden und mit mailparser parsen. Gibt null zurück, wenn UID nicht existiert. */
export async function ladeQuelle(
  client: ImapFlow, folder: string, uid: number,
): Promise<{ parsed: ParsedMail; flags: Set<string> } | null> {
  const lock = await client.getMailboxLock(folder)
  try {
    const msg = await client.fetchOne(String(uid), { uid: true, source: true, flags: true }, { uid: true })
    if (!msg || !msg.source) return null
    const parsed = await simpleParser(msg.source)
    return { parsed, flags: msg.flags ?? new Set<string>() }
  } finally {
    lock.release()
  }
}

/** Vollständige Nachricht laden (parsen, HTML sanitisieren) */
export async function ladeNachricht(
  client: ImapFlow, folder: string, uid: number,
): Promise<Omit<NachrichtDetail, 'kontaktInfo' | 'crmAktivitaetId'> | null> {
  const q = await ladeQuelle(client, folder, uid)
  if (!q) return null
  return parsedZuDetail(q.parsed, q.flags, folder, uid)
}

export function parsedZuDetail(
  parsed: ParsedMail, flags: Set<string>, folder: string, uid: number,
): Omit<NachrichtDetail, 'kontaktInfo' | 'crmAktivitaetId'> {
  const von = ersteAdresse(parsed.from)
  const html = parsed.html ? sanitizeHtml(parsed.html) : null
  const text = (parsed.text && parsed.text.trim()) ? parsed.text : (parsed.html ? htmlZuText(parsed.html) : '')
  const refs = parsed.references ? (Array.isArray(parsed.references) ? parsed.references : [parsed.references]) : []
  const anhaenge: AnhangInfo[] = parsed.attachments
    .map((a, index) => ({ a, index }))
    .filter(({ a }) => !a.related || a.contentDisposition === 'attachment')
    .map(({ a, index }) => ({
      index,
      dateiname: a.filename ?? `anhang-${index + 1}`,
      contentType: a.contentType ?? 'application/octet-stream',
      groesse: a.size ?? a.content?.length ?? 0,
    }))
  return {
    uid,
    folder,
    betreff: parsed.subject?.trim() || '(kein Betreff)',
    von: von.address,
    vonName: von.name,
    an: addrText(parsed.to),
    cc: addrText(parsed.cc),
    replyTo: addrText(parsed.replyTo),
    datum: isoDatum(parsed.date),
    gelesen: flags.has('\\Seen'),
    messageId: parsed.messageId ?? null,
    inReplyTo: parsed.inReplyTo ?? null,
    references: refs,
    text,
    html,
    anhaenge,
  }
}

// ── Aktionen ─────────────────────────────────────────────────────────────────

type Uids = number | number[]

/** uid oder uids aus einem Request-Body lesen (Mehrfachauswahl, höchstens 500 je Aufruf) */
export function uidsAus(body: { uid?: unknown; uids?: unknown }): number[] {
  const roh: unknown[] = Array.isArray(body.uids) ? body.uids : body.uid != null ? [body.uid] : []
  return [...new Set(roh.map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 500)
}
const uidListe = (u: Uids): number[] => (Array.isArray(u) ? u : [u]).filter(x => Number.isInteger(x) && x > 0)

export async function setzeGelesen(client: ImapFlow, folder: string, uid: Uids, gelesen: boolean): Promise<void> {
  const uids = uidListe(uid); if (!uids.length) return
  const lock = await client.getMailboxLock(folder)
  try {
    if (gelesen) await client.messageFlagsAdd(uids, ['\\Seen'], { uid: true })
    else await client.messageFlagsRemove(uids, ['\\Seen'], { uid: true })
  } finally { lock.release() }
}

export async function setzeBeantwortet(client: ImapFlow, folder: string, uid: number): Promise<void> {
  const lock = await client.getMailboxLock(folder)
  try { await client.messageFlagsAdd(String(uid), ['\\Answered'], { uid: true }) }
  finally { lock.release() }
}

export async function verschiebeNachricht(client: ImapFlow, folder: string, uid: Uids, ziel: string): Promise<void> {
  const uids = uidListe(uid); if (!uids.length) return
  const lock = await client.getMailboxLock(folder)
  try {
    const r = await client.messageMove(uids, ziel, { uid: true })
    if (!r) throw new Error('Der Server hat das Verschieben abgelehnt.')
  } finally { lock.release() }
}

/** In den Papierkorb verschieben; im Papierkorb selbst endgültig löschen */
export async function loescheNachricht(client: ImapFlow, folder: string, uid: Uids): Promise<'papierkorb' | 'endgueltig'> {
  const uids = uidListe(uid)
  const trash = await findeSpezialOrdner(client, '\\Trash')
  if (trash && trash !== folder) {
    await verschiebeNachricht(client, folder, uids, trash)
    return 'papierkorb'
  }
  if (!uids.length) return 'endgueltig'
  const lock = await client.getMailboxLock(folder)
  try {
    const r = await client.messageDelete(uids, { uid: true })
    if (!r) throw new Error('Der Server hat das Löschen abgelehnt.')
    return 'endgueltig'
  } finally { lock.release() }
}

/** Gesendete Nachricht im „Gesendet"-Ordner ablegen (best effort) */
export async function inGesendetAblegen(client: ImapFlow, raw: Buffer): Promise<boolean> {
  const sent = await findeSpezialOrdner(client, '\\Sent')
  if (!sent) return false
  const r = await client.append(sent, raw, ['\\Seen'], new Date())
  return !!r
}
