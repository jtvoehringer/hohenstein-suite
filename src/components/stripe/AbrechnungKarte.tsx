// Karte „Abrechnung“ auf der Firmen-Detailseite (KAN-448) – Server-Komponente, per Suspense gestreamt.
// Paket und Abo-Status aus dem verknüpften software:112-Mandanten, Rechnungen live aus Stripe.
import { CreditCard } from 'lucide-react'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { getCurrentMembership } from '@/lib/auth/roles'
import { kundenAbrechnung, type StripeRechnung } from '@/lib/stripe/bericht'
import { s112Admin, s112Konfiguriert } from '@/lib/s112/admin'
import { fmtDatum, fmtEuroMitZeichen } from '@/lib/format'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>

const STATUS: Record<StripeRechnung['status'], { label: string; cls: string }> = {
  bezahlt:        { label: 'Bezahlt',        cls: 'bg-hs-ok-bg text-hs-ok-fg' },
  erstattet:      { label: 'Erstattet',      cls: 'bg-hs-bg text-hs-text-2 border border-hs-line' },
  teilerstattet:  { label: 'Teilerstattet',  cls: 'bg-hs-warn-bg text-hs-warn-fg' },
  offen:          { label: 'Offen',          cls: 'bg-hs-blue-50 text-hs-blue-700' },
  ueberfaellig:   { label: 'Zahlung offen',  cls: 'bg-hs-warn-bg text-hs-warn-fg' },
  entwurf:        { label: 'Entwurf',        cls: 'bg-hs-bg text-hs-text-2 border border-hs-line' },
  storniert:      { label: 'Storniert',      cls: 'bg-hs-bg text-hs-text-2 border border-hs-line' },
  uneinbringlich: { label: 'Uneinbringlich', cls: 'bg-hs-err-bg text-hs-err-fg' },
}
const ABO: Record<string, string> = {
  active: 'Aktiv', trialing: 'Testphase', past_due: 'Zahlung offen', unpaid: 'Unbezahlt', canceled: 'Gekündigt', paused: 'Pausiert',
  incomplete: 'Zahlung ausstehend', incomplete_expired: 'Abgelaufen',
}
const PAKET: Record<string, string> = { basis: 'Basis', standard: 'Standard', premium: 'Premium' }

function Rahmen({ children, rechts }: { children: React.ReactNode; rechts?: React.ReactNode }) {
  return (
    <div className="bg-white rounded-xl border border-hs-line p-4 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-hs-text inline-flex items-center gap-1.5">
          <CreditCard size={15} strokeWidth={1.75} className="text-hs-tertiary" /> Abrechnung
        </h3>
        {rechts}
      </div>
      {children}
    </div>
  )
}

