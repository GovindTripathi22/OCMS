import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthorizedUser } from "@/auth";
import { prisma, ensureDatabaseTables } from "@/lib/prisma";
import { Plus, FolderOpen, Globe, GitBranch, ArrowRight } from "lucide-react";

export const dynamic = "force-dynamic";

export default async function WorkspaceDashboardPage() {
    await ensureDatabaseTables();
    const userId = await getAuthorizedUser();

    if (!userId) {
        redirect("/auth/signin");
    }

    const projects = await prisma.project.findMany({
        where: { userId },
        orderBy: { updatedAt: "desc" },
        select: {
            id: true,
            name: true,
            sourceUrl: true,
            githubOwner: true,
            githubRepo: true,
            githubBranch: true,
            targetFilePath: true,
            updatedAt: true,
            generatedSchema: true,
        },
    });

    return (
        <main className="min-h-screen bg-[var(--ocms-bg)] pt-24 pb-16 px-4 sm:px-6 lg:px-8">
            <div className="max-w-5xl mx-auto">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 mb-8 border-b-[3px] border-black">
                    <div>
                        <span className="inline-block text-[10px] font-black uppercase tracking-widest px-2.5 py-1 bg-[var(--ocms-yellow)] border-2 border-black rounded shadow-[2px_2px_0px_#000] mb-2">
                            Workspace
                        </span>
                        <h1 className="text-3xl font-black tracking-tight text-black uppercase">
                            Your Projects
                        </h1>
                        <p className="text-sm font-bold text-slate-700 mt-1">
                            Select an existing workspace or connect a new site to start visual editing.
                        </p>
                    </div>
                    <Link
                        href="/workspace/new"
                        className="inline-flex items-center justify-center gap-2 px-5 py-3 bg-[var(--ocms-yellow)] hover:bg-[var(--ocms-orange)] hover:text-white text-black font-black text-xs uppercase tracking-wider border-[3px] border-black rounded-md shadow-[4px_4px_0px_#000] hover:translate-x-[-2px] hover:translate-y-[-2px] hover:shadow-[6px_6px_0px_#000] transition-all shrink-0"
                    >
                        <Plus className="w-4 h-4" />
                        New Project
                    </Link>
                </div>

                {projects.length === 0 ? (
                    <div className="bg-white border-[3px] border-black rounded-lg p-10 text-center shadow-[6px_6px_0px_#000]">
                        <div className="w-14 h-14 mx-auto mb-4 rounded-md bg-[var(--ocms-blue)] border-[3px] border-black flex items-center justify-center shadow-[3px_3px_0px_#000]">
                            <FolderOpen className="w-7 h-7 text-black" />
                        </div>
                        <h2 className="text-xl font-black text-black uppercase">
                            No projects yet
                        </h2>
                        <p className="text-sm font-bold text-slate-700 mt-2 max-w-md mx-auto">
                            Create your first project by entering any website URL or linking a GitHub repository.
                        </p>
                        <Link
                            href="/workspace/new"
                            className="inline-flex items-center gap-2 mt-6 px-6 py-3 bg-[var(--ocms-green)] text-black font-black text-xs uppercase tracking-wider border-[3px] border-black rounded-md shadow-[4px_4px_0px_#000] hover:bg-[var(--ocms-yellow)] hover:translate-x-[-2px] hover:translate-y-[-2px] transition-all"
                        >
                            <Plus className="w-4 h-4" />
                            Create Your First Project
                        </Link>
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                        {projects.map((project) => {
                            const fieldCount = Array.isArray(project.generatedSchema)
                                ? project.generatedSchema.length
                                : 0;
                            return (
                                <Link
                                    key={project.id}
                                    href={`/workspace/${project.id}`}
                                    className="group block bg-white border-[3px] border-black rounded-lg p-5 shadow-[5px_5px_0px_#000] hover:translate-x-[-2px] hover:translate-y-[-2px] hover:shadow-[7px_7px_0px_var(--ocms-orange)] transition-all"
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <h2 className="text-lg font-black text-black truncate group-hover:text-[var(--ocms-orange)] transition-colors">
                                            {project.name}
                                        </h2>
                                        <span className="shrink-0 text-[10px] font-black uppercase px-2 py-0.5 bg-[var(--ocms-green)] border-2 border-black rounded">
                                            {fieldCount} field{fieldCount === 1 ? "" : "s"}
                                        </span>
                                    </div>

                                    <div className="mt-3 space-y-1.5 text-xs font-mono font-bold text-slate-700">
                                        {project.sourceUrl && (
                                            <div className="flex items-center gap-2 truncate">
                                                <Globe className="w-3.5 h-3.5 shrink-0 text-black" />
                                                <span className="truncate">{project.sourceUrl}</span>
                                            </div>
                                        )}
                                        {project.githubOwner && project.githubRepo && (
                                            <div className="flex items-center gap-2 truncate">
                                                <GitBranch className="w-3.5 h-3.5 shrink-0 text-black" />
                                                <span className="truncate">
                                                    {project.githubOwner}/{project.githubRepo}@{project.githubBranch}
                                                </span>
                                            </div>
                                        )}
                                    </div>

                                    <div className="mt-4 pt-3 border-t-2 border-black/15 flex items-center justify-between text-[11px] font-black uppercase text-black">
                                        <span className="text-slate-600 font-mono font-bold">
                                            Updated {new Date(project.updatedAt).toLocaleDateString()}
                                        </span>
                                        <span className="inline-flex items-center gap-1 group-hover:translate-x-1 transition-transform">
                                            Open <ArrowRight className="w-3.5 h-3.5" />
                                        </span>
                                    </div>
                                </Link>
                            );
                        })}
                    </div>
                )}
            </div>
        </main>
    );
}
