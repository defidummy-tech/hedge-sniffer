import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Access gate for the portfolio routes.
 *
 * Reaching the dashboard from a phone means binding the server to the network, and
 * at that point anything else on the same Wi-Fi can read a complete net worth and
 * every wallet address. On a home network that is probably fine; on café or office
 * Wi-Fi it is a real leak, and the failure is silent — you would never know someone
 * had looked.
 *
 * So: requests from localhost pass through untouched, and anything else must present
 * a token. Visit once with ?k=<token> and it is stored as an httpOnly cookie, so the
 * secret stays out of later URLs, history and screenshots.
 *
 * With PORTFOLIO_ACCESS_TOKEN unset, remote access is refused outright rather than
 * left open — an unset secret should fail closed.
 */

var PROTECTED = ["/portfolio", "/api/portfolio"];
var COOKIE = "pf_access";

function isLocal(req: NextRequest) {
  var host = (req.headers.get("host") || "").split(":")[0].toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

export function middleware(req: NextRequest) {
  var path = req.nextUrl.pathname;
  if (!PROTECTED.some(function (p) { return path === p || path.startsWith(p + "/") || path.startsWith(p + "?"); })) {
    return NextResponse.next();
  }
  if (isLocal(req)) return NextResponse.next();

  var token = process.env.PORTFOLIO_ACCESS_TOKEN;
  if (!token) {
    return new NextResponse(
      "Remote access is disabled.\n\nSet PORTFOLIO_ACCESS_TOKEN in .env.local and restart, " +
      "then open this page once with ?k=<token>.\n",
      { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } }
    );
  }

  var supplied = req.nextUrl.searchParams.get("k");
  if (supplied && supplied === token) {
    // Drop the token from the URL so it does not linger in history or a screenshot.
    var clean = req.nextUrl.clone();
    clean.searchParams.delete("k");
    var res = NextResponse.redirect(clean);
    res.cookies.set(COOKIE, token, {
      httpOnly: true, sameSite: "lax", path: "/",
      maxAge: 60 * 60 * 24 * 90,
      secure: req.nextUrl.protocol === "https:",
    });
    return res;
  }

  if (req.cookies.get(COOKIE)?.value === token) return NextResponse.next();

  return new NextResponse(
    "Not authorised.\n\nOpen this URL once with ?k=<your PORTFOLIO_ACCESS_TOKEN> to pair this device.\n",
    { status: 401, headers: { "content-type": "text/plain; charset=utf-8" } }
  );
}

export const config = {
  matcher: ["/portfolio/:path*", "/api/portfolio/:path*", "/portfolio", "/api/portfolio"],
};
