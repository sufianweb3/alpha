import { NextResponse, type NextRequest } from "next/server";

const DEVICE_COOKIE = "ah_device";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Next.js 16 proxy (formerly middleware). Mints an anonymous device id cookie for page
 * requests so personal views (watchlist, paper books, alerts) can be rendered server-side.
 * API routes mint the same cookie themselves if absent. No personal data is ever placed in
 * the cookie beyond this random UUID.
 */
export function proxy(request: NextRequest) {
  const existing = request.cookies.get(DEVICE_COOKIE)?.value;
  if (existing && UUID_RE.test(existing)) return NextResponse.next();
  const id = crypto.randomUUID();
  const res = NextResponse.next();
  res.cookies.set({
    name: DEVICE_COOKIE,
    value: id,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 365,
  });
  return res;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
