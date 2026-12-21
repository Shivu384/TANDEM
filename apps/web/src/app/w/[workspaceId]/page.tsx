"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { FilePlus2, FileText, KanbanSquare, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { queryKeys, useDocumentTree, useWorkspace } from "@/lib/queries";
import type { DocumentType } from "@/lib/types";
import { canEdit, flattenTree } from "@/components/app-shell/doc-utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function WorkspaceHomePage() {
  const params = useParams<{ workspaceId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const workspaceId = params.workspaceId;

  const workspace = useWorkspace(workspaceId);
  const tree = useDocumentTree(workspaceId);
  const editable = canEdit(workspace.data?.role);
  const [creating, setCreating] = React.useState<DocumentType | null>(null);

  const flatDocs = React.useMemo(() => flattenTree(tree.data ?? []), [tree.data]);

  async function handleCreate(type: DocumentType) {
    setCreating(type);
    try {
      const { document } = await api.documents.create(workspaceId, {
        type,
        title: type === "board" ? "Untitled board" : "Untitled",
        icon: type === "board" ? "📋" : "📄",
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) });
      toast.success(type === "board" ? "Board created" : "Document created");
      router.push(`/w/${workspaceId}/d/${document.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create page");
    } finally {
      setCreating(null);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 p-6 md:p-10">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {workspace.data?.workspace.name ?? "Workspace"}
          </h1>
          <p className="text-sm text-muted-foreground">
            Create docs and kanban boards, nest pages, and collaborate with your team.
          </p>
        </div>
        {editable ? (
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => void handleCreate("doc")} disabled={creating !== null}>
              {creating === "doc" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <FilePlus2 className="size-4" />
              )}
              New doc
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void handleCreate("board")}
              disabled={creating !== null}
            >
              {creating === "board" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <KanbanSquare className="size-4" />
              )}
              New board
            </Button>
          </div>
        ) : null}
      </div>

      {tree.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : flatDocs.length === 0 ? (
        <Card className="border-dashed">
          <CardHeader className="items-center text-center">
            <CardTitle className="text-base">No pages yet</CardTitle>
            <CardDescription>
              {editable
                ? "Start by creating your first document or kanban board."
                : "Ask a workspace editor to create the first document."}
            </CardDescription>
          </CardHeader>
          {editable ? (
            <CardContent className="flex justify-center gap-2">
              <Button size="sm" onClick={() => void handleCreate("doc")}>
                <FilePlus2 className="size-4" />
                Create doc
              </Button>
              <Button size="sm" variant="outline" onClick={() => void handleCreate("board")}>
                <KanbanSquare className="size-4" />
                Create board
              </Button>
            </CardContent>
          ) : null}
        </Card>
      ) : (
        <div className="space-y-3">
          <h2 className="text-sm font-medium text-muted-foreground">Pages ({flatDocs.length})</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {flatDocs.map((doc) => (
              <Link key={doc.id} href={`/w/${workspaceId}/d/${doc.id}`} className="group block">
                <Card className="h-full transition-colors group-hover:bg-muted/40">
                  <CardHeader className="space-y-2 pb-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xl leading-none">
                        {doc.icon ? (
                          doc.icon
                        ) : doc.type === "board" ? (
                          <KanbanSquare className="size-5 text-muted-foreground" />
                        ) : (
                          <FileText className="size-5 text-muted-foreground" />
                        )}
                      </span>
                      <Badge variant="secondary" className="text-[10px] capitalize">
                        {doc.type}
                      </Badge>
                    </div>
                    <CardTitle className="truncate text-sm font-medium">{doc.title}</CardTitle>
                    <CardDescription className="text-xs">
                      Updated {new Date(doc.updated_at).toLocaleDateString()}
                    </CardDescription>
                  </CardHeader>
                </Card>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
