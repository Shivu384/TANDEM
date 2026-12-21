"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Download,
  FileText,
  History,
  KanbanSquare,
  MessageSquare,
  RotateCcw,
  Smile,
  Star,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { queryKeys, useDocument, useMe, useMembers } from "@/lib/queries";
import { useCollabDoc } from "@/hooks/use-doc-collab";
import { useCollabContext } from "@/components/collab/collab-context";
import { canEdit, QUICK_EMOJIS } from "@/components/app-shell/doc-utils";
import { boardToCSV, downloadTextFile, sanitizeFilename } from "@/lib/export-utils";
import { readCards, readColumns } from "@/lib/kanban-model";
import { ActivityPanel } from "@/components/activity/activity-panel";
import { CommentsPanel } from "@/components/comments/comments-panel";
import { VersionsPanel } from "@/components/versions/versions-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";

const CollaborativeDocEditor = dynamic(
  () =>
    import("@/components/editor/collaborative-doc-editor").then(
      (mod) => mod.CollaborativeDocEditor,
    ),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-3 rounded-lg border p-6">
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    ),
  },
);

const KanbanBoard = dynamic(
  () => import("@/components/board/kanban-board").then((mod) => mod.KanbanBoard),
  {
    ssr: false,
    loading: () => (
      <div className="flex gap-3">
        <Skeleton className="h-72 w-72 rounded-xl" />
        <Skeleton className="h-72 w-72 rounded-xl" />
        <Skeleton className="h-72 w-72 rounded-xl" />
      </div>
    ),
  },
);

