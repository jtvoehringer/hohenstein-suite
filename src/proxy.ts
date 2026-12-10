import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { alteAdresseZiel } from '@/lib/app/alteAdresse'

// Routen, die OHNE Login erreichbar sind
const PUBLIC_ROUTES = ['/login', '/auth/callback', '/auth/invite', '/auth/update-password', '/api/cron/', '/api/public/', '/api/stripe/webhook', '/installieren', '/manifest.webmanifest']

export async function proxy(request: NextRequest) {
  // Frühere Adresse der Suite → neue Hauptadresse (308, Pfad bleibt; /api ausgenommen)
  const umzug = alteAdresseZiel(
    request.headers.get('x-forwarded-host') ?? request.headers.get('host'),
    request.nextUrl.pathname,
    request.nextUrl.search,
  )
  if (umzug) return NextResponse.redirect(umzug, 308)

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet: { name: string; value: string; options?: object }[]) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options as Parameters<typeof supabaseResponse.cookies.set>[2])
          )
        },
      },
    }
  )

  // Session auffrischen – kein Code zwischen createServerClient und getUser!
  const { data: { user } } = await supabase.auth.getUser()

  const pathname = request.nextUrl.pathname
  const isPublicRoute = PUBLIC_ROUTES.some(route => pathname.startsWith(route))

  if (!user && !isPublicRoute && pathname !== '/') {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return NextResponse.redirect(url)
  }

  if (user && pathname === '/login') {
    const url = request.nextUrl.clone()
    url.pathname = '/dashboard'
    return NextResponse.redirect(url)
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon|logos/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
}
