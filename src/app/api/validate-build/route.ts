import { NextRequest, NextResponse } from "next/server";
import { Octokit } from "@octokit/rest";
import { requireAuthenticatedUser } from "@/lib/auth-guards";
import { getUserGitHubAccessToken } from "@/lib/crypto";
import { withRateLimit } from "@/lib/ratelimit";
import { createErrorResponse, SAFE_IDENTIFIER_REGEX } from "@/lib/validation";

export type BuildValidationStatus =
    | "PASS"
    | "FAIL"
    | "PENDING"
    | "SYNTAX_ONLY"
    | "NOT_AVAILABLE";

interface ValidateBuildResponse {
    success: boolean;
    valid: boolean;
    status: BuildValidationStatus;
    ciChecked: boolean;
    label: string;
    errorCount: number;
    errors: string[];
    checks?: Array<{ name: string; status: string; conclusion: string | null }>;
    checkedAt: string;
    executionTimeMs?: number;
}

/**
 * GET /api/validate-build
 *
 * Replaces misleading local `execFile(tsc)` on OCMS's own directory.
 * When `?owner=...&repo=...&ref=...` is supplied with a connected GitHub account,
 * queries the target repository's GitHub Checks API for real CI status.
 * Otherwise honestly reports that only AST syntax reparse validation runs during publish
 * (and target repo CI has not been run yet).
 */
export async function GET(req: NextRequest) {
    const rateLimited = await withRateLimit("validate-build", req, { limit: 20, windowMs: 60_000 });
    if (rateLimited) return rateLimited;

    const authCheck = await requireAuthenticatedUser();
    if (authCheck.error) {
        return createErrorResponse(authCheck.error.code, authCheck.error.message, authCheck.error.status);
    }

    const startTime = Date.now();
    const owner = req.nextUrl.searchParams.get("owner")?.trim() || "";
    const repo = req.nextUrl.searchParams.get("repo")?.trim() || "";
    const ref = req.nextUrl.searchParams.get("ref")?.trim() || "main";

    // If owner & repo are provided, check real GitHub Checks API status on the target repository
    if (owner && repo) {
        if (!SAFE_IDENTIFIER_REGEX.test(owner) || !SAFE_IDENTIFIER_REGEX.test(repo)) {
            return createErrorResponse("INVALID_REPO", "Invalid repository owner or name.", 400);
        }

        const accessToken = await getUserGitHubAccessToken(authCheck.userId);
        if (accessToken && accessToken !== "mock_token") {
            try {
                const octokit = new Octokit({ auth: accessToken });
                const { data } = await octokit.checks.listForRef({
                    owner,
                    repo,
                    ref,
                    per_page: 25,
                });

                const checkRuns = data.check_runs || [];
                const summarized = checkRuns.map((run) => ({
                    name: run.name,
                    status: run.status,
                    conclusion: run.conclusion,
                }));

                if (checkRuns.length === 0) {
                    const res: ValidateBuildResponse = {
                        success: true,
                        valid: true,
                        status: "SYNTAX_ONLY",
                        ciChecked: true,
                        label: "Syntax validated (no CI checks configured on target ref)",
                        errorCount: 0,
                        errors: [],
                        checks: [],
                        checkedAt: new Date().toISOString(),
                        executionTimeMs: Date.now() - startTime,
                    };
                    return NextResponse.json(res, { status: 200 });
                }

                const failing = checkRuns.filter(
                    (r) =>
                        r.status === "completed" &&
                        r.conclusion !== null &&
                        !["success", "neutral", "skipped"].includes(r.conclusion)
                );
                const pending = checkRuns.filter((r) => r.status !== "completed");

                if (failing.length > 0) {
                    const res: ValidateBuildResponse = {
                        success: false,
                        valid: false,
                        status: "FAIL",
                        ciChecked: true,
                        label: `Target CI failed (${failing.length} check${failing.length === 1 ? "" : "s"})`,
                        errorCount: failing.length,
                        errors: failing.map((r) => `GitHub Check "${r.name}" concluded with ${r.conclusion}`),
                        checks: summarized,
                        checkedAt: new Date().toISOString(),
                        executionTimeMs: Date.now() - startTime,
                    };
                    return NextResponse.json(res, { status: 200 });
                }

                if (pending.length > 0) {
                    const res: ValidateBuildResponse = {
                        success: true,
                        valid: true,
                        status: "PENDING",
                        ciChecked: true,
                        label: `Target CI running (${pending.length} pending)`,
                        errorCount: 0,
                        errors: [],
                        checks: summarized,
                        checkedAt: new Date().toISOString(),
                        executionTimeMs: Date.now() - startTime,
                    };
                    return NextResponse.json(res, { status: 200 });
                }

                const res: ValidateBuildResponse = {
                    success: true,
                    valid: true,
                    status: "PASS",
                    ciChecked: true,
                    label: `Target CI passed (${checkRuns.length} check${checkRuns.length === 1 ? "" : "s"})`,
                    errorCount: 0,
                    errors: [],
                    checks: summarized,
                    checkedAt: new Date().toISOString(),
                    executionTimeMs: Date.now() - startTime,
                };
                return NextResponse.json(res, { status: 200 });
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                const res: ValidateBuildResponse = {
                    success: true,
                    valid: true,
                    status: "SYNTAX_ONLY",
                    ciChecked: false,
                    label: "Syntax validated (CI status unavailable)",
                    errorCount: 0,
                    errors: [msg],
                    checkedAt: new Date().toISOString(),
                    executionTimeMs: Date.now() - startTime,
                };
                return NextResponse.json(res, { status: 200 });
            }
        }
    }

    // Default: honest syntax-only status (AST reparse validates patched output before write)
    const res: ValidateBuildResponse = {
        success: true,
        valid: true,
        status: "SYNTAX_ONLY",
        ciChecked: false,
        label: "Syntax validated, CI not run",
        errorCount: 0,
        errors: [],
        checkedAt: new Date().toISOString(),
        executionTimeMs: Date.now() - startTime,
    };
    return NextResponse.json(res, { status: 200 });
}
