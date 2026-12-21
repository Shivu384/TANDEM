"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { useCreateBlockNote } from "@blocknote/react";
import { withCollaboration } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/shadcn";
import "@blocknote/shadcn/style.css";
import type * as Y from "yjs";
import type { WebsocketProvider } from "y-websocket";
import { Calendar, Plus, Tag, Trash2, User as UserIcon, X } from "lucide-react";
import type { WorkspaceMember } from "@/lib/types";
import {
  deleteCard,
  getOrCreateCardDescription,
  type KanbanCard,
  updateCard,
} from "@/lib/kanban-model";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Separator } from "@/components/ui/separator";

function CardDescriptionEditor({
  doc,
  cardId,
  provider,
  user,
  editable,
  onLocalChange,
}: {
  doc: Y.Doc;
  cardId: string;
  provider: WebsocketProvider;
  user: { id: string; name: string; color: string };
  editable: boolean;
  onLocalChange: () => void;
}) {
  const { resolvedTheme } = useTheme();
  const fragment = React.useMemo(() => getOrCreateCardDescription(doc, cardId), [doc, cardId]);

  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        provider,
        fragment,
        user,
        showCursorLabels: "activity",
      },
    }),
    [doc, cardId, provider, fragment, user.id, user.name, user.color],
  );

  return (
    <div className="min-h-40 rounded-md border bg-background py-2">
      <BlockNoteView
        editor={editor}
        editable={editable}
        theme={resolvedTheme === "dark" ? "dark" : "light"}
        onChange={() => {
          if (editable) onLocalChange();
        }}
      />
    </div>
  );
}

export function CardDetailDrawer({
  doc,
  provider,
  user,
  card,
  members,
  editable,
  onClose,
  onLocalChange,
  extraFooter,
}: {
  doc: Y.Doc;
  provider: WebsocketProvider;
  user: { id: string; name: string; color: string };
  card: KanbanCard | null;
  members: WorkspaceMember[];
  editable: boolean;
  onClose: () => void;
  onLocalChange: () => void;
  extraFooter?: React.ReactNode;
}) {
  const [title, setTitle] = React.useState("");
  const [newLabel, setNewLabel] = React.useState("");

  React.useEffect(() => {
    if (card) {
      setTitle(card.title);
    }
  }, [card]);

  function commitTitle() {
    if (!card || !editable) return;
    const clean = title.trim();
    if (!clean) {
      setTitle(card.title);
      return;
    }
    if (clean !== card.title) {
      updateCard(doc, card.id, { title: clean });
      onLocalChange();
    }
  }

  function addLabel(e: React.FormEvent) {
    e.preventDefault();
    if (!card || !editable) return;
    const label = newLabel.trim();
    if (!label) return;
    if (!card.labels.includes(label)) {
      updateCard(doc, card.id, { labels: [...card.labels, label] });
      onLocalChange();
    }
    setNewLabel("");
  }

  function removeLabel(label: string) {
    if (!card || !editable) return;
    updateCard(doc, card.id, { labels: card.labels.filter((l) => l !== label) });
    onLocalChange();
  }

  return (
    <Sheet open={Boolean(card)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="flex w-full flex-col overflow-y-auto sm:max-w-lg">
        {card ? (
          <>
            <SheetHeader className="space-y-2 pr-6">
              <SheetTitle className="sr-only">Card details</SheetTitle>
              {editable ? (
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  onBlur={commitTitle}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  aria-label="Card title"
                  className="w-full bg-transparent text-lg font-semibold outline-none placeholder:text-muted-foreground"
                  placeholder="Card title"
                />
              ) : (
                <h2 className="text-lg font-semibold">{card.title}</h2>
              )}
              <SheetDescription className="text-xs">
                Created {new Date(card.createdAt).toLocaleString()}
              </SheetDescription>
            </SheetHeader>

            <div className="mt-4 space-y-5">
              {/* Metadata grid */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <UserIcon className="size-3.5" />
                    Assignee
                  </Label>
                  <Select
                    value={card.assigneeId ?? "unassigned"}
                    disabled={!editable}
                    onValueChange={(v) => {
                      updateCard(doc, card.id, {
                        assigneeId: !v || v === "unassigned" ? null : v,
                      });
                      onLocalChange();
                    }}
                  >
                    <SelectTrigger className="h-8 w-full text-xs">
                      <SelectValue placeholder="Unassigned" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned">Unassigned</SelectItem>
                      {members.map((m) => (
                        <SelectItem key={m.user_id} value={m.user_id}>
                          {m.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="grid gap-1.5">
                  <Label
                    htmlFor="card-due-date"
                    className="flex items-center gap-1.5 text-xs text-muted-foreground"
                  >
                    <Calendar className="size-3.5" />
                    Due date
                  </Label>
                  <Input
                    id="card-due-date"
                    type="date"
                    className="h-8 text-xs"
                    disabled={!editable}
                    value={card.dueDate ?? ""}
                    onChange={(e) => {
                      updateCard(doc, card.id, { dueDate: e.target.value || null });
                      onLocalChange();
                    }}
                  />
                </div>
              </div>

              {/* Labels */}
              <div className="space-y-2">
                <Label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Tag className="size-3.5" />
                  Labels
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  {card.labels.length === 0 ? (
                    <span className="text-xs text-muted-foreground">No labels</span>
                  ) : (
                    card.labels.map((label) => (
                      <Badge key={label} variant="secondary" className="gap-1 text-xs">
                        {label}
                        {editable ? (
                          <button
                            type="button"
                            onClick={() => removeLabel(label)}
                            aria-label={`Remove label ${label}`}
                            className="hover:text-destructive"
                          >
                            <X className="size-3" />
                          </button>
                        ) : null}
                      </Badge>
                    ))
                  )}
                </div>
                {editable ? (
                  <form onSubmit={addLabel} className="flex gap-1.5">
                    <Input
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder="Add label…"
                      className="h-8 text-xs"
                      maxLength={32}
                    />
                    <Button type="submit" size="sm" variant="outline">
                      <Plus className="size-3.5" />
                      Add
                    </Button>
                  </form>
                ) : null}
              </div>

              {/* Collaborative description */}
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Description</Label>
                <CardDescriptionEditor
                  doc={doc}
                  cardId={card.id}
                  provider={provider}
                  user={user}
                  editable={editable}
                  onLocalChange={onLocalChange}
                />
              </div>

              {extraFooter ? (
                <>
                  <Separator />
                  {extraFooter}
                </>
              ) : null}

              {editable ? (
                <>
                  <Separator />
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => {
                        deleteCard(doc, card.id);
                        onLocalChange();
                        onClose();
                      }}
                    >
                      <Trash2 className="size-3.5" />
                      Delete card
                    </Button>
                  </div>
                </>
              ) : null}
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