export default async function AbrechnungKarte({ firmaId }: { firmaId: string }) {
  const membership = await getCurrentMembership()
  if (!membership) return null
  const supabase = await createSupabaseServerClient()
  const { data: firma, error } = await (supabase.from('firmen') as R)
    .select('stripe_customer_id, s112_tenant_id').eq('id', firmaId).eq('tenant_id', membership.tenantId).maybeSingle()
  if (error || !firma) return null
  const kundeId = (firma as R).stripe_customer_id as string | null
  const s112TenantId = (firma as R).s112_tenant_id as string | null
  // Ohne Stripe-Kunde und ohne software:112-Mandant gibt es nichts abzurechnen – Karte nicht zeigen

  let paket: string | null = null
  let aboStatus: string | null = null
  if (s112TenantId && s112Konfiguriert()) {
    try {
      const { data } = await (s112Admin().from('tenants') as R).select('stripe_plan, stripe_status').eq('id', s112TenantId).maybeSingle()
      paket = PAKET[String((data as R | null)?.stripe_plan ?? '')] ?? ((data as R | null)?.stripe_plan as string | null) ?? null
      aboStatus = ((data as R | null)?.stripe_status as string | null) ?? null
    } catch { /* Anzeige bleibt ohne Paket */ }
  }

  // Alle Stripe-Kunden der Firma: der an der Firma gespeicherte und weitere aus zugeordneten Bewegungen
  const kundenIds = new Set<string>(kundeId ? [kundeId] : [])
  const { data: bewegungen } = await (supabase.from('stripe_bewegungen') as R)
    .select('stripe_customer_id').eq('tenant_id', membership.tenantId).eq('firma_id', firmaId).not('stripe_customer_id', 'is', null).limit(200)
  for (const b of (bewegungen ?? []) as R[]) kundenIds.add(String(b.stripe_customer_id))
  // Ohne Stripe-Kunde und ohne software:112-Mandant gibt es nichts abzurechnen – Karte nicht zeigen
  if (kundenIds.size === 0 && !s112TenantId) return null

  let fehler: string | null = null
  const abrechnungen: NonNullable<Awaited<ReturnType<typeof kundenAbrechnung>>>[] = []
  for (const id of [...kundenIds].slice(0, 5)) {
    try { const a = await kundenAbrechnung(id); if (a) abrechnungen.push(a) } catch (e) { fehler = e instanceof Error ? e.message : String(e) }
  }
  const abrechnung = abrechnungen.length > 0 ? {
    offenerBetrag: Math.round(abrechnungen.reduce((s, a) => s + a.offenerBetrag, 0) * 100) / 100,
    rechnungen: abrechnungen.flatMap(a => a.rechnungen).sort((a, b) => b.datum.localeCompare(a.datum)),
  } : null
  paket = paket ?? abrechnungen.find(a => a.paket)?.paket ?? null
  aboStatus = aboStatus ?? abrechnungen.find(a => a.aboStatus)?.aboStatus ?? null
  const rechnungen = (abrechnung?.rechnungen ?? []).slice(0, 6)

  return (
    <Rahmen rechts={abrechnung && abrechnung.offenerBetrag > 0
      ? <span className="pill bg-hs-warn-bg text-hs-warn-fg">{fmtEuroMitZeichen(abrechnung.offenerBetrag)} offen</span>
      : null}>
      <p className="text-[12.5px] text-hs-text-2">
        software:112{paket ? ` ${paket}` : ''}{aboStatus ? ` · ${ABO[aboStatus] ?? aboStatus}` : ' · kein Abo'}
      </p>
      {fehler && <p className="text-[12px] text-hs-err-fg">Stripe nicht erreichbar.</p>}
      {kundenIds.size === 0 && <p className="text-[12px] text-hs-tertiary">Noch kein Stripe-Kunde zugeordnet – das geschieht automatisch mit der ersten Zahlung.</p>}
      {kundenIds.size > 0 && !fehler && rechnungen.length === 0 && <p className="text-[12px] text-hs-tertiary">Noch keine Rechnungen.</p>}
      {rechnungen.length > 0 && (
        <table className="w-full text-[12.5px]">
          <tbody>
            {rechnungen.map(r => (
              <tr key={r.id} className="border-t border-hs-line first:border-t-0">
                <td className="py-1.5 pr-2 whitespace-nowrap text-hs-text-2">{fmtDatum(r.datum)}</td>
                <td className="py-1.5 pr-2">
                  {r.url
                    ? <a href={r.url} target="_blank" rel="noopener" className="text-hs-blue-700 hover:underline">{r.nummer ?? 'Rechnung'}</a>
                    : (r.nummer ?? 'Rechnung')}
                </td>
                <td className="py-1.5 pr-2 text-right whitespace-nowrap betrag">{fmtEuroMitZeichen(r.betrag)}</td>
                <td className="py-1.5 text-right"><span className={`pill ${STATUS[r.status].cls}`}
                  title={r.erstattet > 0 ? `${fmtEuroMitZeichen(r.erstattet)} erstattet` : undefined}>{STATUS[r.status].label}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Rahmen>
  )
}
