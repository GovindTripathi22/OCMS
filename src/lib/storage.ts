/**
 * Object Storage Abstraction for OCMS 3D Assets and Media.
 *
 * Implements:
 * - Local filesystem storage (`FilesystemStorage` / `LocalObjectStorage`) for development & testing
 * - Real S3/R2/MinIO cloud object storage (`S3ObjectStorage`) via AWS SDK v3
 * - Unified interface supporting `put`/`get`/`delete`/`getSignedUrl` as well as `upload`/`download`
 * - Directory traversal defenses for both local and S3 object keys
 */

import fs from "fs/promises";
import path from "path";
import {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl as createPresignedUrl } from "@aws-sdk/s3-request-presigner";
import { isProduction, getStorageMode } from "./env";
import { safePathInsideRoot } from "./validation";

export interface StorageUploadResult {
    url: string;
    key: string;
    size: number;
}

export interface ObjectStorage {
    put(key: string, data: Buffer | Uint8Array, contentType?: string): Promise<string>;
    get(key: string): Promise<Buffer | null>;
    upload(key: string, data: Buffer | Uint8Array, contentType?: string): Promise<StorageUploadResult>;
    download(key: string): Promise<Buffer | null>;
    delete(key: string): Promise<boolean>;
    getSignedUrl(key: string, expiresInSeconds?: number): Promise<string>;
}

function sanitizeObjectKey(key: string): string {
    if (!key || typeof key !== "string" || key.includes("\0")) {
        throw new Error("[Storage Security] Invalid object storage key");
    }
    const normalized = key.replace(/\\/g, "/");
    if (normalized.includes("..")) {
        throw new Error(`[Storage Security] Path traversal blocked: ${key}`);
    }
    const cleanKey = normalized.replace(/^\/+/, "");
    if (!cleanKey) {
        throw new Error("[Storage Security] Empty object storage key");
    }
    return cleanKey;
}

export class FilesystemStorage implements ObjectStorage {
    private baseDir: string;
    private publicPrefix: string;

    constructor(baseDir?: string, publicPrefix = "/models") {
        this.baseDir = path.resolve(baseDir || path.join(process.cwd(), "public", "models"));
        this.publicPrefix = publicPrefix;
    }

    private resolveSafePath(key: string): string {
        const safePath = safePathInsideRoot(this.baseDir, key);
        if (!safePath) {
            throw new Error(`[Storage Security] Path traversal blocked: ${key}`);
        }
        return safePath;
    }

    async put(key: string, data: Buffer | Uint8Array, _contentType = "application/octet-stream"): Promise<string> {
        void _contentType;
        const fullPath = this.resolveSafePath(key);
        await fs.mkdir(path.dirname(fullPath), { recursive: true });
        await fs.writeFile(fullPath, Buffer.from(data));
        const cleanKey = sanitizeObjectKey(key);
        return `${this.publicPrefix}/${cleanKey}`;
    }

    async get(key: string): Promise<Buffer | null> {
        const fullPath = this.resolveSafePath(key);
        try {
            return await fs.readFile(fullPath);
        } catch {
            return null;
        }
    }

    async delete(key: string): Promise<boolean> {
        const fullPath = this.resolveSafePath(key);
        try {
            await fs.unlink(fullPath);
            return true;
        } catch {
            return false;
        }
    }

    async upload(key: string, data: Buffer | Uint8Array, contentType = "application/octet-stream"): Promise<StorageUploadResult> {
        const url = await this.put(key, data, contentType);
        return { url, key: sanitizeObjectKey(key), size: data.byteLength };
    }

    async download(key: string): Promise<Buffer | null> {
        return this.get(key);
    }

    async getSignedUrl(key: string, _expiresInSeconds = 3600): Promise<string> {
        void _expiresInSeconds;
        const cleanKey = sanitizeObjectKey(key);
        return `${this.publicPrefix}/${cleanKey}`;
    }
}

export const LocalObjectStorage = FilesystemStorage;

export interface S3StorageConfig {
    bucket?: string;
    region?: string;
    endpoint?: string;
    cdnUrl?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    client?: S3Client;
}

export class S3ObjectStorage implements ObjectStorage {
    private bucket: string;
    private endpoint: string;
    private cdnUrl: string;
    private client: S3Client;

    constructor(config: S3StorageConfig = {}) {
        this.bucket = config.bucket || process.env.S3_BUCKET || "ocms-assets";
        this.endpoint = config.endpoint || process.env.S3_ENDPOINT || "";
        const region = config.region || process.env.S3_REGION || "auto";
        this.cdnUrl = (
            config.cdnUrl ||
            process.env.CDN_URL ||
            (this.endpoint ? `${this.endpoint.replace(/\/+$/, "")}/${this.bucket}` : `https://${this.bucket}.s3.${region}.amazonaws.com`)
        ).replace(/\/+$/, "");

        const accessKeyId = config.accessKeyId || process.env.S3_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID;
        const secretAccessKey = config.secretAccessKey || process.env.S3_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY;

        this.client =
            config.client ||
            new S3Client({
                region,
                ...(this.endpoint ? { endpoint: this.endpoint, forcePathStyle: true } : {}),
                ...(accessKeyId && secretAccessKey
                    ? { credentials: { accessKeyId, secretAccessKey } }
                    : {}),
            });
    }

    async put(key: string, data: Buffer | Uint8Array, contentType = "application/octet-stream"): Promise<string> {
        const cleanKey = sanitizeObjectKey(key);
        await this.client.send(
            new PutObjectCommand({
                Bucket: this.bucket,
                Key: cleanKey,
                Body: Buffer.from(data),
                ContentType: contentType,
            })
        );
        return `${this.cdnUrl}/${cleanKey}`;
    }

    async get(key: string): Promise<Buffer | null> {
        const cleanKey = sanitizeObjectKey(key);
        try {
            const response = await this.client.send(
                new GetObjectCommand({
                    Bucket: this.bucket,
                    Key: cleanKey,
                })
            );
            if (!response.Body) return null;
            const bytes = await response.Body.transformToByteArray();
            return Buffer.from(bytes);
        } catch (err: unknown) {
            const name = (err as { name?: string })?.name;
            if (name === "NoSuchKey" || name === "NotFound") {
                return null;
            }
            throw err;
        }
    }

    async upload(key: string, data: Buffer | Uint8Array, contentType = "application/octet-stream"): Promise<StorageUploadResult> {
        const cleanKey = sanitizeObjectKey(key);
        const url = await this.put(cleanKey, data, contentType);
        return { url, key: cleanKey, size: data.byteLength };
    }

    async download(key: string): Promise<Buffer | null> {
        return this.get(key);
    }

    async delete(key: string): Promise<boolean> {
        const cleanKey = sanitizeObjectKey(key);
        try {
            await this.client.send(
                new DeleteObjectCommand({
                    Bucket: this.bucket,
                    Key: cleanKey,
                })
            );
            return true;
        } catch {
            return false;
        }
    }

    async getSignedUrl(key: string, expiresInSeconds = 3600): Promise<string> {
        const cleanKey = sanitizeObjectKey(key);
        const command = new GetObjectCommand({
            Bucket: this.bucket,
            Key: cleanKey,
        });
        return createPresignedUrl(this.client, command, { expiresIn: expiresInSeconds });
    }
}

export function getObjectStorage(): ObjectStorage {
    const mode = getStorageMode();
    if (mode === "s3" || (isProduction() && !process.env.STORAGE_MODE)) {
        return new S3ObjectStorage();
    }
    return new FilesystemStorage();
}
