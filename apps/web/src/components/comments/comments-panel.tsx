"use client";

import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Loader2,
  MessageSquare,
  Pencil,
  RotateCcw,
  Send,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { api, API_BASE_URL, ApiError } from "@/lib/api";
import {
  extractUUID,
  type CommentItem,
  type CommentThread,
  type Role,
  type WorkspaceMember,
} from "@/lib/types";
import { initials } from "@/components/app-shell/doc-utils";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "cn";

function MentionTextarea({
  value,
  onChange,
  placeholder,
  members,
  onMentionSelect,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  members: WorkspaceMember[];
  onMentionSelect: (userId: string) => void;
}) {
  const match = value.match(/@([a-zA-Z0-9._-]*)$/);
  const query = match ? match[1].toLowerCase() : null;
  const suggestions =
    query !== null
      ? members
          .filter(
            (m) => m.name.toLowerCase().includes(query) || m.email.toLowerCase().includes(query),
          )
          .slice(0, 5)
      : [];

  return (
    <div className="relative">
      <Textarea
        rows={2}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="text-xs"
      />
      {suggestions.length > 0 ? (
        <div className="absolute right-0 bottom-full left-0 z-20 mb-1 overflow-hidden rounded-md border bg-popover shadow-md">
          {suggestions.map((m) => (
            <button
              key={m.user_id}
              type="button"
              onClick={() => {
                onChange(value.replace(/@[a-zA-Z0-9._-]*$/, `@${m.name} `));
                onMentionSelect(m.user_id);
              }}
              className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-accent"
            >
              <Avatar className="size-5">
                <AvatarFallback className="text-[9px]">{initials(m.name)}</AvatarFallback>
              </Avatar>
              <span className="font-medium">{m.name}</span>
              <span className="truncate text-muted-foreground">{m.email}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function CommentsPanel({
  open,
  onOpenChange,
  docId,
  role,
  currentUserId,
  members,
  defaultAnchorId,
  highlightedThreadId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  docId: string;
  role: Role;
  currentUserId: string;
  members: WorkspaceMember[];
  defaultAnchorId?: string;
  highlightedThreadId?: string | null;
}) {
  const queryClient = useQueryClient();
  const canComment = role === "owner" || role === "editor" || role === "commenter";

  const [filter, setFilter] = React.useState<"open" | "resolved" | "all">("open");
  const [anchorInput, setAnchorInput] = React.useState(defaultAnchorId ?? "doc");
  const [newBody, setNewBody] = React.useState("");
  const [newMentions, setNewMentions] = React.useState<string[]>([]);
  const [replyDrafts, setReplyDrafts] = React.useState<Record<string, string>>({});
  const [replyMentions, setReplyMentions] = React.useState<Record<string, string[]>>({});
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [editDraft, setEditDraft] = React.useState("");
  const [submitting, setSubmitting] = React.useState(false);

  React.useEffect(() => {
    if (defaultAnchorId) setAnchorInput(defaultAnchorId);
  }, [defaultAnchorId]);

  const threadsQuery = useQuery({
    queryKey: ["document", docId, "comments", filter],
    queryFn: async () => (await api.comments.list(docId, filter)).threads,
    enabled: open && Boolean(docId),
  });

  // Live updates via SSE backed by Redis doc:<docId> pub/sub channel.
  React.useEffect(() => {
    if (!open || !docId) return;
    const es = new EventSource(`${API_BASE_URL}/api/v1/documents/${docId}/events`, {
      withCredentials: true,
    });
    const onEvent = () => {
      void queryClient.invalidateQueries({ queryKey: ["document", docId, "comments"] });
    };
    es.addEventListener("doc_event", onEvent);
    return () => {
      es.removeEventListener("doc_event", onEvent);
      es.close();
    };
  }, [open, docId, queryClient]);

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["document", docId, "comments"] }),
      queryClient.invalidateQueries({ queryKey: ["document", docId, "activity"] }),
    ]);
  }

  async function handleCreateThread(e: React.FormEvent) {
    e.preventDefault();
    if (!newBody.trim()) return;
    setSubmitting(true);
    try {
      await api.comments.create(docId, {
        anchor_id: anchorInput.trim() || "doc",
        body: newBody.trim(),
        mentioned_user_ids: newMentions,
      });
      setNewBody("");
      setNewMentions([]);
      await refresh();
      toast.success("Comment posted");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to post comment");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReply(threadId: string) {
    const body = (replyDrafts[threadId] ?? "").trim();
    if (!body) return;
    try {
      await api.comments.reply(docId, threadId, {
        body,
        mentioned_user_ids: replyMentions[threadId] ?? [],
      });
      setReplyDrafts((prev) => ({ ...prev, [threadId]: "" }));
      setReplyMentions((prev) => ({ ...prev, [threadId]: [] }));
      await refresh();
      toast.success("Reply posted");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to post reply");
    }
  }

  async function handleSaveEdit(commentId: string) {
    if (!editDraft.trim()) return;
    try {
      await api.comments.update(commentId, editDraft.trim());
      setEditingId(null);
      await refresh();
      toast.success("Comment updated");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to update comment");
    }
  }

  async function handleDelete(commentId: string) {
    try {
      await api.comments.delete(commentId);
      await refresh();
      toast.success("Comment deleted");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to delete comment");
    }
  }

  async function handleToggleResolve(thread: CommentThread) {
    try {
      if (thread.resolved_at) {
        await api.comments.reopen(docId, thread.id);
        toast.success("Thread reopened");
      } else {
        await api.comments.resolve(docId, thread.id);
        toast.success("Thread resolved");
      }
      await refresh();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to update thread");
    }
  }

  function renderComment(comment: CommentItem) {
    const authorId = extractUUID(comment.author_id);
    const isMine = authorId === currentUserId;
    return (
      <div key={comment.id} className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Avatar className="size-5">
              <AvatarFallback className="text-[9px]">
                {initials(comment.author_name)}
              </AvatarFallback>
            </Avatar>
            <span className="text-xs font-medium">{comment.author_name || "Unknown"}</span>
            <span className="text-[10px] text-muted-foreground">
              {new Date(comment.created_at).toLocaleString()}
            </span>
          </div>
          {isMine && canComment ? (
            <div className="flex items-center gap-0.5">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Edit comment"
                onClick={() => {
                  setEditingId(comment.id);
                  setEditDraft(comment.body);
                }}
              >
                <Pencil className="size-3" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                className="text-muted-foreground hover:text-destructive"
                aria-label="Delete comment"
                onClick={() => void handleDelete(comment.id)}
              >
                <Trash2 className="size-3" />
              </Button>
            </div>
          ) : null}
        </div>
        {editingId === comment.id ? (
          <div className="space-y-1.5 pl-6">
            <Textarea
              rows={2}
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              className="text-xs"
            />
            <div className="flex gap-1">
              <Button size="xs" onClick={() => void handleSaveEdit(comment.id)}>
                Save
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setEditingId(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <p className="pl-6 whitespace-pre-wrap text-xs leading-relaxed text-foreground/90">
            {comment.body}
          </p>
        )}
      </div>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <MessageSquare className="size-4" />
            Comments
          </SheetTitle>
          <SheetDescription>
            Anchored discussions with @mentions. Updates sync live.
          </SheetDescription>
        </SheetHeader>

        <Tabs value={filter} onValueChange={(v) => setFilter((v as typeof filter) ?? "open")}>
          <TabsList className="w-full">
            <TabsTrigger value="open" className="flex-1">
              Open
            </TabsTrigger>
            <TabsTrigger value="resolved" className="flex-1">
              Resolved
            </TabsTrigger>
            <TabsTrigger value="all" className="flex-1">
              All
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {canComment ? (
          <form onSubmit={handleCreateThread} className="space-y-2 rounded-lg border p-3">
            <Input
              value={anchorInput}
              onChange={(e) => setAnchorInput(e.target.value)}
              placeholder="Anchor (block or card id)"
              className="h-7 text-xs"
            />
            <MentionTextarea
              value={newBody}
              onChange={setNewBody}
              placeholder="Write a comment… type @ to mention a member"
              members={members}
              onMentionSelect={(uid) =>
                setNewMentions((prev) => (prev.includes(uid) ? prev : [...prev, uid]))
              }
            />
            <div className="flex justify-end">
              <Button type="submit" size="xs" disabled={submitting || !newBody.trim()}>
                {submitting ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Send className="size-3" />
                )}
                Post
              </Button>
            </div>
          </form>
        ) : (
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            Viewers cannot add or edit comments.
          </p>
        )}

        <div className="space-y-3">
          {threadsQuery.isLoading ? (
            <>
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </>
          ) : (threadsQuery.data?.length ?? 0) === 0 ? (
            <p className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">
              No {filter === "all" ? "" : `${filter} `}comments yet.
            </p>
          ) : (
            (threadsQuery.data ?? []).map((thread) => (
              <div
                key={thread.id}
                className={cn(
                  "space-y-3 rounded-lg border p-3",
                  highlightedThreadId === thread.id && "border-primary ring-2 ring-primary/30",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {thread.anchor_id}
                  </Badge>
                  {canComment ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => void handleToggleResolve(thread)}
                    >
                      {thread.resolved_at ? (
                        <>
                          <RotateCcw className="size-3" />
                          Reopen
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="size-3" />
                          Resolve
                        </>
                      )}
                    </Button>
                  ) : null}
                </div>

                <div className="space-y-2.5">{thread.comments.map((c) => renderComment(c))}</div>

                {canComment ? (
                  <div className="space-y-1.5 border-t pt-2">
                    <MentionTextarea
                      value={replyDrafts[thread.id] ?? ""}
                      onChange={(next) =>
                        setReplyDrafts((prev) => ({ ...prev, [thread.id]: next }))
                      }
                      placeholder="Reply…"
                      members={members}
                      onMentionSelect={(uid) =>
                        setReplyMentions((prev) => {
                          const cur = prev[thread.id] ?? [];
                          return {
                            ...prev,
                            [thread.id]: cur.includes(uid) ? cur : [...cur, uid],
                          };
                        })
                      }
                    />
                    <div className="flex justify-end">
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={!(replyDrafts[thread.id] ?? "").trim()}
                        onClick={() => void handleReply(thread.id)}
                      >
                        Reply
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