function DocumentPageInner() {
  const params = useParams<{ workspaceId: string; docId: string }>();
  const searchParams = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { workspaceId, docId } = params;
  const threadParam = searchParams.get("thread");

  const me = useMe();
  const membersQuery = useMembers(workspaceId);
  const docQuery = useDocument(docId);
  const detail = docQuery.data;
  const doc = detail?.document;
  const editable = canEdit(detail?.role);
  const isTrashed = Boolean(doc?.trashed_at);
  const isCollabActive = Boolean(doc && !isTrashed);

  const collabUser = React.useMemo(
    () => (me.data ? { id: me.data.id, name: me.data.name } : null),
    [me.data],
  );

  const collab = useCollabDoc({
    docId,
    user: collabUser,
    enabled: isCollabActive,
  });

  const { setState: setCollabState, clear: clearCollabState } = useCollabContext();

  React.useEffect(() => {
    if (!isCollabActive) {
      clearCollabState();
      return;
    }
    setCollabState({
      docId,
      status: collab.status,
      localReady: collab.localReady,
      peers: collab.peers,
    });
  }, [
    isCollabActive,
    docId,
    collab.status,
    collab.localReady,
    collab.peers,
    setCollabState,
    clearCollabState,
  ]);

  React.useEffect(() => {
    return () => clearCollabState();
  }, [clearCollabState]);

  const [title, setTitle] = React.useState("");
  const [iconOpen, setIconOpen] = React.useState(false);
  const [customIcon, setCustomIcon] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [versionsOpen, setVersionsOpen] = React.useState(false);
  const [commentsOpen, setCommentsOpen] = React.useState(Boolean(threadParam));
  const [commentAnchor, setCommentAnchor] = React.useState<string | undefined>(undefined);
  const [activityOpen, setActivityOpen] = React.useState(false);

  React.useEffect(() => {
    if (threadParam) {
      setCommentsOpen(true);
    }
  }, [threadParam]);

  React.useEffect(() => {
    if (doc) setTitle(doc.title);
  }, [doc]);

  // Preload comment counts for board cards.
  const openThreadsQuery = useQuery({
    queryKey: ["document", docId, "comments", "open"],
    queryFn: async () => (await api.comments.list(docId, "open")).threads,
    enabled: Boolean(doc && doc.type === "board" && !isTrashed),
  });

  const commentCounts = React.useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of openThreadsQuery.data ?? []) {
      counts[t.anchor_id] = (counts[t.anchor_id] ?? 0) + 1;
    }
    return counts;
  }, [openThreadsQuery.data]);

  async function savePatch(patch: { title?: string; icon?: string }, successMessage?: string) {
    if (!doc || !editable) return;
    setSaving(true);
    try {
      const { document: updated } = await api.documents.update(doc.id, patch);
      queryClient.setQueryData(queryKeys.document(doc.id), (prev: typeof detail) =>
        prev ? { ...prev, document: updated } : prev,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.favorites(workspaceId) }),
      ]);
      if (successMessage) toast.success(successMessage);
    } catch (err) {
      setTitle(doc.title);
      toast.error(err instanceof ApiError ? err.message : "Failed to save changes");
    } finally {
      setSaving(false);
    }
  }

  function handleTitleCommit() {
    if (!doc) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setTitle(doc.title);
      toast.error("Title cannot be empty");
      return;
    }
    if (trimmed !== doc.title) {
      void savePatch({ title: trimmed }, "Title updated");
    }
  }

  async function handleToggleFavorite() {
    if (!doc || !detail) return;
    try {
      if (detail.is_favorite) {
        await api.favorites.remove(doc.id);
        toast.success("Removed from favorites");
      } else {
        await api.favorites.add(doc.id);
        toast.success("Added to favorites");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.document(doc.id) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.favorites(workspaceId) }),
      ]);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to update favorite");
    }
  }

  async function handleTrash() {
    if (!doc) return;
    try {
      await api.documents.trash(doc.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.favorites(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.document(doc.id) }),
      ]);
      toast.success("Moved to trash");
      router.push(`/w/${workspaceId}/trash`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to move to trash");
    }
  }

  async function handleRestore() {
    if (!doc) return;
    try {
      await api.documents.restore(doc.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.document(doc.id) }),
      ]);
      toast.success("Restored from trash");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to restore page");
    }
  }

  function handleExportBoardCSV() {
    if (!doc || !collab.doc) return;
    const csv = boardToCSV(readColumns(collab.doc), readCards(collab.doc), membersQuery.data ?? []);
    downloadTextFile(sanitizeFilename(doc.title, "csv"), csv, "text/csv;charset=utf-8");
    toast.success("Board exported as CSV");
  }

  React.useEffect(() => {
    if (collab.sessionExpired) {
      toast.error("Your session has expired. Please sign in again.");
      router.replace(`/login?next=/w/${workspaceId}/d/${docId}`);
    }
  }, [collab.sessionExpired, router, workspaceId, docId]);

  if (collab.docDeleted) {
    return (
      <div className="mx-auto flex w-full max-w-lg flex-col items-center gap-4 p-12 text-center">
        <h1 className="text-lg font-semibold">This document was deleted</h1>
        <p className="text-sm text-muted-foreground">
          Another collaborator permanently deleted this page while it was open.
        </p>
        <Button variant="outline" onClick={() => router.push(`/w/${workspaceId}`)}>
          Back to workspace
        </Button>
      </div>
    );
  }

  if (docQuery.isLoading) {
    return (
      <div className="mx-auto w-full max-w-3xl space-y-6 p-6 md:p-12">
        <div className="flex items-center gap-3">
          <Skeleton className="size-12 rounded-lg" />
          <Skeleton className="h-10 flex-1" />
        </div>
        <Skeleton className="h-64 w-full rounded-xl" />
      </div>
    );
  }

  if (docQuery.error || !doc) {
    return (
      <div className="mx-auto flex w-full max-w-lg flex-col items-center gap-4 p-12 text-center">
        <h1 className="text-lg font-semibold">Page unavailable</h1>
        <p className="text-sm text-muted-foreground">
          {docQuery.error instanceof ApiError
            ? docQuery.error.message
            : "This document could not be loaded."}
        </p>
        <Button variant="outline" onClick={() => router.push(`/w/${workspaceId}`)}>
          Back to workspace
        </Button>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-1 flex-col gap-6 p-6 md:p-10",
        doc.type === "board" ? "max-w-full" : "max-w-4xl",
      )}
    >
      {isTrashed ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-sm">
          <span className="text-destructive">This page is in Trash.</span>
          {editable ? (
            <Button size="sm" variant="outline" onClick={() => void handleRestore()}>
              <RotateCcw className="size-3.5" />
              Restore page
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {editable && !isTrashed ? (
            <Popover open={iconOpen} onOpenChange={setIconOpen}>
              <PopoverTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    className="size-12 shrink-0 text-3xl"
                    aria-label="Change icon"
                  >
                    {doc.icon ? doc.icon : <Smile className="size-6 text-muted-foreground" />}
                  </Button>
                }
              />
              <PopoverContent align="start" className="w-64 space-y-3">
                <div className="grid grid-cols-6 gap-1">
                  {QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      className="flex size-8 items-center justify-center rounded-md text-lg hover:bg-muted"
                      onClick={() => {
                        setIconOpen(false);
                        void savePatch({ icon: emoji }, "Icon updated");
                      }}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
                <form
                  className="flex gap-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setIconOpen(false);
                    void savePatch({ icon: customIcon.trim() }, "Icon updated");
                    setCustomIcon("");
                  }}
                >
                  <Input
                    value={customIcon}
                    onChange={(e) => setCustomIcon(e.target.value)}
                    placeholder="Custom emoji…"
                    className="h-8 text-xs"
                    maxLength={8}
                  />
                  <Button type="submit" size="sm" variant="secondary">
                    Set
                  </Button>
                </form>
                {doc.icon ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full text-xs text-muted-foreground"
                    onClick={() => {
                      setIconOpen(false);
                      void savePatch({ icon: "" }, "Icon cleared");
                    }}
                  >
                    Remove icon
                  </Button>
                ) : null}
              </PopoverContent>
            </Popover>
          ) : (
            <div className="flex size-12 shrink-0 items-center justify-center text-3xl">
              {doc.icon ? (
                doc.icon
              ) : doc.type === "board" ? (
                <KanbanSquare className="size-6 text-muted-foreground" />
              ) : (
                <FileText className="size-6 text-muted-foreground" />
              )}
            </div>
          )}

          <div className="min-w-0 flex-1">
            {editable && !isTrashed ? (
              <input
                type="text"
                aria-label="Document title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={handleTitleCommit}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                }}
                maxLength={200}
                className="w-full bg-transparent text-3xl font-bold tracking-tight outline-none placeholder:text-muted-foreground/60"
                placeholder="Untitled"
              />
            ) : (
              <h1 className="truncate text-3xl font-bold tracking-tight">{doc.title}</h1>
            )}
            <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
              <Badge variant="secondary" className="text-[10px] capitalize">
                {doc.type}
              </Badge>
              <span>Updated {new Date(doc.updated_at).toLocaleString()}</span>
              {saving ? <span>• Saving…</span> : null}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!isTrashed && doc.type === "board" && collab.doc ? (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Export CSV"
              onClick={handleExportBoardCSV}
            >
              <Download className="size-4" />
            </Button>
          ) : null}
          {!isTrashed ? (
            <>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Comments"
                onClick={() => {
                  setCommentAnchor(undefined);
                  setCommentsOpen(true);
                }}
              >
                <MessageSquare className="size-4" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Activity feed"
                onClick={() => setActivityOpen(true)}
              >
                <Activity className="size-4" />
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Version history"
                onClick={() => setVersionsOpen(true)}
              >
                <History className="size-4" />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={detail.is_favorite ? "Remove from favorites" : "Add to favorites"}
            onClick={() => void handleToggleFavorite()}
          >
            <Star className={cn("size-4", detail.is_favorite && "fill-amber-400 text-amber-400")} />
          </Button>
          {editable && !isTrashed ? (
            <Button
              size="icon-sm"
              variant="ghost"
              className="text-muted-foreground hover:text-destructive"
              aria-label="Move to trash"
              onClick={() => void handleTrash()}
            >
              <Trash2 className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>

      {!isTrashed ? (
        collab.doc && collab.provider && collabUser ? (
          doc.type === "board" ? (
            <KanbanBoard
              doc={collab.doc}
              provider={collab.provider}
              user={{
                id: collabUser.id,
                name: collabUser.name,
                color: collab.userColor,
              }}
              role={detail.role}
              editable={editable}
              members={membersQuery.data ?? []}
              peers={collab.peers}
              onLocalChange={collab.notifyTyping}
              onActiveCardChange={collab.setActiveCardId}
              commentCounts={commentCounts}
              renderCardComments={(cardId) => (
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground">
                    {commentCounts[cardId] ?? 0} open comment thread(s)
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setCommentAnchor(cardId);
                      setCommentsOpen(true);
                    }}
                  >
                    <MessageSquare className="size-3" />
                    Open comments
                  </Button>
                </div>
              )}
            />
          ) : (
            <CollaborativeDocEditor
              doc={collab.doc}
              provider={collab.provider}
              user={{
                id: collabUser.id,
                name: collabUser.name,
                color: collab.userColor,
              }}
              editable={editable}
              role={detail.role}
              docTitle={doc.title}
              onLocalChange={collab.notifyTyping}
            />
          )
        ) : (
          <div className="space-y-3 rounded-lg border p-6">
            <Skeleton className="h-6 w-2/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        )
      ) : (
        <Card className="min-h-72 border-dashed bg-muted/20">
          <CardHeader className="items-center pt-12 text-center">
            <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-muted">
              {doc.type === "board" ? (
                <KanbanSquare className="size-5 text-muted-foreground" />
              ) : (
                <FileText className="size-5 text-muted-foreground" />
              )}
            </div>
            <CardTitle className="text-base">Restore to edit</CardTitle>
            <CardDescription className="max-w-sm">
              Restore this page from trash to resume collaborative editing.
            </CardDescription>
          </CardHeader>
          <CardContent />
        </Card>
      )}

      <VersionsPanel
        open={versionsOpen}
        onOpenChange={setVersionsOpen}
        docId={doc.id}
        docType={doc.type}
        ydoc={collab.doc}
        editable={editable}
      />

      <CommentsPanel
        open={commentsOpen}
        onOpenChange={setCommentsOpen}
        docId={doc.id}
        role={detail.role}
        currentUserId={collabUser?.id ?? ""}
        members={membersQuery.data ?? []}
        defaultAnchorId={commentAnchor}
        highlightedThreadId={threadParam}
      />

      <ActivityPanel open={activityOpen} onOpenChange={setActivityOpen} docId={doc.id} />
    </div>
  );
}

export default function DocumentPage() {
  return (
    <React.Suspense
      fallback={
        <div className="mx-auto w-full max-w-3xl space-y-6 p-6 md:p-12">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-64 w-full rounded-xl" />
        </div>
      }
    >
      <DocumentPageInner />
    </React.Suspense>
  );
}
