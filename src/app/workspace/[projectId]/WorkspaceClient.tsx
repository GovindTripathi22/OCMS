"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import ContentEditor from "@/components/workspace/ContentEditor";
import LivePreview from "@/components/workspace/LivePreview";
import PermissionWizard from "@/components/workspace/PermissionWizard";
import type { SchemaField } from "@/types/schema";
import { PBR_PRESETS } from "@/lib/pbr-presets";
import { isExpectedPreviewMessage, type PreviewScriptMode } from "@/lib/preview-message-security";

interface WorkspaceClientProps {
    project: {
        id: string;
        name: string;
        githubOwner: string | null;
        githubRepo: string | null;
        githubBranch: string;
        targetFilePath: string | null;
        sourceUrl: string | null;
        schemaRevision?: number;
    };
    initialSchema: SchemaField[];
}

interface ModalState {
    field: SchemaField;
    value: string;
    alt: string;
    objectFit: string;
    borderRadius: string;
    roughness: number;
    metalness: number;
    textureUrl: string;
}

export default function WorkspaceClient({ project, initialSchema }: WorkspaceClientProps) {
    const [schema, setSchema] = useState<SchemaField[]>(initialSchema);
    const [history, setHistory] = useState<SchemaField[][]>([initialSchema]);
    const [historyIndex, setHistoryIndex] = useState(0);

    const [previewUrl, setPreviewUrl] = useState(project.sourceUrl ?? "");
    const [previewScriptMode, setPreviewScriptMode] = useState<PreviewScriptMode>("static");
    const [iframeLoaded, setIframeLoaded] = useState(false);
    const [isScanning, setIsScanning] = useState(false);

    // GitHub Repo configuration state — null means not yet configured
    const [githubOwner, setGithubOwner] = useState(project.githubOwner ?? "");
    const [githubRepo, setGithubRepo] = useState(project.githubRepo ?? "");
    const [githubBranch, setGithubBranch] = useState(project.githubBranch || "main");
    const [targetFilePath, setTargetFilePath] = useState(project.targetFilePath ?? "");
    const [showPermissionWizard, setShowPermissionWizard] = useState(false);

    const iframeRef = useRef<HTMLIFrameElement>(null);
    const previewNonceRef = useRef<string>("");
    if (!previewNonceRef.current) {
        previewNonceRef.current =
            typeof crypto !== "undefined" && "randomUUID" in crypto
                ? crypto.randomUUID()
                : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
    const previewNonce = previewNonceRef.current;

    // Consolidated modal state
    const [modalState, setModalState] = useState<ModalState | null>(null);

    // Toast notification state
    const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);
    const showToast = useCallback((message: string, type: "success" | "error" = "success") => {
        setToast({ message, type });
    }, []);

    // Dismiss toast automatically
    useEffect(() => {
        if (!toast) return;
        const timer = setTimeout(() => {
            setToast(null);
        }, 4000);
        return () => clearTimeout(timer);
    }, [toast]);

    // Refs for performance optimizations
    const historyIndexRef = useRef(0);
    const isDirtyRef = useRef(false);
    const lastEditRef = useRef<{ fieldId: string; timestamp: number } | null>(null);
    const hasAutoScannedRef = useRef(false);

    // Shared postMessage payload builder
    const buildChangesPayload = useCallback((fields: SchemaField[]) => {
        return fields
            .filter((f) => f.selector)
            .map((f) => ({
                fieldId: f.id,
                selector: f.selector,
                type: f.type,
                value: f.value,
                alt: f.alt,
                objectFit: f.objectFit,
                borderRadius: f.borderRadius,
                roughness: f.roughness,
                metalness: f.metalness,
                textureUrl: f.textureUrl,
            }));
    }, []);

    const pushHistory = useCallback((next: SchemaField[], fieldId?: string) => {
        const now = Date.now();
        const lastEdit = lastEditRef.current;
        const canCoalesce =
            Boolean(fieldId) &&
            lastEdit !== null &&
            lastEdit.fieldId === fieldId &&
            now - lastEdit.timestamp < 500 &&
            historyIndexRef.current > 0;

        if (fieldId) {
            lastEditRef.current = { fieldId, timestamp: now };
        } else {
            lastEditRef.current = null;
        }

        if (canCoalesce) {
            setHistory((currentHistory) => {
                const updated = [...currentHistory];
                updated[historyIndexRef.current] = next;
                return updated;
            });
        } else {
            const nextIndex = historyIndexRef.current + 1;
            historyIndexRef.current = nextIndex;
            setHistoryIndex(nextIndex);
            setHistory((currentHistory) => {
                return [...currentHistory.slice(0, nextIndex), next];
            });
        }
        isDirtyRef.current = true;
    }, []);

    const handleFieldUpdate = useCallback((fieldId: string, updates: Partial<SchemaField>) => {
        setSchema((prev) => {
            const currentField = prev.find((f) => f.id === fieldId);
            if (!currentField) return prev;

            const next = prev.map((f) => (f.id === fieldId ? { ...f, ...updates } : f));
            pushHistory(next);
            return next;
        });
    }, [pushHistory]);

    const handleSaveModal = () => {
        if (!modalState) return;
        
        const updates: Partial<SchemaField> = {
            value: modalState.value,
            alt: modalState.alt,
            objectFit: modalState.objectFit,
            borderRadius: modalState.borderRadius,
            roughness: modalState.roughness,
            metalness: modalState.metalness,
            textureUrl: modalState.textureUrl,
        };
        
        setSchema((prev) => {
            const next = prev.map((f) => (f.id === modalState.field.id ? { ...f, ...updates } : f));
            pushHistory(next);
            return next;
        });
        
        setModalState(null);
    };

    const handleScanPage = useCallback(async (fetchFromServer = false) => {
        const iframe = iframeRef.current;
        if (!previewUrl) {
            showToast("Enter a preview URL before scanning.", "error");
            return;
        }

        setIsScanning(true);
        try {
            // Static previews can reuse their loaded DOM. Dynamic previews have an
            // opaque origin by design, so fall back to the server-side fetch path.
            let html: string | undefined;
            if (!fetchFromServer && iframe?.contentDocument?.documentElement) {
                html = iframe.contentDocument.documentElement.outerHTML;
            }
            const currentUrl = previewUrl;

            const response = await fetch(`/api/projects/${project.id}/scan-page`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ url: currentUrl, ...(html ? { html } : {}) }),
            });

            const data = await response.json();
            if (!response.ok) throw new Error(data.message || data.error || "Failed to scan page");

            if (data.schema) {
                // If local edits were in-flight, preserve them for fields that match
                let finalSchema: SchemaField[] = data.schema;
                if (isDirtyRef.current && schema.length > 0) {
                    const localMap = new Map(schema.map((f) => [f.id, f]));
                    finalSchema = data.schema.map((scannedField: SchemaField) => {
                        const local = localMap.get(scannedField.id);
                        return local ? { ...scannedField, ...local } : scannedField;
                    });
                }
                setSchema(finalSchema);
                if (typeof data.schemaRevision === "number") {
                    schemaRevisionRef.current = data.schemaRevision;
                }
                const nextIndex = historyIndexRef.current + 1;
                historyIndexRef.current = nextIndex;
                setHistoryIndex(nextIndex);
                setHistory((prev) => {
                    return [...prev.slice(0, nextIndex), finalSchema];
                });
                isDirtyRef.current = false;
                setHasConflict(false);
                setConflictData(null);
                if (typeof window !== "undefined") {
                    try {
                        const cachedStr = localStorage.getItem(`ocms_project_${project.id}`);
                        const cached = cachedStr ? JSON.parse(cachedStr) : {};
                        localStorage.setItem(
                            `ocms_project_${project.id}`,
                            JSON.stringify({
                                ...cached,
                                generatedSchema: finalSchema,
                                schemaRevision: typeof data.schemaRevision === "number" ? data.schemaRevision : schemaRevisionRef.current,
                            })
                        );
                        localStorage.removeItem(`ocms_backup_${project.id}`);
                    } catch {
                        // ignore
                    }
                }
                showToast(data.newFieldsCount ? `Scanned ${data.newFieldsCount} editable field${data.newFieldsCount === 1 ? "" : "s"}.` : "Page scanned, but no editable fields were found.");
            }
        } catch (err: unknown) {
            const errMsg = err instanceof Error ? err.message : "Failed to scan page";
            showToast(errMsg, "error");
        } finally {
            setIsScanning(false);
        }
    }, [project.id, previewUrl, schema, showToast]);

    const handleFieldChange = useCallback((fieldId: string, newValue: string) => {
        setSchema((prev) => {
            const currentField = prev.find((f) => f.id === fieldId);
            if (!currentField || currentField.value === newValue) return prev;

            const next = prev.map((f) => (f.id === fieldId ? { ...f, value: newValue } : f));
            pushHistory(next, fieldId);
            return next;
        });
    }, [pushHistory]);

    const handleModelInjected = useCallback((targetFieldId: string, modelPath: string, assetId?: string) => {
        const inferredAssetId = assetId || modelPath.match(/\/models\/([^/]+)\//)?.[1];
        setSchema((prev) => {
            const hasTarget = prev.some((f) => f.id === targetFieldId);
            let next: SchemaField[];
            if (hasTarget) {
                next = prev.map((f) =>
                    f.id === targetFieldId
                        ? { ...f, type: "3d-model" as const, value: modelPath, ...(inferredAssetId ? { assetId: inferredAssetId } : {}) }
                        : f
                );
            } else {
                const existingModelOrImg = prev.find((f) => f.type === "3d-model") || prev.find((f) => f.type === "image");
                if (existingModelOrImg) {
                    next = prev.map((f) =>
                        f.id === existingModelOrImg.id
                            ? { ...f, type: "3d-model" as const, value: modelPath, ...(inferredAssetId ? { assetId: inferredAssetId } : {}) }
                            : f
                    );
                } else {
                    next = [
                        ...prev,
                        {
                            id: targetFieldId || `model-${Date.now()}`,
                            type: "3d-model" as const,
                            label: "3D Model Asset",
                            value: modelPath,
                            selector: "model-viewer",
                            ...(inferredAssetId ? { assetId: inferredAssetId } : {}),
                        },
                    ];
                }
            }
            pushHistory(next);
            return next;
        });
    }, [pushHistory]);

    useEffect(() => {
        const iframe = iframeRef.current;
        if (!iframe?.contentWindow || !iframeLoaded) return;
        if (previewScriptMode !== "static") return;

        const changesPayload = buildChangesPayload(schema);
        iframe.contentWindow.postMessage(
            { source: "ocms-live-bridge", changes: changesPayload, nonce: previewNonce },
            window.location.origin
        );
    }, [schema, iframeLoaded, buildChangesPayload, previewNonce, previewScriptMode]);

    const schemaRevisionRef = useRef<number>(project.schemaRevision ?? 0);
    const [hasConflict, setHasConflict] = useState(false);
    const [conflictData, setConflictData] = useState<{ serverRevision: number; serverSchema: SchemaField[] } | null>(null);
    const [pendingRecovery, setPendingRecovery] = useState<{ schema: SchemaField[]; revision?: number } | null>(null);

    // Debounced autosave effect for persisting schema edits to database
    useEffect(() => {
        if (!isDirtyRef.current || hasConflict) return;

        const timer = setTimeout(async () => {
            if (!isDirtyRef.current || hasConflict) return;
            try {
                const response = await fetch(`/api/projects/${project.id}/schema`, {
                    method: "PUT",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        schema,
                        clientRevision: schemaRevisionRef.current,
                    }),
                });
                if (response.ok) {
                    const data = await response.json();
                    if (data.schemaRevision !== undefined) {
                        schemaRevisionRef.current = data.schemaRevision;
                    }
                    isDirtyRef.current = false;
                    setHasConflict(false);
                    setConflictData(null);
                    if (typeof window !== "undefined") {
                        try {
                            localStorage.removeItem(`ocms_backup_${project.id}`);
                            const cachedStr = localStorage.getItem(`ocms_project_${project.id}`);
                            const cached = cachedStr ? JSON.parse(cachedStr) : {};
                            localStorage.setItem(
                                `ocms_project_${project.id}`,
                                JSON.stringify({
                                    ...cached,
                                    generatedSchema: schema,
                                    schemaRevision: data.schemaRevision ?? schemaRevisionRef.current,
                                })
                            );
                        } catch {
                            // ignore
                        }
                    }
                } else if (response.status === 409) {
                    const errData = await response.json().catch(() => ({}));
                    console.warn("[Autosave] Conflict detected:", errData.message);
                    const serverRev = typeof errData.serverRevision === "number" ? errData.serverRevision : (schemaRevisionRef.current + 1);
                    const serverSchema: SchemaField[] = Array.isArray(errData.serverSchema) ? errData.serverSchema : [];

                    // Graceful auto-merge attempt:
                    // Preserve local edits, merge non-colliding fields from server, and update base revision
                    const localFieldMap = new Map(schema.map((f) => [f.id, f]));
                    const mergedSchema: SchemaField[] = [...schema];
                    for (const sf of serverSchema) {
                        if (!localFieldMap.has(sf.id)) {
                            mergedSchema.push(sf);
                        }
                    }

                    schemaRevisionRef.current = serverRev;

                    try {
                        const retryResponse = await fetch(`/api/projects/${project.id}/schema`, {
                            method: "PUT",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                                schema: mergedSchema,
                                clientRevision: serverRev,
                            }),
                        });

                        if (retryResponse.ok) {
                            const retryData = await retryResponse.json();
                            if (retryData.schemaRevision !== undefined) {
                                schemaRevisionRef.current = retryData.schemaRevision;
                            }
                            if (mergedSchema.length !== schema.length) {
                                setSchema(mergedSchema);
                            }
                            isDirtyRef.current = false;
                            setHasConflict(false);
                            setConflictData(null);
                            if (typeof window !== "undefined") {
                                try {
                                    localStorage.removeItem(`ocms_backup_${project.id}`);
                                    const cachedStr = localStorage.getItem(`ocms_project_${project.id}`);
                                    const cached = cachedStr ? JSON.parse(cachedStr) : {};
                                    localStorage.setItem(
                                        `ocms_project_${project.id}`,
                                        JSON.stringify({
                                            ...cached,
                                            generatedSchema: mergedSchema,
                                            schemaRevision: retryData.schemaRevision ?? schemaRevisionRef.current,
                                        })
                                    );
                                } catch {
                                    // ignore
                                }
                            }
                            showToast(`Schema synced with server (rev ${retryData.schemaRevision}). Local edits kept.`);
                            return;
                        }
                    } catch (retryErr) {
                        console.warn("[Autosave] Graceful merge retry error:", retryErr);
                    }

                    // If auto-merge retry did not persist, halt autosave loop and present manual resolution actions in banner
                    isDirtyRef.current = false;
                    setConflictData({
                        serverRevision: serverRev,
                        serverSchema,
                    });
                    setHasConflict(true);
                    showToast(
                        `Conflict: Project schema was modified in another session (rev ${serverRev}). Local edits kept.`,
                        "error"
                    );
                } else {
                    console.error("[Autosave] Failed to update project schema");
                }
            } catch (err) {
                console.error("[Autosave] Network error updating schema:", err);
            }
        }, 1500);

        return () => clearTimeout(timer);
    }, [schema, project.id, showToast, hasConflict]);

    // Local storage backup effect
    useEffect(() => {
        if (typeof window === "undefined" || !isDirtyRef.current) return;
        try {
            localStorage.setItem(
                `ocms_backup_${project.id}`,
                JSON.stringify({
                    schema,
                    timestamp: Date.now(),
                    revision: schemaRevisionRef.current,
                })
            );
        } catch {
            // ignore storage full or unavailable
        }
    }, [schema, project.id]);

    // Hydrate project from localStorage if serverless instance has empty schema or missing sourceUrl
    useEffect(() => {
        if (typeof window === "undefined") return;
        try {
            const cachedStr = localStorage.getItem(`ocms_project_${project.id}`);
            if (cachedStr) {
                const cached = JSON.parse(cachedStr);
                if (cached) {
                    if (cached.sourceUrl && !previewUrl) {
                        setPreviewUrl(cached.sourceUrl);
                    }
                    if (cached.githubOwner && !githubOwner) {
                        setGithubOwner(cached.githubOwner);
                    }
                    if (cached.githubRepo && !githubRepo) {
                        setGithubRepo(cached.githubRepo);
                    }
                    if (cached.githubBranch && !githubBranch) {
                        setGithubBranch(cached.githubBranch);
                    }
                    if (cached.targetFilePath && !targetFilePath) {
                        setTargetFilePath(cached.targetFilePath);
                    }
                    if (Array.isArray(cached.generatedSchema) && cached.generatedSchema.length > 0 && schema.length === 0) {
                        setSchema(cached.generatedSchema);
                        setHistory([cached.generatedSchema]);
                    }
                    if (typeof cached.schemaRevision === "number" && cached.schemaRevision > schemaRevisionRef.current) {
                        schemaRevisionRef.current = cached.schemaRevision;
                    }
                }
            }
        } catch (e) {
            console.warn("Failed to hydrate project from localStorage:", e);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [project.id]);

    // Keep cached project synchronized in localStorage
    useEffect(() => {
        if (typeof window === "undefined" || schema.length === 0) return;
        try {
            const cachedStr = localStorage.getItem(`ocms_project_${project.id}`);
            const cached = cachedStr ? JSON.parse(cachedStr) : {};
            localStorage.setItem(
                `ocms_project_${project.id}`,
                JSON.stringify({
                    ...cached,
                    id: project.id,
                    generatedSchema: schema,
                    sourceUrl: previewUrl || cached.sourceUrl,
                    githubOwner: githubOwner || cached.githubOwner,
                    githubRepo: githubRepo || cached.githubRepo,
                    githubBranch: githubBranch || cached.githubBranch,
                    targetFilePath: targetFilePath || cached.targetFilePath,
                    schemaRevision: schemaRevisionRef.current,
                })
            );
        } catch {
            // ignore
        }
    }, [schema, previewUrl, githubOwner, githubRepo, githubBranch, targetFilePath, project.id]);

    // Check for local storage backup on mount
    useEffect(() => {
        if (typeof window === "undefined") return;
        try {
            const rawBackup = localStorage.getItem(`ocms_backup_${project.id}`);
            if (rawBackup) {
                const parsed = JSON.parse(rawBackup);
                if (parsed?.schema && Array.isArray(parsed.schema) && parsed.schema.length > 0) {
                    const currentSig = JSON.stringify(initialSchema);
                    const backupSig = JSON.stringify(parsed.schema);
                    if (currentSig !== backupSig) {
                        setPendingRecovery({
                            schema: parsed.schema,
                            revision: typeof parsed.revision === "number" ? parsed.revision : undefined,
                        });
                    }
                }
            }
        } catch {
            // ignore corrupt backup
        }
    }, [project.id, initialSchema]);

    const handleRestoreBackup = useCallback(() => {
        if (!pendingRecovery) return;
        setSchema(pendingRecovery.schema);
        pushHistory(pendingRecovery.schema);
        if (typeof pendingRecovery.revision === "number" && pendingRecovery.revision > schemaRevisionRef.current) {
            schemaRevisionRef.current = pendingRecovery.revision;
        }
        isDirtyRef.current = true;
        setPendingRecovery(null);
        showToast("Restored unsaved changes from previous session.");
    }, [pendingRecovery, pushHistory, showToast]);

    const handleDiscardBackup = useCallback(() => {
        if (typeof window !== "undefined") {
            try {
                localStorage.removeItem(`ocms_backup_${project.id}`);
            } catch {
                // ignore
            }
        }
        setPendingRecovery(null);
        showToast("Discarded saved session backup.");
    }, [project.id, showToast]);

    const handleForceSaveLocal = useCallback(async () => {
        try {
            const response = await fetch(`/api/projects/${project.id}/schema`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    schema,
                    force: true,
                }),
            });
            if (response.ok) {
                const data = await response.json();
                if (data.schemaRevision !== undefined) {
                    schemaRevisionRef.current = data.schemaRevision;
                }
                isDirtyRef.current = false;
                setHasConflict(false);
                setConflictData(null);
                if (typeof window !== "undefined") {
                    try {
                        localStorage.removeItem(`ocms_backup_${project.id}`);
                        const cachedStr = localStorage.getItem(`ocms_project_${project.id}`);
                        const cached = cachedStr ? JSON.parse(cachedStr) : {};
                        localStorage.setItem(
                            `ocms_project_${project.id}`,
                            JSON.stringify({
                                ...cached,
                                generatedSchema: schema,
                                schemaRevision: data.schemaRevision ?? schemaRevisionRef.current,
                            })
                        );
                    } catch {
                        // ignore
                    }
                }
                showToast(`Saved local edits to server (rev ${data.schemaRevision}).`);
            } else {
                showToast("Failed to overwrite server schema.", "error");
            }
        } catch (err) {
            console.error("Force save error:", err);
            showToast("Network error saving schema.", "error");
        }
    }, [project.id, schema, showToast]);

    const handleAcceptServerSchema = useCallback(() => {
        if (!conflictData || !conflictData.serverSchema) {
            window.location.reload();
            return;
        }
        const serverSchema = conflictData.serverSchema;
        const serverRev = conflictData.serverRevision;
        setSchema(serverSchema);
        pushHistory(serverSchema);
        schemaRevisionRef.current = serverRev;
        isDirtyRef.current = false;
        setHasConflict(false);
        setConflictData(null);
        if (typeof window !== "undefined") {
            try {
                localStorage.removeItem(`ocms_backup_${project.id}`);
                const cachedStr = localStorage.getItem(`ocms_project_${project.id}`);
                const cached = cachedStr ? JSON.parse(cachedStr) : {};
                localStorage.setItem(
                    `ocms_project_${project.id}`,
                    JSON.stringify({
                        ...cached,
                        generatedSchema: serverSchema,
                        schemaRevision: serverRev,
                    })
                );
            } catch {
                // ignore
            }
        }
        showToast(`Updated to server schema (rev ${serverRev}).`);
    }, [conflictData, project.id, pushHistory, showToast]);

    const handleMergeConflict = useCallback(async () => {
        const serverSchema = conflictData?.serverSchema || [];
        const serverRev = conflictData?.serverRevision ?? schemaRevisionRef.current;
        const localFieldMap = new Map(schema.map((f) => [f.id, f]));
        const merged: SchemaField[] = [...schema];
        for (const sf of serverSchema) {
            if (!localFieldMap.has(sf.id)) {
                merged.push(sf);
            }
        }
        setSchema(merged);
        pushHistory(merged);
        schemaRevisionRef.current = serverRev;
        try {
            const response = await fetch(`/api/projects/${project.id}/schema`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    schema: merged,
                    force: true,
                }),
            });
            if (response.ok) {
                const data = await response.json();
                if (data.schemaRevision !== undefined) {
                    schemaRevisionRef.current = data.schemaRevision;
                }
                isDirtyRef.current = false;
                setHasConflict(false);
                setConflictData(null);
                if (typeof window !== "undefined") {
                    try {
                        localStorage.removeItem(`ocms_backup_${project.id}`);
                        const cachedStr = localStorage.getItem(`ocms_project_${project.id}`);
                        const cached = cachedStr ? JSON.parse(cachedStr) : {};
                        localStorage.setItem(
                            `ocms_project_${project.id}`,
                            JSON.stringify({
                                ...cached,
                                generatedSchema: merged,
                                schemaRevision: data.schemaRevision ?? schemaRevisionRef.current,
                            })
                        );
                    } catch {
                        // ignore
                    }
                }
                showToast(`Merged and saved schema (rev ${data.schemaRevision}).`);
            } else {
                showToast("Failed to merge with server schema.", "error");
            }
        } catch {
            showToast("Error saving merged schema.", "error");
        }
    }, [conflictData, project.id, pushHistory, schema, showToast]);

    const broadcastGhostEvent = useCallback((type: "AI_EDIT_START" | "AI_EDIT_END", selector?: string, text?: string) => {
        const iframe = iframeRef.current;
        if (!iframe?.contentWindow || !iframeLoaded) return;
        if (previewScriptMode !== "static") return;

        iframe.contentWindow.postMessage(
            { source: "ocms-editor", type, selector, text, nonce: previewNonce },
            window.location.origin
        );
    }, [iframeLoaded, previewNonce, previewScriptMode]);

    useEffect(() => {
        const handleMessage = async (event: MessageEvent) => {
            if (!isExpectedPreviewMessage({
                event,
                expectedOrigin: window.location.origin,
                expectedSource: iframeRef.current?.contentWindow,
                expectedNonce: previewNonceRef.current,
                scriptMode: previewScriptMode,
            })) return;
            const { source, fieldId, newValue, file, action, value } = event.data;

            try {
                if (source === "ocms-iframe-ready") {
                    setIframeLoaded(true);
                    
                    // Update parent's previewUrl when navigation happens inside iframe
                    const innerUrl = event.data.url;
                    if (innerUrl) {
                        try {
                            const parsed = new URL(innerUrl);
                            const targetUrl = parsed.searchParams.get("url");
                            if (targetUrl && targetUrl !== previewUrl) {
                                setPreviewUrl(targetUrl);
                            }
                        } catch (e) {
                            console.error("[WorkspaceClient] Failed to parse navigated iframe URL:", e);
                        }
                    }

                    if (previewScriptMode === "static") {
                        const changesPayload = buildChangesPayload(schema);
                        iframeRef.current?.contentWindow?.postMessage(
                            { source: "ocms-live-bridge", changes: changesPayload, nonce: previewNonce },
                            window.location.origin
                        );
                    }

                    // If workspace has no editable fields yet, automatically trigger scan
                    if (schema.length === 0 && !hasAutoScannedRef.current) {
                        hasAutoScannedRef.current = true;
                        handleScanPage(false);
                    }
                    return;
                }

                if (source === "ocms-inline-edit") {
                    handleFieldChange(fieldId, newValue);
                }

                if (source === "ocms-inline-add-field" && event.data.field) {
                    const newField = event.data.field;
                    setSchema((prev) => {
                        if (prev.some((f) => f.id === newField.id || (f.selector === newField.selector && f.type === newField.type))) {
                            return prev;
                        }
                        const next = [...prev, newField];
                        const nextIndex = historyIndexRef.current + 1;
                        historyIndexRef.current = nextIndex;
                        setHistoryIndex(nextIndex);
                        setHistory((currentHistory) => {
                            return [...currentHistory.slice(0, nextIndex), next];
                        });
                        return next;
                    });
                }

                if (source === "ocms-doubleclick-image" && event.data.field) {
                    const field = event.data.field;
                    setModalState({
                        field,
                        value: field.value || "",
                        alt: field.alt || "",
                        objectFit: field.objectFit || "cover",
                        borderRadius: field.borderRadius || "none",
                        roughness: field.roughness !== undefined ? field.roughness : 0.5,
                        metalness: field.metalness !== undefined ? field.metalness : 1.0,
                        textureUrl: field.textureUrl || "",
                    });
                }

                if (source === "ocms-model-drop" && file instanceof File) {
                    const targetFieldId =
                        fieldId ||
                        schema.find((f) => f.type === "3d-model")?.id ||
                        schema.find((f) => f.type === "image")?.id ||
                        schema[0]?.id;

                    if (!targetFieldId) return;

                    const formData = new FormData();
                    formData.append("model", file);
                    formData.append("projectId", project.id);

                    const response = await fetch("/api/upload-model", {
                        method: "POST",
                        body: formData,
                    });

                    if (!response.ok) {
                        const errData = await response.json().catch(() => ({}));
                        throw new Error(errData.message || errData.error || `Upload failed with status ${response.status}`);
                    }
                    const asset = await response.json();
                    handleModelInjected(targetFieldId, asset.path || asset.urlHighPoly, asset.id);
                    showToast("3D model uploaded successfully!");
                }

                if (source === "ocms-toolbar-action" && fieldId && value) {
                    const response = await fetch("/api/inline-text-action", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ action, value }),
                    });

                    if (!response.ok) {
                        const errData = await response.json().catch(() => ({}));
                        throw new Error(errData.message || errData.error || `Text formatting failed with status ${response.status}`);
                    }
                    const data = await response.json();
                    if (data.value) {
                        handleFieldChange(fieldId, data.value);
                        showToast(`Text formatting action '${action}' completed!`);
                    }
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                showToast(msg, "error");
            }
        };

        window.addEventListener("message", handleMessage);
        return () => window.removeEventListener("message", handleMessage);
    }, [handleFieldChange, handleModelInjected, handleScanPage, project.id, schema, previewUrl, buildChangesPayload, showToast, previewNonce, previewScriptMode]);

    const handleSchemaReplace = useCallback((newSchema: SchemaField[]) => {
        setSchema(newSchema);
        pushHistory(newSchema);
    }, [pushHistory]);

    const seekHistory = useCallback((percent: number) => {
        if (history.length === 0) return;
        const normalizedPercent = Math.min(100, Math.max(0, percent));
        const index = Math.round((normalizedPercent / 100) * (history.length - 1));
        const snapshot = history[index];
        if (!snapshot) return;
        historyIndexRef.current = index;
        setHistoryIndex(index);
        setSchema(snapshot);
    }, [history]);

    return (
        <div className="fixed inset-0 pt-16 flex flex-col bg-[var(--ocms-bg)] overflow-hidden">
            {/* Session Recovery Banner */}
            {pendingRecovery && (
                <div className="bg-[var(--ocms-yellow)] text-black border-b-[3px] border-black px-4 py-2 flex items-center justify-between text-xs font-bold z-40">
                    <span className="flex items-center gap-2">
                        <span>⚠️</span>
                        <span>Unsaved edits found from a previous session ({pendingRecovery.schema.length} field{pendingRecovery.schema.length === 1 ? "" : "s"}).</span>
                    </span>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={handleRestoreBackup}
                            className="bg-black text-white px-3 py-1 rounded text-xs font-black uppercase hover:bg-slate-800 shadow-[2px_2px_0px_#000]"
                        >
                            Restore Edits
                        </button>
                        <button
                            onClick={handleDiscardBackup}
                            className="bg-white text-black border border-black px-3 py-1 rounded text-xs font-bold uppercase hover:bg-slate-100"
                        >
                            Discard
                        </button>
                    </div>
                </div>
            )}

            {/* Revision Conflict Banner */}
            {hasConflict && (
                <div className="bg-[var(--ocms-rose)] text-black border-b-[3px] border-black px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-bold z-40 animate-slide-down">
                    <span className="flex items-center gap-2">
                        <span>🚨</span>
                        <span>Revision conflict: Server schema was modified in another session (rev {conflictData?.serverRevision ?? "new"}). Your local edits are preserved.</span>
                    </span>
                    <div className="flex items-center gap-2">
                        <button
                            onClick={handleForceSaveLocal}
                            className="bg-black text-white px-3 py-1 rounded text-xs font-black uppercase hover:bg-slate-800 shadow-[2px_2px_0px_#000] active:translate-x-0.5 active:translate-y-0.5 transition-all"
                            title="Overwrite server schema with your current local edits"
                        >
                            Keep My Changes
                        </button>
                        <button
                            onClick={handleMergeConflict}
                            className="bg-[var(--ocms-yellow)] text-black px-3 py-1 rounded text-xs font-black uppercase hover:bg-amber-300 shadow-[2px_2px_0px_#000] active:translate-x-0.5 active:translate-y-0.5 transition-all"
                            title="Combine server fields with your local edits"
                        >
                            Merge Both
                        </button>
                        <button
                            onClick={handleAcceptServerSchema}
                            className="bg-white text-black px-3 py-1 rounded text-xs font-black uppercase hover:bg-slate-100 shadow-[2px_2px_0px_#000] active:translate-x-0.5 active:translate-y-0.5 transition-all"
                            title="Discard local edits and load server version"
                        >
                            Use Server Version
                        </button>
                        <button
                            onClick={() => setHasConflict(false)}
                            className="text-black hover:opacity-75 font-bold px-1.5"
                            title="Dismiss banner"
                        >
                            ✕
                        </button>
                    </div>
                </div>
            )}

            <div className="flex-1 flex flex-col lg:flex-row gap-3 p-3 lg:p-4 lg:gap-4 min-h-0">
                {/* ─── Sidebar Editor Panel ─── */}
                <div className="w-full lg:w-[340px] xl:w-[380px] h-[45vh] lg:h-full min-h-0 border-[3px] border-black lg:rounded-md lg:shadow-[5px_5px_0px_#000] bg-white flex flex-col transition-all duration-300 hover:shadow-[6px_6px_0px_var(--ocms-orange)] hover:translate-x-[-2px] hover:translate-y-[-2px]">
                    <ContentEditor
                        projectId={project.id}
                        schema={schema}
                        initialSchema={initialSchema}
                        onFieldChange={handleFieldChange}
                        onFieldUpdate={handleFieldUpdate}
                        onModelInjected={handleModelInjected}
                        githubOwner={githubOwner}
                        githubRepo={githubRepo}
                        githubBranch={githubBranch}
                        targetFilePath={targetFilePath}
                        onHistorySeek={seekHistory}
                        historyCount={history.length}
                        historyIndex={historyIndex}
                        onHistoryIndexChange={(index) => seekHistory((index / Math.max(history.length - 1, 1)) * 100)}
                        onSchemaReplace={handleSchemaReplace}
                        broadcastGhostEvent={broadcastGhostEvent}
                        previewMessageNonce={previewNonce}
                        previewScriptMode={previewScriptMode}
                        iframeRef={iframeRef}
                        previewUrl={previewUrl}
                        isScanning={isScanning}
                        onScanPage={handleScanPage}
                        openPermissionWizard={() => setShowPermissionWizard(true)}
                    />
                </div>

                {/* ─── Preview Panel ─── */}
                <div className="flex-1 min-h-0 h-[55vh] lg:h-full relative border-[3px] border-black lg:rounded-md lg:shadow-[5px_5px_0px_#000] lg:overflow-hidden transition-all duration-300 hover:shadow-[6px_6px_0px_var(--ocms-orange)] hover:translate-x-[-2px] hover:translate-y-[-2px]">
                    <LivePreview
                        previewUrl={previewUrl}
                        onUrlChange={setPreviewUrl}
                        iframeRef={iframeRef}
                        onLoad={() => setIframeLoaded(true)}
                        projectId={project.id}
                        previewNonce={previewNonce}
                        scriptMode={previewScriptMode}
                        onScriptModeChange={setPreviewScriptMode}
                    />
                </div>
            </div>

            {/* Element Options Modal */}
            {modalState && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
                    <div className="w-full max-w-md bg-[#fcfbf9] border-[4px] border-black rounded-xl shadow-[8px_8px_0px_#000] p-6 text-black relative animate-fade-in">
                        {/* Header */}
                        <div className="flex items-center justify-between pb-4 border-b-2 border-black mb-4">
                            <h3 className="text-base font-black uppercase tracking-tight">
                                ⚙️ {modalState.field.type === "3d-model" ? "3D Model Options" : "Image Options"}
                            </h3>
                            <button
                                onClick={() => setModalState(null)}
                                className="w-8 h-8 flex items-center justify-center border-2 border-black rounded-md bg-white hover:bg-[var(--ocms-orange)] hover:text-white transition-all shadow-[2px_2px_0px_#000] hover:translate-x-[-1px] hover:translate-y-[-1px]"
                            >
                                ✕
                            </button>
                        </div>

                        {/* Body */}
                        <div className="space-y-4">
                            {/* Type Specific Fields */}
                            {modalState.field.type === "image" && (
                                <>
                                    <div className="space-y-1">
                                        <label className="text-[10px] font-black uppercase tracking-wider">Image Source URL</label>
                                        <input
                                            type="text"
                                            value={modalState.value}
                                            onChange={(e) => setModalState(prev => prev ? { ...prev, value: e.target.value } : null)}
                                            className="w-full bg-white border-[3px] border-black rounded-md px-3 py-2 text-xs outline-none focus:shadow-[2px_2px_0px_var(--ocms-cyan)] font-mono font-bold"
                                            placeholder="https://..."
                                        />
                                    </div>
                                    <div className="space-y-1">
                                        <label className="text-[10px] font-black uppercase tracking-wider">Alt Text (SEO)</label>
                                        <input
                                            type="text"
                                            value={modalState.alt}
                                            onChange={(e) => setModalState(prev => prev ? { ...prev, alt: e.target.value } : null)}
                                            className="w-full bg-white border-[3px] border-black rounded-md px-3 py-2 text-xs outline-none focus:shadow-[2px_2px_0px_var(--ocms-cyan)] font-bold"
                                            placeholder="Image description..."
                                        />
                                    </div>
                                    <div className="grid grid-cols-2 gap-3">
                                        <div className="space-y-1">
                                            <label className="text-[10px] font-black uppercase tracking-wider">Object Fit</label>
                                            <select
                                                value={modalState.objectFit}
                                                onChange={(e) => setModalState(prev => prev ? { ...prev, objectFit: e.target.value } : null)}
                                                className="w-full bg-white border-[3px] border-black rounded-md px-3 py-2 text-xs outline-none focus:shadow-[2px_2px_0px_var(--ocms-cyan)] font-bold"
                                            >
                                                <option value="cover">Cover</option>
                                                <option value="contain">Contain</option>
                                                <option value="fill">Fill</option>
                                                <option value="none">None</option>
                                            </select>
                                        </div>
                                        <div className="space-y-1">
                                            <label className="text-[10px] font-black uppercase tracking-wider">Border Corners</label>
                                            <select
                                                value={modalState.borderRadius}
                                                onChange={(e) => setModalState(prev => prev ? { ...prev, borderRadius: e.target.value } : null)}
                                                className="w-full bg-white border-[3px] border-black rounded-md px-3 py-2 text-xs outline-none focus:shadow-[2px_2px_0px_var(--ocms-cyan)] font-bold"
                                            >
                                                <option value="none">Sharp (None)</option>
                                                <option value="4px">Rounded Small</option>
                                                <option value="8px">Rounded Medium</option>
                                                <option value="16px">Rounded Large</option>
                                                <option value="9999px">Circle (Full)</option>
                                            </select>
                                        </div>
                                    </div>
                                </>
                            )}

                            {modalState.field.type === "3d-model" && (
                                <>
                                    <div className="space-y-1">
                                        <label className="text-[10px] font-black uppercase tracking-wider">3D Model Path (.glb)</label>
                                        <input
                                            type="text"
                                            value={modalState.value}
                                            onChange={(e) => setModalState(prev => prev ? { ...prev, value: e.target.value } : null)}
                                            className="w-full bg-white border-[3px] border-black rounded-md px-3 py-2 text-xs outline-none focus:shadow-[2px_2px_0px_var(--ocms-orange)] font-mono font-bold"
                                            placeholder="/models/..."
                                        />
                                    </div>

                                    {/* Presets Grid */}
                                    <div className="space-y-2">
                                        <label className="text-[10px] font-black uppercase tracking-wider block">Material Presets</label>
                                        <div className="grid grid-cols-2 gap-2">
                                            {PBR_PRESETS.map((preset) => (
                                                <button
                                                    key={preset.name}
                                                    type="button"
                                                    onClick={() => {
                                                        setModalState(prev => prev ? {
                                                            ...prev,
                                                            roughness: preset.roughness,
                                                            metalness: preset.metalness,
                                                            textureUrl: preset.textureUrl
                                                        } : null);
                                                    }}
                                                    className="flex items-center gap-2 p-2 border-[2.5px] border-black rounded-md bg-white hover:bg-slate-50 active:translate-x-[1px] active:translate-y-[1px] shadow-[2px_2px_0px_#000] active:shadow-none transition-all text-left"
                                                >
                                                    <span
                                                        className="w-4 h-4 rounded-full border border-black shrink-0"
                                                        style={{
                                                            backgroundColor: preset.previewColor,
                                                            backgroundImage: `url("${preset.textureUrl}")`,
                                                            backgroundSize: 'cover'
                                                        }}
                                                    />
                                                    <span className="text-[9px] font-black uppercase tracking-tight">{preset.name}</span>
                                                </button>
                                            ))}
                                        </div>
                                    </div>

                                    {/* Sliders */}
                                    <div className="grid grid-cols-2 gap-3 pt-1">
                                        <div className="space-y-1">
                                            <div className="flex justify-between items-center text-[10px] font-black uppercase">
                                                <span>Roughness</span>
                                                <span className="bg-[var(--ocms-yellow)] px-1 border border-black rounded-[2px]">{modalState.roughness.toFixed(2)}</span>
                                            </div>
                                            <input
                                                type="range"
                                                min="0"
                                                max="1"
                                                step="0.05"
                                                value={modalState.roughness}
                                                onChange={(e) => setModalState(prev => prev ? { ...prev, roughness: parseFloat(e.target.value) } : null)}
                                                className="w-full h-2 bg-white border-2 border-black rounded-full accent-black cursor-pointer"
                                            />
                                        </div>
                                        <div className="space-y-1">
                                            <div className="flex justify-between items-center text-[10px] font-black uppercase">
                                                <span>Metalness</span>
                                                <span className="bg-[var(--ocms-blue)] text-black px-1 border border-black rounded-[2px]">{modalState.metalness.toFixed(2)}</span>
                                            </div>
                                            <input
                                                type="range"
                                                min="0"
                                                max="1"
                                                step="0.05"
                                                value={modalState.metalness}
                                                onChange={(e) => setModalState(prev => prev ? { ...prev, metalness: parseFloat(e.target.value) } : null)}
                                                className="w-full h-2 bg-white border-2 border-black rounded-full accent-black cursor-pointer"
                                            />
                                        </div>
                                    </div>

                                    <div className="space-y-1">
                                        <label className="text-[10px] font-black uppercase tracking-wider">Texture URL (Optional Override)</label>
                                        <input
                                            type="text"
                                            value={modalState.textureUrl}
                                            onChange={(e) => setModalState(prev => prev ? { ...prev, textureUrl: e.target.value } : null)}
                                            className="w-full bg-white border-[3px] border-black rounded-md px-3 py-2 text-[9px] outline-none focus:shadow-[2px_2px_0px_var(--ocms-orange)] font-mono font-bold"
                                            placeholder="data:image/svg+xml;..."
                                        />
                                    </div>
                                </>
                            )}
                        </div>

                        {/* Footer */}
                        <div className="flex justify-end gap-3 mt-6 pt-4 border-t-2 border-black">
                            <button
                                type="button"
                                onClick={() => setModalState(null)}
                                className="px-4 py-2 border-[3px] border-black rounded-md bg-white font-black text-xs uppercase shadow-[3px_3px_0px_#000] hover:bg-slate-100 transition-all hover:translate-x-[-1px] hover:translate-y-[-1px]"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={handleSaveModal}
                                className="px-4 py-2 border-[3px] border-black rounded-md bg-[var(--ocms-yellow)] font-black text-xs uppercase shadow-[3px_3px_0px_#000] hover:bg-[var(--ocms-orange)] hover:text-white transition-all hover:translate-x-[-1px] hover:translate-y-[-1px]"
                            >
                                Save Changes
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Custom Neobrutalist Toast Notification */}
            {toast && (
                <div className="fixed bottom-4 right-4 z-50 animate-slide-up">
                    <div className={`px-4 py-3 border-[3px] border-black rounded-md shadow-[4px_4px_0px_#000] font-black text-xs uppercase flex items-center gap-3 ${
                        toast.type === "error" ? "bg-[var(--ocms-rose)] text-black" : "bg-[var(--ocms-green)] text-black"
                    }`}>
                        <span>{toast.type === "error" ? "⚠️" : "⚡"}</span>
                        <span>{toast.message}</span>
                        <button onClick={() => setToast(null)} className="ml-2 font-bold hover:opacity-75">✕</button>
                    </div>
                </div>
            )}

            {showPermissionWizard && (
                <PermissionWizard
                    projectId={project.id}
                    currentOwner={githubOwner}
                    currentRepo={githubRepo}
                    currentBranch={githubBranch}
                    currentFilePath={targetFilePath}
                    onClose={() => setShowPermissionWizard(false)}
                    onSetupCompleted={(data) => {
                        setGithubOwner(data.githubOwner);
                        setGithubRepo(data.githubRepo);
                        setGithubBranch(data.githubBranch);
                        setTargetFilePath(data.targetFilePath);
                    }}
                />
            )}
        </div>
    );
}
