/**
 * Behavioural API contract tests.
 * Executes real Next.js App Router route handlers with mocked auth & Prisma
 * and asserts HTTP status codes and response payloads.
 */

import { NextRequest } from "next/server";

jest.mock("@/auth", () => ({
    getAuthorizedUser: jest.fn(),
    auth: jest.fn().mockResolvedValue(null),
}));

jest.mock("@/lib/prisma", () => ({
    ensureDatabaseTables: jest.fn().mockResolvedValue(undefined),
    prisma: {
        $queryRaw: jest.fn().mockResolvedValue([{ 1: 1 }]),
        project: {
            findUnique: jest.fn(),
            update: jest.fn(),
            delete: jest.fn(),
        },
        account: {
            findFirst: jest.fn(),
        },
    },
}));

jest.mock("@/lib/crypto", () => ({
    decryptToken: jest.fn((v: string) => v),
    getUserGitHubAccessToken: jest.fn().mockResolvedValue(null),
}));

jest.mock("@octokit/rest", () => ({
    Octokit: jest.fn().mockImplementation(() => ({
        checks: {
            listForRef: jest.fn().mockResolvedValue({ data: { check_runs: [] } }),
        },
        repos: {
            listForAuthenticatedUser: jest.fn().mockResolvedValue({ data: [] }),
        },
    })),
}));

import { getAuthorizedUser } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getUserGitHubAccessToken } from "@/lib/crypto";
import { POST as scanPagePOST } from "@/app/api/projects/[projectId]/scan-page/route";
import { PATCH as projectPATCH } from "@/app/api/projects/[projectId]/route";
import { GET as healthGET } from "@/app/api/health/route";
import { GET as validateBuildGET } from "@/app/api/validate-build/route";
import { POST as gsdPOST } from "@/app/api/projects/[projectId]/gsd/route";
import { GET as githubReposGET } from "@/app/api/github/repos/route";

const mockGetAuthorizedUser = getAuthorizedUser as jest.Mock;
const mockPrisma = prisma as unknown as {
    $queryRaw: jest.Mock;
    project: {
        findUnique: jest.Mock;
        update: jest.Mock;
        delete: jest.Mock;
    };
};
const mockGetToken = getUserGitHubAccessToken as jest.Mock;

