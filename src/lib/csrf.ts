import { NextResponse } from "next/server";
import { createErrorResponse } from "@/lib/validation";

function readCookieValue(cookieHeader: string, cookieName: string): string | null {
    const match = cookieHeader
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${cookieName}=`));
    return match ? match.slice(cookieName.length + 1) : null;
}

/**
 * Validates request Origin / Referer (and optional double-submit CSRF token)
 * for state-changing mutation routes.
 *
 * In production, mutations with neither Origin nor Referer are rejected.
 */
export function validateMutationOrigin(req: Request): NextResponse | null {
    const method = req.method.toUpperCase();
    if (method !== "POST" && method !== "PUT" && method !== "PATCH" && method !== "DELETE") {
        return null;
    }

    const origin = req.headers.get("origin");
    const referer = req.headers.get("referer");
    const host = req.headers.get("host");

    const appUrl = process.env.NEXTAUTH_URL || process.env.APP_URL;
    const allowedHosts = new Set<string>();

    if (host) {
        allowedHosts.add(host.toLowerCase());
    }

    if (appUrl) {
        try {
            const parsed = new URL(appUrl);
            allowedHosts.add(parsed.host.toLowerCase());
        } catch {}
    }

    // In development and test environments, allow local dev servers
    if (process.env.NODE_ENV !== "production") {
        allowedHosts.add("localhost:3000");
        allowedHosts.add("127.0.0.1:3000");
        allowedHosts.add("localhost");
        allowedHosts.add("127.0.0.1");
    }

    if (origin) {
        try {
            const parsedOrigin = new URL(origin);
            if (!allowedHosts.has(parsedOrigin.host.toLowerCase())) {
                return createErrorResponse(
                    "CSRF_REJECTED",
                    `Cross-origin mutation rejected from origin ${origin}`,
                    403
                );
            }
        } catch {
            return createErrorResponse("CSRF_REJECTED", "Invalid request origin header", 403);
        }
    } else if (referer) {
        try {
            const parsedReferer = new URL(referer);
            if (!allowedHosts.has(parsedReferer.host.toLowerCase())) {
                return createErrorResponse(
                    "CSRF_REJECTED",
                    `Cross-origin mutation rejected from referer ${referer}`,
                    403
                );
            }
        } catch {
            return createErrorResponse("CSRF_REJECTED", "Invalid request referer header", 403);
        }
    } else if (process.env.NODE_ENV === "production") {
        // Reject header-less mutations in production to prevent CSRF via header-stripping proxies/webviews
        return createErrorResponse(
            "CSRF_REJECTED",
            "Missing Origin or Referer header on state-changing request",
            403
        );
    }

    // Defence in depth: if a double-submit CSRF cookie is present, require matching header
    const cookieHeader = req.headers.get("cookie") || "";
    const csrfCookie = readCookieValue(cookieHeader, "ocms-csrf-token");
    if (csrfCookie) {
        const csrfHeader = req.headers.get("x-csrf-token");
        if (!csrfHeader || csrfHeader !== csrfCookie) {
            return createErrorResponse("CSRF_REJECTED", "Invalid CSRF token", 403);
        }
    }

    return null;
}
