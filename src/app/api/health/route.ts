import { NextRequest, NextResponse } from "next/server";
import { prisma, ensureDatabaseTables } from "@/lib/prisma";
import { getSafePublicConfig, getStorageMode, validateEnv } from "@/lib/env";
import { createRequestLogger } from "@/lib/logger";

export const dynamic = "force-dynamic";

/**
 * GET /api/health
 *
 * Production health check returning database reachability, storage mode,
 * configuration readiness, and structured request ID correlation.
 */
export async function GET(req: NextRequest) {
    const log = createRequestLogger(req, "/api/health");
    const startedAt = Date.now();

    let databaseHealthy = false;
    let databaseLatencyMs = 0;

    try {
        await ensureDatabaseTables();
        const dbStart = Date.now();
        await prisma.$queryRaw`SELECT 1`;
        databaseLatencyMs = Date.now() - dbStart;
        databaseHealthy = true;
    } catch (err) {
        log.error("Health check database probe failed", { operation: "db_probe" }, err);
    }

    const storageMode = getStorageMode();
    const s3Configured =
        storageMode !== "s3" ||
        Boolean(process.env.S3_BUCKET && (process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID));

    const publicConfig = getSafePublicConfig();
    const envCheck = validateEnv();
    const overallHealthy = databaseHealthy && s3Configured;

    const payload = {
        status: overallHealthy ? "ok" : "degraded",
        timestamp: new Date().toISOString(),
        requestId: log.requestId,
        durationMs: Date.now() - startedAt,
        checks: {
            database: {
                status: databaseHealthy ? "up" : "down",
                latencyMs: databaseLatencyMs,
            },
            storage: {
                mode: storageMode,
                status: s3Configured ? "configured" : "misconfigured",
            },
            config: {
                githubConfigured: publicConfig.githubConfigured,
                webhookConfigured: publicConfig.webhookConfigured,
                encryptionKeyConfigured: publicConfig.encryptionKeyConfigured,
                guestModeAllowed: publicConfig.guestModeAllowed,
                warningCount: envCheck.warnings.length,
            },
        },
    };

    return NextResponse.json(payload, {
        status: overallHealthy ? 200 : 503,
        headers: {
            "x-request-id": log.requestId,
            "Cache-Control": "no-store",
        },
    });
}
