// ── Nachfassen bei Trialzugängen (server-only) ───────────────────────────────
// Account Manager für alle Selbstregistrierungen über hohenstein-partner.at ist
// fix ein Team-Mitglied (Standard: Paul Derstroff) – über Vercel-Variablen änderbar.

import type { SupabaseClient } from '@supabase/supabase-js'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>

export const TRIAL_ACCOUNT_MANAGER_EMAIL = (process.env.TRIAL_ACCOUNT_MANAGER_EMAIL ?? 'pd@hohenstein-partner.at').trim().toLowerCase()
export const TRIAL_ACCOUNT_MANAGER_NAME = (process.env.TRIAL_ACCOUNT_MANAGER_NAME ?? 'Paul Derstroff').trim()
/** So viele Tage vor Ablauf bekommt der Interessent die Erinnerungsmail */
export const TRIAL_ERINNERUNG_TAGE = Number(process.env.TRIAL_ERINNERUNG_TAGE ?? 3)

export type TrialAccountManager = { id: string; name: string; email: string; benachrichtigungEmail: boolean }

/** Team-Mitglied des Mandanten mit der Account-Manager-Adresse (null, wenn es kein solches Mitglied gibt). Braucht den Service-Role-Client. */
export async function trialAccountManager(admin: SupabaseClient, tenantId: string): Promise<TrialAccountManager | null> {
  const { data, error } = await (admin.rpc('mandant_mitglieder_mit_email', { p_tenant_id: tenantId }) as any)
  if (error) throw new Error('Team-Mitglieder konnten nicht geladen werden: ' + error.message)
  const m = ((data ?? []) as R[]).find(x => String(x.email ?? '').toLowerCase() === TRIAL_ACCOUNT_MANAGER_EMAIL)
  return m ? { id: m.user_id, name: m.name, email: m.email, benachrichtigungEmail: m.benachrichtigung_email !== false } : null
}
