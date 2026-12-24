import { NextResponse, type NextRequest } from "next/server";

// Fast redirect for signed-out visitors. Real session validation and authorisation
// happen on the server for every page, action and API route.
const PUBLIC = ["/login", "/api/", "/_next/", "/sw.js", "/manifest.webmanifest", "/favicon.ico", "/icon.svg"];

export function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p))) return NextResponse.next();
  const hasSession = req.cookies.has("qc_session") || req.cookies.has("__Host-qc_session");
  if (!hasSession) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.search = pathname !== "/" ? `?next=${encodeURIComponent(pathname)}` : "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|.*\\.(?:png|svg|ico|webmanifest|js)$).*)"] };
