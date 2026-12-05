#!/usr/bin/env node
/**
 * OCMS Field Annotation Codemod CLI
 *
 * Usage:
 *   npm run annotate -- src/app/page.tsx
 *   npm run annotate -- src/app/page.tsx --dry-run
 *
 * Walks JSX/TSX source files and injects deterministic `data-ocms-field="<id>"`
 * bindings onto editable elements so source patching is exact and resilient.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { parse } from "@babel/parser";
import traverseModule from "@babel/traverse";
import generateModule from "@babel/generator";
import * as t from "@babel/types";

const traverse = traverseModule.default ?? traverseModule;
const generate = generateModule.default ?? generateModule;

const ANNOTATABLE_TAGS = new Set([
    "h1", "h2", "h3", "h4", "h5", "h6",
    "p", "a", "button", "img", "blockquote", "figcaption", "model-viewer",
]);

function readStaticAttr(node, name) {
    for (const attr of node.openingElement.attributes) {
        if (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name) && attr.name.name === name) {
            if (t.isStringLiteral(attr.value)) return attr.value.value;
        }
    }
    return null;
}

function getTagName(node) {
    const name = node.openingElement.name;
    return t.isJSXIdentifier(name) ? name.name.toLowerCase() : "";
}

function buildFieldId(relPath, tag, count, idAttr) {
    if (idAttr && idAttr.trim()) {
        const clean = idAttr.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
        if (clean) return `${tag}-${clean}`;
    }
    const hash = crypto.createHash("sha256").update(`${relPath}|${tag}|${count}`).digest("hex").slice(0, 8);
    return `${tag}-${hash}`;
}

function annotateFile(targetPath, dryRun) {
    const absPath = path.resolve(targetPath);
    const relPath = path.relative(process.cwd(), absPath).replace(/\\/g, "/");
    const source = fs.readFileSync(absPath, "utf8");
    const ast = parse(source, { sourceType: "module", plugins: ["jsx", "typescript"] });

    const usedIds = new Set();
    const counters = new Map();
    let added = 0;

    traverse(ast, {
        JSXElement(nodePath) {
            const existing = readStaticAttr(nodePath.node, "data-ocms-field") || readStaticAttr(nodePath.node, "data-ocms-field-id");
            if (existing) usedIds.add(existing);
        },
    });

    traverse(ast, {
        JSXElement(nodePath) {
            const tag = getTagName(nodePath.node);
            if (!ANNOTATABLE_TAGS.has(tag)) return;
            if (readStaticAttr(nodePath.node, "data-ocms-field") || readStaticAttr(nodePath.node, "data-ocms-field-id")) return;

            const nextCount = (counters.get(tag) ?? 0) + 1;
            counters.set(tag, nextCount);

            let fieldId = buildFieldId(relPath, tag, nextCount, readStaticAttr(nodePath.node, "id"));
            let suffix = 2;
            while (usedIds.has(fieldId)) {
                fieldId = `${fieldId}-${suffix++}`;
            }
            usedIds.add(fieldId);

            nodePath.node.openingElement.attributes.push(
                t.jsxAttribute(t.jsxIdentifier("data-ocms-field"), t.stringLiteral(fieldId))
            );
            added++;
        },
    });

    if (added === 0) {
        console.log(`[ocms annotate] ${relPath}: already annotated (0 changes)`);
        return;
    }

    const output = generate(ast, { retainLines: true, jsescOption: { minimal: true } }, source).code;
    parse(output, { sourceType: "module", plugins: ["jsx", "typescript"] });

    if (dryRun) {
        console.log(`[ocms annotate] (dry-run) ${relPath}: would annotate ${added} element(s)`);
    } else {
        fs.writeFileSync(absPath, output, "utf8");
        console.log(`[ocms annotate] ${relPath}: annotated ${added} element(s)`);
    }
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const targets = args.filter((arg) => !arg.startsWith("--"));

if (targets.length === 0) {
    console.error("Usage: npm run annotate -- <file.tsx|dir> [--dry-run]");
    process.exit(1);
}

for (const target of targets) {
    const abs = path.resolve(target);
    if (!fs.existsSync(abs)) {
        console.error(`[ocms annotate] Path not found: ${target}`);
        process.exit(1);
    }
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
        const walk = (dir) => {
            for (const entry of fs.readdirSync(dir)) {
                if (entry === "node_modules" || entry === ".next" || entry === ".git") continue;
                const full = path.join(dir, entry);
                const s = fs.statSync(full);
                if (s.isDirectory()) walk(full);
                else if (/\.(tsx|jsx)$/.test(entry)) annotateFile(full, dryRun);
            }
        };
        walk(abs);
    } else {
        annotateFile(abs, dryRun);
    }
}