describe("Behavioural API contracts", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe("POST /api/projects/[projectId]/scan-page", () => {
        it("returns 401 when unauthenticated", async () => {
            mockGetAuthorizedUser.mockResolvedValue(null);
            const req = new NextRequest("http://localhost:3000/api/projects/p1/scan-page", {
                method: "POST",
                headers: { "Content-Type": "application/json", origin: "http://localhost:3000" },
                body: JSON.stringify({ url: "https://example.com", html: "<h1>Hello</h1>" }),
            });

            const res = await scanPagePOST(req, { params: { projectId: "p1" } });
            expect(res.status).toBe(401);
        });

        it("returns 200 with schemaRevision when scanning inline HTML", async () => {
            mockGetAuthorizedUser.mockResolvedValue("user-1");
            mockPrisma.project.findUnique.mockResolvedValue({
                id: "p1",
                userId: "user-1",
                name: "Demo",
                sourceUrl: "https://example.com",
                generatedSchema: [],
                schemaRevision: 2,
            });
            mockPrisma.project.update.mockResolvedValue({
                id: "p1",
                schemaRevision: 3,
                generatedSchema: [],
            });

            const req = new NextRequest("http://localhost:3000/api/projects/p1/scan-page", {
                method: "POST",
                headers: { "Content-Type": "application/json", origin: "http://localhost:3000" },
                body: JSON.stringify({
                    url: "https://example.com",
                    html: "<html><body><h1 id='hero'>Hello World</h1><p>Editable paragraph copy here.</p></body></html>",
                }),
            });

            const res = await scanPagePOST(req, { params: { projectId: "p1" } });
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.success).toBe(true);
            expect(typeof body.schemaRevision).toBe("number");
            expect(body.schemaRevision).toBe(3);
            expect(Array.isArray(body.schema)).toBe(true);
        });
    });

    describe("PATCH /api/projects/[projectId]", () => {
        it("rejects non-object JSON bodies with 400", async () => {
            mockGetAuthorizedUser.mockResolvedValue("user-1");
            mockPrisma.project.findUnique.mockResolvedValue({
                id: "p1",
                userId: "user-1",
                name: "Demo",
            });

            const req = new NextRequest("http://localhost:3000/api/projects/p1", {
                method: "PATCH",
                headers: { "Content-Type": "application/json", origin: "http://localhost:3000" },
                body: JSON.stringify(["not", "an", "object"]),
            });

            const res = await projectPATCH(req, { params: { projectId: "p1" } });
            expect(res.status).toBe(400);
        });

        it("blocks cross-user project updates with 403", async () => {
            mockGetAuthorizedUser.mockResolvedValue("user-2");
            mockPrisma.project.findUnique.mockResolvedValue({
                id: "p1",
                userId: "user-1",
                name: "Owned by user-1",
            });

            const req = new NextRequest("http://localhost:3000/api/projects/p1", {
                method: "PATCH",
                headers: { "Content-Type": "application/json", origin: "http://localhost:3000" },
                body: JSON.stringify({ name: "Hijacked" }),
            });

            const res = await projectPATCH(req, { params: { projectId: "p1" } });
            expect(res.status).toBe(403);
        });
    });

    describe("GET /api/health", () => {
        it("returns 200 ok with database probe and x-request-id", async () => {
            mockPrisma.$queryRaw.mockResolvedValue([{ 1: 1 }]);
            const req = new NextRequest("http://localhost:3000/api/health", {
                headers: { "x-request-id": "req-health-123" },
            });

            const res = await healthGET(req);
            expect(res.status).toBe(200);
            expect(res.headers.get("x-request-id")).toBe("req-health-123");
            const body = await res.json();
            expect(body.status).toBe("ok");
            expect(body.checks.database.status).toBe("up");
            expect(body.requestId).toBe("req-health-123");
        });
    });

    describe("GET /api/validate-build", () => {
        it("returns 401 when unauthenticated", async () => {
            mockGetAuthorizedUser.mockResolvedValue(null);
            const req = new NextRequest("http://localhost:3000/api/validate-build");
            const res = await validateBuildGET(req);
            expect(res.status).toBe(401);
        });

        it("returns honest SYNTAX_ONLY status instead of running local OCMS tsc", async () => {
            mockGetAuthorizedUser.mockResolvedValue("user-1");
            const req = new NextRequest("http://localhost:3000/api/validate-build");
            const res = await validateBuildGET(req);
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.status).toBe("SYNTAX_ONLY");
            expect(body.ciChecked).toBe(false);
            expect(body.label).toMatch(/syntax validated/i);
        });
    });

    describe("POST /api/projects/[projectId]/gsd (execute error handling)", () => {
        it("does not advance currentPlanNum when execution errors occur", async () => {
            mockGetAuthorizedUser.mockResolvedValue("user-1");
            const initialStateMd = `---\ngsd_state_version: '1.0'\nstatus: planning\nprogress:\n  total_phases: 3\n  completed_phases: 0\n  total_plans: 4\n  completed_plans: 0\n  percent: 0\n---\n# Project State\n## Current Position\nPhase: 1 of 3 (Foundation)\nPlan: 0 of 4 in current phase\nStatus: Ready to execute\nLast activity: Planned`;

            mockPrisma.project.findUnique.mockResolvedValue({
                id: "p1",
                userId: "user-1",
                name: "GSD Test",
                generatedSchema: [
                    { id: "bad-link", type: "link", selector: "a.bad", value: "javascript:alert(1)" },
                ],
                gsdState: { stateMd: initialStateMd },
                gsdContext: { contextMd: "# Context" },
                gsdPlan: { planMd: "# Plan" },
            });
            mockPrisma.project.update.mockResolvedValue({});

            const req = new NextRequest("http://localhost:3000/api/projects/p1/gsd", {
                method: "POST",
                headers: { "Content-Type": "application/json", origin: "http://localhost:3000" },
                body: JSON.stringify({ action: "execute" }),
            });

            const res = await gsdPOST(req, { params: { projectId: "p1" } });
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.success).toBe(false);
            expect(body.status).toBe("FAILED");

            // Ensure saved stateMd still has Plan: 0 of 4 (did NOT advance to Plan: 1)
            const updateCall = mockPrisma.project.update.mock.calls[0]?.[0];
            expect(updateCall.data.gsdState.stateMd).toContain("Plan: 0 of 4");
        });
    });

    describe("GET /api/github/repos (production guard)", () => {
        const originalNodeEnv = process.env.NODE_ENV;
        afterEach(() => {
            Object.defineProperty(process.env, "NODE_ENV", { value: originalNodeEnv, configurable: true });
        });

        it("blocks mock_token local filesystem scanning in production", async () => {
            Object.defineProperty(process.env, "NODE_ENV", { value: "production", configurable: true });
            mockGetAuthorizedUser.mockResolvedValue("user-1");
            mockGetToken.mockResolvedValue("mock_token");

            const req = new NextRequest("http://localhost:3000/api/github/repos?owner=local&repo=ocms");
            const res = await githubReposGET(req);
            expect(res.status).toBe(403);
        });
    });
});
