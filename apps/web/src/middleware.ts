import { NextResponse, type NextRequest } from "next/server";

const PROTECTED_PREFIXES = ["/w/", "/onboarding"];

export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const hasAccessCookie = Boolean(request.cookies.get("tandem_access")?.value);

  const isProtected =
    pathname === "/w" || PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix));

  if (isProtected && !hasAccessCookie) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/w", "/w/:path*", "/onboarding"],
};
