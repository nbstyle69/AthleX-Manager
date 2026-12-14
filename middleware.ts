import { NextResponse, type NextRequest } from 'next/server';
import { safeReturnPath } from '@/lib/auth/safeNext';

/** Anciennes pages de connexion (#483) : redirection permanente vers /login, requête gardée. */
const OLD_LOGIN_PAGES = new Set(['/login/athlete', '/login/box']);

function isTokenValid(token: string): boolean {
  try {
    const part = token.split('.')[1];
    if (!part) return false;
    // base64url → base64
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(
      part.length + (4 - (part.length % 4)) % 4, '='
    );
    const payload = JSON.parse(atob(base64));
    return typeof payload.exp === 'number' && payload.exp > Date.now() / 1000;
  } catch {
    return false;
  }
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (OLD_LOGIN_PAGES.has(pathname)) {
    return NextResponse.redirect(new URL(`/login${search}`, request.url), 308);
  }

  if (pathname.startsWith('/api/') || pathname.startsWith('/auth/confirm') || pathname === '/auth/invitation-gerant' || pathname === '/auth/destination' || pathname.startsWith('/landing') || pathname === '/athletes' || pathname === '/coachs' || pathname.startsWith('/signup') || pathname.startsWith('/reset-password') || pathname.startsWith('/update-password') || pathname.startsWith('/email-confirme') || pathname.startsWith('/rejoindre/') || pathname.startsWith('/classement') || pathname.startsWith('/privacy') || pathname === '/box' || pathname.startsWith('/box/') || pathname.startsWith('/pricing') || pathname.startsWith('/.well-known')) {
    return NextResponse.next();
  }

  const accessToken = request.cookies.get('sb-access-token')?.value;
  const tokenOk = accessToken ? isTokenValid(accessToken) : false;

  // Always allow /login (and its athlete/box sub-routes) to render — never
  // redirect from them in middleware (prevents loop when token looks valid
  // locally but is revoked on Supabase)
  if (pathname === '/login' || pathname.startsWith('/login/')) {
    const res = NextResponse.next();
    if (!tokenOk && accessToken) {
      res.cookies.delete('sb-access-token');
      res.cookies.delete('sb-refresh-token');
    }
    return res;
  }

  if (!tokenOk) {
    // Unauthenticated visitors landing on the root see the public landing page.
    // Everything else stays gated behind /login, qui ramène à la page demandée
    // (filtrée : seul un chemin de ce site est transmis).
    const target = new URL(pathname === '/' ? '/landing' : '/login', request.url);
    if (pathname !== '/') {
      const next = safeReturnPath(`${pathname}${search}`, request.nextUrl.origin);
      if (next) target.searchParams.set('next', next);
    }
    const res = NextResponse.redirect(target);
    res.cookies.delete('sb-access-token');
    res.cookies.delete('sb-refresh-token');
    return res;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|fonts/|\\.well-known|.*\\.(?:svg|png|jpg|jpeg|gif|webp|json)$).*)'],
};
