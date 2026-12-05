/**
 * Unit tests for the publish change normalizer.
 * Verifies every client-sent field (including fieldId, list type, and 3D PBR props)
 * survives normalization while malformed fields are sanitized or dropped.
 */

import { normalizeChanges, type SourceChange } from "@/lib/publish-change-normalizer";

describe("normalizeChanges", () => {
    it("returns empty array for empty input", () => {
        expect(normalizeChanges([])).toEqual([]);
    });

    it("normalizes a valid text change and preserves fieldId", () => {
        const changes: SourceChange[] = [
            { fieldId: "hero-heading", selector: "h1", type: "text", newValue: "Hello World", oldValue: "Old Hero" },
        ];
        const result = normalizeChanges(changes);
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({
            fieldId: "hero-heading",
            selector: "h1",
            type: "text",
            newValue: "Hello World",
            oldValue: "Old Hero",
        });
    });

    it("normalizes a valid image change with alt, objectFit, and borderRadius", () => {
        const changes: SourceChange[] = [
            {
                fieldId: "hero-img",
                selector: "img.hero",
                type: "image",
                newValue: "/new-image.jpg",
                alt: "New hero",
                objectFit: "cover",
                borderRadius: "12px",
            },
        ];
        const result = normalizeChanges(changes);
        expect(result).toHaveLength(1);
        expect(result[0]).toEqual({
            fieldId: "hero-img",
            selector: "img.hero",
            type: "image",
            newValue: "/new-image.jpg",
            alt: "New hero",
            objectFit: "cover",
            borderRadius: "12px",
        });
    });

    it("preserves 'list' type instead of flattening to text", () => {
        const changes: SourceChange[] = [
            { fieldId: "features-list", selector: "ul.items", type: "list", newValue: "Item 1\nItem 2" },
        ];
        const result = normalizeChanges(changes);
        expect(result).toHaveLength(1);
        expect(result[0].type).toBe("list");
        expect(result[0].fieldId).toBe("features-list");
    });

    it("preserves 3D PBR properties (roughness, metalness, textureUrl) and clamps unit range", () => {
        const changes: SourceChange[] = [
            {
                fieldId: "product-3d",
                selector: "model-viewer.hero",
                type: "3d-model",
                newValue: "/models/shoe.glb",
                oldValue: "/models/old.glb",
                alt: "3D Shoe",
                roughness: 0.35,
                metalness: 0.9,
                textureUrl: "https://cdn.example.com/tex.png",
            },
            {
                selector: "model-viewer.clamped",
                type: "3d-model",
                newValue: "/models/car.glb",
                roughness: 2.5,
                metalness: -0.4,
            },
        ];
        const result = normalizeChanges(changes);
        expect(result).toHaveLength(2);
        expect(result[0]).toEqual({
            fieldId: "product-3d",
            selector: "model-viewer.hero",
            type: "3d-model",
            newValue: "/models/shoe.glb",
            oldValue: "/models/old.glb",
            alt: "3D Shoe",
            roughness: 0.35,
            metalness: 0.9,
            textureUrl: "https://cdn.example.com/tex.png",
        });
        expect(result[1].roughness).toBe(1);
        expect(result[1].metalness).toBe(0);
    });

    it("drops changes with missing selector", () => {
        const changes: SourceChange[] = [
            { type: "text", newValue: "No selector here" },
        ];
        expect(normalizeChanges(changes)).toHaveLength(0);
    });

    it("drops changes with non-string selector", () => {
        const changes: SourceChange[] = [
            { selector: 123 as unknown as string, type: "text", newValue: "value" },
        ];
        expect(normalizeChanges(changes)).toHaveLength(0);
    });

    it("drops changes with missing newValue", () => {
        const changes: SourceChange[] = [
            { selector: "h1", type: "text" },
        ];
        expect(normalizeChanges(changes)).toHaveLength(0);
    });

    it("drops changes with invalid type", () => {
        const changes: SourceChange[] = [
            { selector: "h1", type: "unknown-type", newValue: "value" },
        ];
        expect(normalizeChanges(changes)).toHaveLength(0);
    });

    it("omits non-string optional properties and non-finite PBR values", () => {
        const changes: SourceChange[] = [
            {
                fieldId: "   ",
                selector: "h1",
                type: "text",
                newValue: "New",
                oldValue: 42 as unknown as string,
                roughness: Number.NaN,
                metalness: "invalid" as unknown as number,
                textureUrl: "   ",
            },
        ];
        const result = normalizeChanges(changes);
        expect(result[0]).toEqual({
            selector: "h1",
            type: "text",
            newValue: "New",
        });
    });

    it("filters out invalid changes from a mixed batch", () => {
        const changes: SourceChange[] = [
            { fieldId: "f1", selector: "h1", type: "text", newValue: "Good" },
            { selector: "bad-type", type: "unknown", newValue: "Bad" },
            { type: "text", newValue: "No selector" },
            { fieldId: "f2", selector: "img.ok", type: "image", newValue: "/ok.jpg" },
        ];
        const result = normalizeChanges(changes);
        expect(result).toHaveLength(2);
        expect(result[0].selector).toBe("h1");
        expect(result[0].fieldId).toBe("f1");
        expect(result[1].selector).toBe("img.ok");
        expect(result[1].fieldId).toBe("f2");
    });
});
