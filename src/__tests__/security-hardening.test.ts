import { encryptToken } from "@/lib/crypto";
import { validateMutationOrigin } from "@/lib/csrf";
import { extractFallbackSchemaFields } from "@/lib/scraper";
import { sanitizeCssUrlValue } from "@/lib/validation";
import { getRequestId } from "@/lib/logger";

describe("Security Hardening Regression Suite", () => {
    const originalEnv = process.env;

    beforeEach(() => {
        process.env = { ...originalEnv };
    });

    afterEach(() => {
        process.env = originalEnv;
    });

    describe("Crypto fail-closed in production (even on Vercel)", () => {
        it("throws when ENCRYPTION_KEY and AUTH_SECRET are missing in production with VERCEL=1", () => {
            Object.defineProperty(process.env, "NODE_ENV", { value: "production", configurable: true });
            process.env.VERCEL = "1";
            process.env.VERCEL_GIT_COMMIT_SHA = "abc123publicsha";
            delete process.env.ENCRYPTION_KEY;
            delete process.env.AUTH_SECRET;
            delete process.env.NEXTAUTH_SECRET;

            expect(() => encryptToken("gho_secret_token")).toThrow(/ENCRYPTION_KEY or AUTH_SECRET must be configured/i);
        });
    });

    describe("CSRF origin and double-submit protection", () => {
        it("rejects header-less mutations in production", () => {
            Object.defineProperty(process.env, "NODE_ENV", { value: "production", configurable: true });
            const req = new Request("https://ocms.example.com/api/projects", {
                method: "POST",
                headers: { host: "ocms.example.com" },
            });
            const res = validateMutationOrigin(req);
            expect(res).not.toBeNull();
            expect(res?.status).toBe(403);
        });

        it("rejects forged cross-origin mutations", () => {
            const req = new Request("http://localhost:3000/api/projects", {
                method: "POST",
                headers: {
                    host: "localhost:3000",
                    origin: "https://evil.attacker.test",
                },
            });
            const res = validateMutationOrigin(req);
            expect(res).not.toBeNull();
            expect(res?.status).toBe(403);
        });

        it("enforces double-submit CSRF cookie when present", () => {
            const req = new Request("http://localhost:3000/api/projects", {
                method: "POST",
                headers: {
                    host: "localhost:3000",
                    origin: "http://localhost:3000",
                    cookie: "ocms-csrf-token=expected-token-123",
                    "x-csrf-token": "wrong-token",
                },
            });
            const res = validateMutationOrigin(req);
            expect(res).not.toBeNull();
            expect(res?.status).toBe(403);
        });
    });

    describe("CSS URL sanitization against javascript:/vbscript:/data:text/html", () => {
        it("neutralizes dangerous URI schemes", () => {
            expect(sanitizeCssUrlValue("javascript:alert(1)")).toBe("about:blank");
            expect(sanitizeCssUrlValue("vbscript:msgbox(1)")).toBe("about:blank");
            expect(sanitizeCssUrlValue("data:text/html,<script>alert(1)</script>")).toBe("about:blank");
        });
    });

    describe("Stable selector-derived field IDs across text changes", () => {
        it("produces identical field IDs when element text changes", () => {
            const htmlV1 = `<html><body><h1 id="hero-heading">Original Headline</h1></body></html>`;
            const htmlV2 = `<html><body><h1 id="hero-heading">Completely Different Headline Copy</h1></body></html>`;

            const fieldsV1 = extractFallbackSchemaFields(htmlV1);
            const fieldsV2 = extractFallbackSchemaFields(htmlV2);

            const h1V1 = fieldsV1.find((f) => f.originalHtmlTag === "h1");
            const h1V2 = fieldsV2.find((f) => f.originalHtmlTag === "h1");

            expect(h1V1).toBeDefined();
            expect(h1V2).toBeDefined();
            expect(h1V1?.id).toBe(h1V2?.id);
        });

        it("respects explicit data-ocms-field attribute as field ID", () => {
            const html = `<html><body><h1 data-ocms-field="custom-hero-id">Headline</h1></body></html>`;
            const fields = extractFallbackSchemaFields(html);
            expect(fields.some((f) => f.id === "custom-hero-id")).toBe(true);
        });
    });

    describe("Request ID helper", () => {
        it("preserves inbound x-request-id or generates a UUID", () => {
            const headers = new Headers({ "x-request-id": "trace-abc-999" });
            expect(getRequestId(headers)).toBe("trace-abc-999");
            expect(getRequestId()).toMatch(/^[0-9a-f-]{36}$/i);
        });
    });
});
