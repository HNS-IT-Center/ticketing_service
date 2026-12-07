import { NextRequest, NextResponse } from "next/server";
import { decrypt } from "@/lib/session-token";
import { canEnter, dashboardPathForRoleName, isPublicTicketPath } from "@/lib/routes";
import { isVendorEvidencePath } from "@/lib/rma/vendor-send";

function getBaseUrl(request: NextRequest) {
  const host = request.headers.get("x-forwarded-host") || request.headers.get("host");
  if (host) {
    const protocol = request.headers.get("x-forwarded-proto") || (host.includes("localhost") ? "http" : "https");
    return `${protocol}://${host}`;
  }
  return process.env.NEXT_PUBLIC_APP_URL || request.url;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const baseUrl = getBaseUrl(request);

  // The customer-facing tracking page, and the page a denied role lands on.
  //
  // `isPublicTicketPath` matches an ISO date plus one token segment. The guard
  // here used to test `startsWith("/ticket")` against a route that has never
  // existed, while the real page lives at /{date}/{token} — so every customer
  // who followed the link in their WhatsApp message was sent to /login. The
  // `PUBLIC_ROUTES` constant that was meant to drive this was declared and
  // never read.
  //
  // Plus a vendor's evidence link for a warranty claim, /v/[code] and its
  // downloads — sent by the RMA desk to someone with no account here.
  if (isPublicTicketPath(pathname) || isVendorEvidencePath(pathname) || pathname.startsWith("/unauthorized")) {
    return NextResponse.next();
  }

  // HNS SSO: sign-in, callback, the error page, and the back-channel logout
  // SSO's server calls with no cookie at all — its JWT is what authenticates
  // it. Plus the route that clears a session which no longer holds.
  if (pathname.startsWith("/auth/sso/") || pathname === "/auth/session-ended") {
    return NextResponse.next();
  }

  // Redirect authenticated users away from login/register
  if (pathname.startsWith("/login") || pathname.startsWith("/register")) {
    const sessionCookie = request.cookies.get("session")?.value;
    const session = await decrypt(sessionCookie);
    if (session) {
      return NextResponse.redirect(
        new URL(dashboardPathForRoleName(session.role), baseUrl)
      );
    }
    return NextResponse.next();
  }

  // Allow API routes
  if (pathname.startsWith("/api")) {
    return NextResponse.next();
  }

  // Protect all other routes
  const sessionCookie = request.cookies.get("session")?.value;
  const session = await decrypt(sessionCookie);

  if (!session) {
    // A server action sent after the login ran out (the cookie lives one
    // shift). Redirected here, the browser got the login page's HTML where it
    // expected the action's answer, and the technician read "Pengiriman
    // gagal, kemungkinan koneksi terputus" — blaming the signal (2026-11-07).
    // Let it through: every action checks its own session and sends the
    // browser to "Sesi Anda telah berakhir. Silakan masuk lagi." This guards
    // nothing away — an action posted to /login or /api never passed here.
    if (request.headers.has("next-action")) {
      return NextResponse.next();
    }
    // A cookie that is there but no longer opens: say why on the login page
    // (the route clears it, so this cannot loop).
    if (sessionCookie) {
      return NextResponse.redirect(new URL("/auth/session-ended", baseUrl));
    }
    return NextResponse.redirect(new URL("/login", baseUrl));
  }

  // Role-based access. Portal ownership and the role → dashboard mapping both
  // come from lib/routes.ts, so a redirect can never target a route the same
  // role would be bounced out of again.
  if (!canEnter(pathname, session.role)) {
    return NextResponse.redirect(
      new URL(dashboardPathForRoleName(session.role), baseUrl)
    );
  }

  return NextResponse.next();
}

export const config = {
  // `uploads/` is excluded for the local storage driver (STORAGE_DRIVER=local),
  // which serves files from public/uploads. Without it the auth guard redirects
  // them to /login, breaking proof media on the public tracking page, which has
  // no session by design. Inert in production: R2 returns absolute URLs on
  // another host, so /uploads is never requested there.
  //
  // Static files from public/ and the app icons are excluded too. Only
  // favicon.ico was, so for anyone not signed in every other image was
  // redirected to /login — which is why the logo on the login page itself has
  // shown as a broken image, and why the brand icons and manifest would have
  // failed the same way.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|public/|uploads/|_vercel|script\\.js|.*\\.(?:png|jpe?g|gif|svg|ico|webp|webmanifest)$).*)",
  ],
};
