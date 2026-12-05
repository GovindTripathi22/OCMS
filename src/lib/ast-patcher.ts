import generate from "@babel/generator";
import {
    findJSXElements,
    isInsideMappedExpression,
    normalizeText,
    parseTSX,
    readJSXElementValue,
    readStaticJSXAttribute,
    writeJSXElementValue,
    writeStaticMappedExpressionValue,
} from "@/lib/jsx-ast-helpers";

export interface ASTChange {
    type: "text" | "image" | "link" | "3d-model" | "list";
    selector: string;
    newValue: string;
    oldValue?: string;
    fieldId?: string;
    alt?: string;
    objectFit?: string;
    borderRadius?: string;
    roughness?: number;
    metalness?: number;
    textureUrl?: string;
}

export interface PatchReport {
    code: string;
    appliedCount: number;
    matchedSelectors: string[];
    unmatchedSelectors: string[];
}

interface TargetChoice {
    target: ReturnType<typeof findJSXElements>[number] | null;
    reason?: string;
}

export function patchJSX(sourceCode: string, changes: ASTChange[]): string {
    return patchJSXWithReport(sourceCode, changes).code;
}

export function patchJSXWithReport(sourceCode: string, changes: ASTChange[]): PatchReport {
    const ast = parseTSX(sourceCode);
    const matchedSelectors = new Set<string>();
    const unmatchedSelectors = new Set<string>();
    let appliedCount = 0;

    for (const change of changes) {
        if (!change.selector || change.newValue === undefined || change.newValue === null) continue;

        // Primary: If fieldId is provided, try finding directly by data-ocms-field
        let candidates: ReturnType<typeof findJSXElements> = [];
        if (change.fieldId) {
            candidates = findJSXElements(ast, `[data-ocms-field="${change.fieldId}"]`);
            if (!candidates.length) {
                candidates = findJSXElements(ast, `[data-ocms-field-id="${change.fieldId}"]`);
            }
        }

        if (!candidates.length) {
            candidates = findJSXElements(ast, change.selector);
        }

        const choice = chooseTarget(candidates, change);
        const target = choice.target;
        if (!target) {
            unmatchedSelectors.add(unmatchedSelector(change.selector, choice.reason));
            continue;
        }

        if (isInsideMappedExpression(target)) {
            const mappedWrite = writeStaticMappedExpressionValue(target, change.type, change.newValue, change.oldValue);
            if (!mappedWrite.applied) {
                unmatchedSelectors.add(unmatchedSelector(change.selector, mappedWrite.reason || "ambiguous: element renders via .map()"));
                continue;
            }
            matchedSelectors.add(change.selector);
            appliedCount++;
            continue;
        }

        writeJSXElementValue(target, change.type, change.newValue, {
            alt: change.alt,
            objectFit: change.objectFit,
            borderRadius: change.borderRadius,
            roughness: change.roughness,
            metalness: change.metalness,
            textureUrl: change.textureUrl,
        });
        matchedSelectors.add(change.selector);
        appliedCount++;
    }

    const code = generate(
        ast,
        {
            retainLines: true,
            jsescOption: { minimal: true },
        },
        sourceCode
    ).code;

    // Validate syntax of patched output before returning
    try {
        parseTSX(code);
    } catch (syntaxErr: unknown) {
        const msg = syntaxErr instanceof Error ? syntaxErr.message : String(syntaxErr);
        console.error("[AST Patcher] Syntax validation failed for patched code:", msg);
        return {
            code: sourceCode,
            appliedCount: 0,
            matchedSelectors: [],
            unmatchedSelectors: Array.from(matchedSelectors).map((s) => `${s} (syntax validation failed)`),
        };
    }

    return {
        code,
        appliedCount,
        matchedSelectors: Array.from(matchedSelectors),
        unmatchedSelectors: Array.from(unmatchedSelectors),
    };
}

function chooseTarget(
    candidates: ReturnType<typeof findJSXElements>,
    change: ASTChange
): TargetChoice {
    if (!candidates.length) return { target: null };

    // Priority 1: Explicit data-ocms-field binding
    if (change.fieldId) {
        const fieldMatch = candidates.find((candidate) => {
            const fieldAttr = readStaticJSXAttribute(candidate.node, "data-ocms-field") ||
                              readStaticJSXAttribute(candidate.node, "data-ocms-field-id");
            return fieldAttr === change.fieldId;
        });
        if (fieldMatch) return { target: fieldMatch };
    }

    // Priority 2: Exact oldValue match on static JSX elements
    if (change.oldValue && change.oldValue.trim().length > 0) {
        const normalizedOld = normalizeText(change.oldValue);
        const oldValueMatch = candidates.find((candidate) => {
            const currentValue = readJSXElementValue(candidate, change.type);
            return currentValue !== null && normalizeText(currentValue) === normalizedOld;
        });

        if (oldValueMatch) return { target: oldValueMatch };
    }

    // Priority 3: Mapped array elements (oldValue matched against static array in writeStaticMappedExpressionValue)
    const mappedCandidates = candidates.filter(isInsideMappedExpression);
    if (mappedCandidates.length === 1) return { target: mappedCandidates[0] };
    if (mappedCandidates.length > 1) {
        return {
            target: null,
            reason: "ambiguous: element renders via .map()",
        };
    }

    // Never blindly patch candidates[0] when an explicit oldValue failed to match
    if (change.oldValue && change.oldValue.trim().length > 0) {
        return {
            target: null,
            reason: "stale oldValue: no candidate matched",
        };
    }

    // Only allow selector-only matching when there is a single unambiguous candidate
    if (candidates.length === 1) {
        return { target: candidates[0] };
    }

    return {
        target: null,
        reason: "ambiguous selector: multiple candidates matched",
    };
}

function unmatchedSelector(selector: string, reason?: string): string {
    return reason ? `${selector} (${reason})` : selector;
}
