import * as cheerio from "cheerio";
import type { AnyNode } from "domhandler";
import { type ASTChange, type PatchReport } from "@/lib/ast-patcher";
import { sanitizeCssUrlValue } from "@/lib/validation";

function normalizeText(value: string): string {
    return value.split(/\s+/).filter(Boolean).join(" ").trim();
}

function parseListItems(rawValue: string): string[] {
    const trimmed = rawValue.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
            const parsed = JSON.parse(trimmed);
            if (Array.isArray(parsed)) {
                return parsed.map((item) => String(item).trim()).filter(Boolean);
            }
        } catch {
            // Fall through to newline splitting
        }
    }
    return rawValue
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
}

function mergeHtmlInlineStyles(existingStyle: string | undefined, newStyles: Record<string, string | undefined>): string {
    const styleMap = new Map<string, string>();
    if (existingStyle) {
        const declarations = existingStyle.split(";");
        for (const decl of declarations) {
            const colonIndex = decl.indexOf(":");
            if (colonIndex === -1) continue;
            const property = decl.slice(0, colonIndex).trim().toLowerCase();
            const val = decl.slice(colonIndex + 1).trim();
            if (property && val) {
                styleMap.set(property, val);
            }
        }
    }
    for (const [prop, val] of Object.entries(newStyles)) {
        // Convert camelCase style properties to kebab-case
        const propLower = prop.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`).toLowerCase();
        if (val === undefined) continue;
        if (val === null) {
            styleMap.delete(propLower);
        } else {
            styleMap.set(propLower, val);
        }
    }
    return Array.from(styleMap.entries())
        .map(([prop, val]) => `${prop}: ${val}`)
        .join("; ");
}

function getHtmlElementValue(
    $: cheerio.CheerioAPI,
    el: cheerio.Cheerio<AnyNode>,
    type: ASTChange["type"]
): string | null {
    const fieldType = type.toLowerCase();
    if (fieldType === "image") {
        const targetImg = el.is("img") ? el : el.find("img").first();
        if (targetImg.length) return targetImg.attr("src") || null;
        const style = el.attr("style") || "";
        const urlMatch = style.match(/background(?:-image)?\s*:\s*url\(([^)]+)\)/i);
        if (urlMatch) {
            return urlMatch[1].replace(/['"]/g, "").trim();
        }
        return null;
    }
    if (fieldType === "link") {
        const targetLink = el.is("a") ? el : el.find("a").first();
        return targetLink.attr("href") || null;
    }
    if (fieldType === "3d-model") {
        const targetModel = el.is("model-viewer, modelviewer") ? el : el.find("model-viewer, modelviewer").first();
        return targetModel.attr("src") || null;
    }
    if (fieldType === "list") {
        const listItems = el.children("li");
        if (listItems.length > 0) {
            const values: string[] = [];
            listItems.each((_, item) => {
                values.push(normalizeText($(item).text()));
            });
            return values.join("\n");
        }
    }
    return el.text().trim();
}

interface HtmlTargetChoice {
    target: cheerio.Cheerio<AnyNode> | null;
    reason?: string;
}

function chooseHtmlTarget(
    $: cheerio.CheerioAPI,
    selector: string,
    change: ASTChange
): HtmlTargetChoice {
    // Priority 1: Explicit data-ocms-field binding
    if (change.fieldId) {
        const escapedId = change.fieldId.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const byField = $(`[data-ocms-field="${escapedId}"], [data-ocms-field-id="${escapedId}"]`);
        if (byField.length === 1) {
            return { target: byField.first() };
        }
    }

    const candidates = $(selector);
    if (!candidates.length) return { target: null };

    if (change.fieldId) {
        for (let i = 0; i < candidates.length; i++) {
            const el = $(candidates[i]);
            const attr = el.attr("data-ocms-field") || el.attr("data-ocms-field-id");
            if (attr === change.fieldId) {
                return { target: el };
            }
        }
    }

    // Priority 2: Match against oldValue
    if (change.oldValue && change.oldValue.trim().length > 0) {
        const normalizedOld = normalizeText(change.oldValue);
        for (let i = 0; i < candidates.length; i++) {
            const el = $(candidates[i]);
            const val = getHtmlElementValue($, el, change.type);
            if (val !== null && normalizeText(val) === normalizedOld) {
                return { target: el };
            }
        }
        // Never blindly overwrite candidates[0] when explicit oldValue is stale
        return { target: null, reason: "stale oldValue: no candidate matched" };
    }

    if (candidates.length === 1) {
        return { target: $(candidates[0]) };
    }

    return { target: null, reason: "ambiguous selector: multiple candidates matched" };
}

export function patchHTML(sourceCode: string, changes: ASTChange[]): string {
    return patchHTMLWithReport(sourceCode, changes).code;
}

export function patchHTMLWithReport(sourceCode: string, changes: ASTChange[]): PatchReport {
    const isFullDoc = /<!doctype\b|<html\b/i.test(sourceCode);
    const $ = cheerio.load(sourceCode, { xmlMode: false }, isFullDoc);
    let modified = false;
    let appliedCount = 0;
    const matchedSelectors = new Set<string>();
    const unmatchedSelectors = new Set<string>();

    for (const change of changes) {
        if (!change.selector || change.newValue === undefined || change.newValue === null) continue;

        const choice = chooseHtmlTarget($, change.selector, change);
        const target = choice.target;
        if (!target || !target.length) {
            unmatchedSelectors.add(choice.reason ? `${change.selector} (${choice.reason})` : change.selector);
            continue;
        }

        modified = true;
        appliedCount++;
        matchedSelectors.add(change.selector);

        if (change.type === "text") {
            target.text(change.newValue);
        } else if (change.type === "list") {
            const existingItems = target.children("li");
            const isListContainer = target.is("ul, ol");
            if (existingItems.length === 0 && !isListContainer) {
                target.text(change.newValue);
            } else {
                const items = parseListItems(change.newValue);
                const template = existingItems.length > 0 ? existingItems.last().clone() : null;
                if (items.length === 0) {
                    existingItems.remove();
                } else {
                    items.forEach((itemText, idx) => {
                        if (idx < existingItems.length) {
                            $(existingItems[idx]).text(itemText);
                        } else if (template) {
                            const cloned = template.clone();
                            cloned.text(itemText);
                            target.append(cloned);
                        } else {
                            const li = $("<li></li>").text(itemText);
                            target.append(li);
                        }
                    });
                    if (existingItems.length > items.length) {
                        for (let i = items.length; i < existingItems.length; i++) {
                            $(existingItems[i]).remove();
                        }
                    }
                }
            }
        } else if (change.type === "image") {
            const targetImg = target.is("img") ? target : target.find("img").first();
            if (targetImg.length) {
                targetImg.attr("src", change.newValue);
                if (change.alt !== undefined) {
                    targetImg.attr("alt", change.alt);
                }
                const stylesToApply: Record<string, string | undefined> = {};
                if (change.objectFit !== undefined) stylesToApply.objectFit = change.objectFit;
                if (change.borderRadius !== undefined) stylesToApply.borderRadius = change.borderRadius;
                if (Object.keys(stylesToApply).length > 0) {
                    const updatedStyle = mergeHtmlInlineStyles(targetImg.attr("style"), stylesToApply);
                    targetImg.attr("style", updatedStyle);
                }
            } else {
                const stylesToApply: Record<string, string | undefined> = {
                    backgroundImage: `url(${sanitizeCssUrlValue(change.newValue)})`
                };
                if (change.objectFit !== undefined) stylesToApply.objectFit = change.objectFit;
                if (change.borderRadius !== undefined) stylesToApply.borderRadius = change.borderRadius;
                const updatedStyle = mergeHtmlInlineStyles(target.attr("style"), stylesToApply);
                target.attr("style", updatedStyle);
                if (change.alt !== undefined) {
                    target.attr("aria-label", change.alt);
                }
            }
        } else if (change.type === "link") {
            const targetLink = target.is("a") ? target : target.find("a").first();
            if (targetLink.length) {
                targetLink.attr("href", change.newValue);
            } else {
                target.attr("href", change.newValue);
            }
        } else if (change.type === "3d-model") {
            const targetModel = target.is("model-viewer, modelviewer") ? target : target.find("model-viewer, modelviewer").first();
            const el = targetModel.length ? targetModel : target;
            el.attr("src", change.newValue);
            if (change.alt !== undefined) el.attr("alt", change.alt);
            if (change.roughness !== undefined) el.attr("roughness", String(change.roughness));
            if (change.metalness !== undefined) el.attr("metalness", String(change.metalness));
            if (change.textureUrl !== undefined) el.attr("texture-url", sanitizeCssUrlValue(change.textureUrl));
            const stylesToApply: Record<string, string | undefined> = {};
            if (change.objectFit !== undefined) stylesToApply.objectFit = change.objectFit;
            if (change.borderRadius !== undefined) stylesToApply.borderRadius = change.borderRadius;
            if (Object.keys(stylesToApply).length > 0) {
                const updatedStyle = mergeHtmlInlineStyles(el.attr("style"), stylesToApply);
                el.attr("style", updatedStyle);
            }
        }
    }

    return {
        code: modified ? $.html() : sourceCode,
        appliedCount,
        matchedSelectors: Array.from(matchedSelectors),
        unmatchedSelectors: Array.from(unmatchedSelectors),
    };
}
