import type { ASTChange } from "@/lib/ast-patcher";

export interface SourceChange {
    fieldId?: unknown;
    selector?: unknown;
    type?: unknown;
    newValue?: unknown;
    oldValue?: unknown;
    alt?: unknown;
    objectFit?: unknown;
    borderRadius?: unknown;
    roughness?: unknown;
    metalness?: unknown;
    textureUrl?: unknown;
}

function normalizeUnitNumber(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isFinite(value)) {
        return Math.min(1, Math.max(0, value));
    }
    return undefined;
}

export function normalizeChanges(changes: SourceChange[]): ASTChange[] {
    return changes.reduce<ASTChange[]>((patches, change) => {
        if (typeof change.selector !== "string" || typeof change.newValue !== "string") return patches;

        const type = normalizeChangeType(change.type);
        if (!type) return patches;

        const patch: ASTChange = {
            type,
            selector: change.selector,
            newValue: change.newValue,
        };

        if (typeof change.fieldId === "string" && change.fieldId.trim().length > 0) {
            patch.fieldId = change.fieldId.trim();
        }
        if (typeof change.oldValue === "string") patch.oldValue = change.oldValue;
        if (typeof change.alt === "string") patch.alt = change.alt;
        if (typeof change.objectFit === "string") patch.objectFit = change.objectFit;
        if (typeof change.borderRadius === "string") patch.borderRadius = change.borderRadius;

        const roughness = normalizeUnitNumber(change.roughness);
        if (roughness !== undefined) patch.roughness = roughness;

        const metalness = normalizeUnitNumber(change.metalness);
        if (metalness !== undefined) patch.metalness = metalness;

        if (typeof change.textureUrl === "string" && change.textureUrl.trim().length > 0) {
            patch.textureUrl = change.textureUrl.trim();
        }

        patches.push(patch);

        return patches;
    }, []);
}

function normalizeChangeType(type: unknown): ASTChange["type"] | null {
    if (type === "text" || type === "image" || type === "link" || type === "3d-model" || type === "list") {
        return type;
    }
    return null;
}
