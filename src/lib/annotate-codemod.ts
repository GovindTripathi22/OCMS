import crypto from "crypto";
import generate from "@babel/generator";
import traverse from "@babel/traverse";
import * as t from "@babel/types";
import { getJSXTagName, parseTSX, readStaticJSXAttribute } from "@/lib/jsx-ast-helpers";

const ANNOTATABLE_TAGS = new Set([
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "p",
    "a",
    "button",
    "img",
    "blockquote",
    "figcaption",
    "model-viewer",
]);

export interface AnnotatedFieldInfo {
    fieldId: string;
    tag: string;
    line: number;
}

export interface AnnotateResult {
    code: string;
    annotatedCount: number;
    skippedCount: number;
    fields: AnnotatedFieldInfo[];
}

function buildDeterministicFieldId(
    filePath: string,
    tag: string,
    occurrenceIndex: number,
    existingIdAttr: string | null
): string {
    if (existingIdAttr && existingIdAttr.trim()) {
        const clean = existingIdAttr
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "-")
            .replace(/^-+|-+$/g, "");
        if (clean) return `${tag}-${clean}`;
    }
    const hash = crypto
        .createHash("sha256")
        .update(`${filePath}|${tag}|${occurrenceIndex}`)
        .digest("hex")
        .slice(0, 8);
    return `${tag}-${hash}`;
}

/**
 * Walks a JSX/TSX source file and injects deterministic `data-ocms-field="<id>"`
 * attributes onto editable elements that do not already carry an OCMS binding.
 */
export function annotateJSXSource(sourceCode: string, filePath = "page.tsx"): AnnotateResult {
    const ast = parseTSX(sourceCode);
    const fields: AnnotatedFieldInfo[] = [];
    const usedIds = new Set<string>();
    const tagCounters = new Map<string, number>();
    let annotatedCount = 0;
    let skippedCount = 0;

    // First pass: collect existing data-ocms-field IDs to avoid collisions
    traverse(ast, {
        JSXElement(nodePath) {
            const existing =
                readStaticJSXAttribute(nodePath.node, "data-ocms-field") ||
                readStaticJSXAttribute(nodePath.node, "data-ocms-field-id");
            if (existing) {
                usedIds.add(existing);
            }
        },
    });

    // Second pass: inject deterministic data-ocms-field on editable elements
    traverse(ast, {
        JSXElement(nodePath) {
            const tag = getJSXTagName(nodePath.node).toLowerCase();
            if (!ANNOTATABLE_TAGS.has(tag)) return;

            const existingField =
                readStaticJSXAttribute(nodePath.node, "data-ocms-field") ||
                readStaticJSXAttribute(nodePath.node, "data-ocms-field-id");
            if (existingField) {
                skippedCount++;
                return;
            }

            const count = (tagCounters.get(tag) ?? 0) + 1;
            tagCounters.set(tag, count);

            const idAttr = readStaticJSXAttribute(nodePath.node, "id");
            let fieldId = buildDeterministicFieldId(filePath, tag, count, idAttr);
            let suffix = 2;
            while (usedIds.has(fieldId)) {
                fieldId = `${fieldId}-${suffix}`;
                suffix++;
            }
            usedIds.add(fieldId);

            nodePath.node.openingElement.attributes.push(
                t.jsxAttribute(t.jsxIdentifier("data-ocms-field"), t.stringLiteral(fieldId))
            );

            annotatedCount++;
            fields.push({
                fieldId,
                tag,
                line: nodePath.node.loc?.start.line ?? 0,
            });
        },
    });

    if (annotatedCount === 0) {
        return { code: sourceCode, annotatedCount: 0, skippedCount, fields };
    }

    const code = generate(
        ast,
        {
            retainLines: true,
            jsescOption: { minimal: true },
        },
        sourceCode
    ).code;

    // Re-parse check guarantees codemod never writes invalid syntax
    parseTSX(code);

    return {
        code,
        annotatedCount,
        skippedCount,
        fields,
    };
}
