import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * Request tracing middleware.
 *
 * Referer-based proxy rewriting has been removed because Referer headers are
 * optional and spoofable; proxied asset URLs are explicitly rewritten during
 * HTML/CSS rewriting in `src/lib/proxy/`.
 */
export function middleware(request: NextRequest) {
    const requestId = request.headers.get("x-request-id") || crypto.randomUUID();
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-request-id", requestId);

    const response = NextResponse.next({
        request: {
            headers: requestHeaders,
        },
    });
    response.headers.set("x-request-id", requestId);
    return response;
}

export const config = {
    matcher: [
        "/((?!_next/static|_next/image|_next/webpack-hmr|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
    ],
};
