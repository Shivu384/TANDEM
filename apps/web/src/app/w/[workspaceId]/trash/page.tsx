"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { FileText, KanbanSquare, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { queryKeys, useTrash, useWorkspace } from "@/lib/queries";
import { canEdit } from "@/components/app-shell/doc-utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function TrashPage() {
  const params = useParams<{ workspaceId: string }>();
  const queryClient = useQueryClient();
  const workspaceId = params.workspaceId;

  const workspace = useWorkspace(workspaceId);
  const trash = useTrash(workspaceId);
  const editable = canEdit(workspace.data?.role);

  const [pendingDeleteId, setPendingDeleteId] = React.useState<string | null>(null);
  const pendingDoc = trash.data?.find((d) => d.id === pendingDeleteId);

  async function handleRestore(docId: string) {
    try {
      await api.documents.restore(docId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.favorites(workspaceId) }),
      ]);
      toast.success("Page restored");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to restore page");
    }
  }

  async function handleDeleteForever() {
    if (!pendingDeleteId) return;
    try {
      await api.documents.deleteForever(pendingDeleteId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) });
      toast.success("Page permanently deleted");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to delete page");
    } finally {
      setPendingDeleteId(null);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-6 md:p-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Trash</h1>
        <p className="text-sm text-muted-foreground">
          Restore deleted pages or remove them permanently.
        </p>
      </div>

      {trash.isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : (trash.data?.length ?? 0) === 0 ? (
        <Card className="border-dashed">
          <CardHeader className="items-center text-center">
            <div className="mb-1 flex size-10 items-center justify-center rounded-lg bg-muted">
              <Trash2 className="size-5 text-muted-foreground" />
            </div>
            <CardTitle className="text-base">Trash is empty</CardTitle>
            <CardDescription>Pages moved to trash will appear here.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="divide-y rounded-lg border">
          {(trash.data ?? []).map((doc) => (
            <div
              key={doc.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="flex min-w-0 items-center gap-3">
                <span className="shrink-0 text-lg leading-none">
                  {doc.icon ? (
                    doc.icon
                  ) : doc.type === "board" ? (
                    <KanbanSquare className="size-4 text-muted-foreground" />
                  ) : (
                    <FileText className="size-4 text-muted-foreground" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{doc.title}</span>
                    <Badge variant="secondary" className="text-[10px] capitalize">
                      {doc.type}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Trashed {doc.trashed_at ? new Date(doc.trashed_at).toLocaleString() : ""}
                  </p>
                </div>
              </div>

              {editable ? (
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => void handleRestore(doc.id)}>
                    <RotateCcw className="size-3.5" />
                    Restore
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => setPendingDeleteId(doc.id)}
                  >
                    <Trash2 className="size-3.5" />
                    Delete forever
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      )}

      <AlertDialog
        open={Boolean(pendingDeleteId)}
        onOpenChange={(open) => {
          if (!open) setPendingDeleteId(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete permanently?</AlertDialogTitle>
            <AlertDialogDescription>
              &ldquo;{pendingDoc?.title ?? "This page"}&rdquo; and its nested subpages will be
              permanently deleted. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void handleDeleteForever()}>
              Delete forever
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
