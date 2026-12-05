import { FilesystemStorage, S3ObjectStorage } from "@/lib/storage";
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import fs from "fs/promises";
import path from "path";
import os from "os";

describe("FilesystemStorage Abstraction", () => {
    let tempDir: string;
    let storage: FilesystemStorage;

    beforeEach(async () => {
        tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "ocms-storage-test-"));
        storage = new FilesystemStorage(tempDir, "/test-uploads");
    });

    afterEach(async () => {
        await fs.rm(tempDir, { recursive: true, force: true });
    });

    it("puts, gets, uploads, and downloads files correctly", async () => {
        const key = "models/cube.glb";
        const content = Buffer.from("glb-test-content-123");

        const url = await storage.put(key, content);
        expect(url).toBe("/test-uploads/models/cube.glb");

        const retrieved = await storage.get(key);
        expect(retrieved).not.toBeNull();
        expect(retrieved?.toString("utf8")).toBe("glb-test-content-123");

        const uploaded = await storage.upload("models/sphere.glb", content, "model/gltf-binary");
        expect(uploaded).toEqual({
            url: "/test-uploads/models/sphere.glb",
            key: "models/sphere.glb",
            size: content.byteLength,
        });

        const downloaded = await storage.download("models/sphere.glb");
        expect(downloaded?.toString("utf8")).toBe("glb-test-content-123");
    });

    it("returns null for non-existent file", async () => {
        const result = await storage.get("non-existent-key.txt");
        expect(result).toBeNull();
    });

    it("deletes files", async () => {
        const key = "delete-me.txt";
        await storage.put(key, Buffer.from("data"));

        const deleted = await storage.delete(key);
        expect(deleted).toBe(true);

        const check = await storage.get(key);
        expect(check).toBeNull();
    });

    it("blocks directory traversal attacks", async () => {
        await expect(storage.put("../../../etc/passwd", Buffer.from("evil"))).rejects.toThrow();
        await expect(storage.get("..\\..\\secret.txt")).rejects.toThrow();
    });
});

describe("S3ObjectStorage Abstraction", () => {
    it("executes real AWS SDK Put/Get/Delete commands against S3Client", async () => {
        const objects = new Map<string, Uint8Array>();
        const mockSend = jest.fn(async (command: unknown) => {
            if (command instanceof PutObjectCommand) {
                objects.set(command.input.Key as string, new Uint8Array(command.input.Body as Buffer));
                return {};
            }
            if (command instanceof GetObjectCommand) {
                const stored = objects.get(command.input.Key as string);
                if (!stored) {
                    const err = new Error("Not found");
                    err.name = "NoSuchKey";
                    throw err;
                }
                return {
                    Body: {
                        transformToByteArray: async () => stored,
                    },
                };
            }
            if (command instanceof DeleteObjectCommand) {
                objects.delete(command.input.Key as string);
                return {};
            }
            throw new Error("Unexpected command");
        });

        const fakeClient = { send: mockSend } as unknown as S3Client;
        const s3 = new S3ObjectStorage({
            bucket: "test-bucket",
            region: "us-east-1",
            cdnUrl: "https://cdn.ocms.test",
            client: fakeClient,
        });

        const payload = Buffer.from("s3-glb-bytes");
        const url = await s3.put("models/chair.glb", payload, "model/gltf-binary");
        expect(url).toBe("https://cdn.ocms.test/models/chair.glb");
        expect(mockSend).toHaveBeenCalledWith(expect.any(PutObjectCommand));

        const downloaded = await s3.get("models/chair.glb");
        expect(downloaded?.toString("utf8")).toBe("s3-glb-bytes");

        const deleted = await s3.delete("models/chair.glb");
        expect(deleted).toBe(true);
        expect(mockSend).toHaveBeenCalledWith(expect.any(DeleteObjectCommand));

        const afterDelete = await s3.get("models/chair.glb");
        expect(afterDelete).toBeNull();
    });

    it("blocks traversal keys in S3 storage", async () => {
        const fakeClient = { send: jest.fn() } as unknown as S3Client;
        const s3 = new S3ObjectStorage({ bucket: "test-bucket", client: fakeClient });
        await expect(s3.put("../escape.glb", Buffer.from("bad"))).rejects.toThrow(/traversal/i);
        expect(fakeClient.send).not.toHaveBeenCalled();
    });
});
