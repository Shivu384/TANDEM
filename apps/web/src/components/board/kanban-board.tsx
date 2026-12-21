"use client";

import * as React from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type * as Y from "yjs";
import type { WebsocketProvider } from "y-websocket";
import {
  Calendar,
  Eye,
  Filter,
  GripVertical,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Redo2,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import type { Role, WorkspaceMember } from "@/lib/types";
import type { CollabPeer } from "@/components/collab/collab-context";
import {
  createBoardUndoManager,
  createCard,
  createColumn,
  deleteColumn,
  getCardsMap,
  getColumnsMap,
  moveCard,
  moveColumn,
  readCards,
  readColumns,
  renameColumn,
  seedDefaultColumnsIfEmpty,
  type KanbanCard,
  type KanbanColumn,
} from "@/lib/kanban-model";
import { initials } from "@/components/app-shell/doc-utils";
import { CardDetailDrawer } from "@/components/board/card-detail-drawer";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";

function SortableCard({
  card,
  membersById,
  viewers,
  commentCount,
  editable,
  onClick,
}: {
  card: KanbanCard;
  membersById: Map<string, WorkspaceMember>;
  viewers: CollabPeer[];
  commentCount: number;
  editable: boolean;
  onClick: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `card:${card.id}`,
    data: { type: "card", card },
    disabled: !editable,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const assignee = card.assigneeId ? membersById.get(card.assigneeId) : undefined;

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      onClick={onClick}
      className={cn(
        "group cursor-pointer rounded-lg border bg-card p-3 text-left shadow-xs transition-colors hover:border-ring/50",
        isDragging && "opacity-40",
      )}
    >
      <p className="text-sm font-medium leading-snug">{card.title}</p>

      {card.labels.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1">
          {card.labels.map((label) => (
            <Badge key={label} variant="secondary" className="px-1.5 py-0 text-[10px]">
              {label}
            </Badge>
          ))}
        </div>
      ) : null}

      <div className="mt-2.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          {card.dueDate ? (
            <span className="inline-flex items-center gap-1 text-[11px]">
              <Calendar className="size-3" />
              {card.dueDate}
            </span>
          ) : null}
          {commentCount > 0 ? (
            <span className="inline-flex items-center gap-1 text-[11px]">
              <MessageSquare className="size-3" />
              {commentCount}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-1">
          {viewers.length > 0 ? (
            <div className="flex -space-x-1">
              {viewers.slice(0, 3).map((peer) => (
                <Tooltip key={peer.clientId}>
                  <TooltipTrigger
                    render={
                      <Avatar className="size-5 ring-2 ring-card">
                        <AvatarFallback
                          className="text-[9px] font-medium text-white"
                          style={{ backgroundColor: peer.color }}
                        >
                          {initials(peer.name)}
                        </AvatarFallback>
                      </Avatar>
                    }
                  />
                  <TooltipContent>{peer.name} is viewing</TooltipContent>
                </Tooltip>
              ))}
            </div>
          ) : null}

          {assignee ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Avatar className="size-5">
                    <AvatarFallback className="text-[9px] font-medium">
                      {initials(assignee.name)}
                    </AvatarFallback>
                  </Avatar>
                }
              />
              <TooltipContent>Assigned to {assignee.name}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function SortableColumn({
  column,
  cards,
  membersById,
  peers,
  commentCounts,
  editable,
  onSelectCard,
  onAddCard,
  onRenameColumn,
  onDeleteColumn,
}: {
  column: KanbanColumn;
  cards: KanbanCard[];
  membersById: Map<string, WorkspaceMember>;
  peers: CollabPeer[];
  commentCounts: Record<string, number>;
  editable: boolean;
  onSelectCard: (cardId: string) => void;
  onAddCard: (columnId: string, title: string) => void;
  onRenameColumn: (columnId: string, title: string) => void;
  onDeleteColumn: (columnId: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `col:${column.id}`,
    data: { type: "column", column },
    disabled: !editable,
  });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const [editingTitle, setEditingTitle] = React.useState(false);
  const [titleDraft, setTitleDraft] = React.useState(column.title);
  const [addingCard, setAddingCard] = React.useState(false);
  const [newCardTitle, setNewCardTitle] = React.useState("");

  React.useEffect(() => {
    setTitleDraft(column.title);
  }, [column.title]);

  function commitTitle() {
    setEditingTitle(false);
    const clean = titleDraft.trim();
    if (clean && clean !== column.title) {
      onRenameColumn(column.id, clean);
    } else {
      setTitleDraft(column.title);
    }
  }

  function submitQuickCard(e: React.FormEvent) {
    e.preventDefault();
    const clean = newCardTitle.trim();
    if (!clean) return;
    onAddCard(column.id, clean);
    setNewCardTitle("");
    setAddingCard(false);
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "flex w-72 shrink-0 flex-col rounded-xl border bg-muted/35 p-2.5",
        isDragging && "opacity-50",
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-1 px-1">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {editable ? (
            <button
              type="button"
              {...attributes}
              {...listeners}
              aria-label={`Reorder column ${column.title}`}
              className="cursor-grab text-muted-foreground hover:text-foreground active:cursor-grabbing"
            >
              <GripVertical className="size-3.5" />
            </button>
          ) : null}
          {editingTitle && editable ? (
            <Input
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitTitle();
                if (e.key === "Escape") {
                  setTitleDraft(column.title);
                  setEditingTitle(false);
                }
              }}
              className="h-6 px-1.5 text-xs font-semibold"
            />
          ) : (
            <button
              type="button"
              className="truncate text-xs font-semibold tracking-tight hover:underline"
              onClick={() => editable && setEditingTitle(true)}
            >
              {column.title}
            </button>
          )}
          <span className="text-[11px] tabular-nums text-muted-foreground">{cards.length}</span>
        </div>

        {editable ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button size="icon-xs" variant="ghost" aria-label={`Column menu ${column.title}`}>
                  <MoreHorizontal className="size-3.5" />
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onClick={() => setEditingTitle(true)}>Rename</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={() => onDeleteColumn(column.id)}>
                <Trash2 className="size-3.5" />
                Delete column
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <SortableContext
        items={cards.map((c) => `card:${c.id}`)}
        strategy={verticalListSortingStrategy}
      >
        <div className="flex min-h-12 flex-1 flex-col gap-2">
          {cards.map((card) => {
            const viewers = peers.filter((p) => !p.isSelf && p.activeCardId === card.id);
            return (
              <SortableCard
                key={card.id}
                card={card}
                membersById={membersById}
                viewers={viewers}
                commentCount={commentCounts[card.id] ?? 0}
                editable={editable}
                onClick={() => onSelectCard(card.id)}
              />
            );
          })}
        </div>
      </SortableContext>

      {editable ? (
        addingCard ? (
          <form onSubmit={submitQuickCard} className="mt-2 space-y-1.5">
            <Input
              autoFocus
              value={newCardTitle}
              onChange={(e) => setNewCardTitle(e.target.value)}
              placeholder="Card title…"
              className="h-8 bg-background text-xs"
            />
            <div className="flex items-center gap-1">
              <Button type="submit" size="xs">
                Add
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setAddingCard(false);
                  setNewCardTitle("");
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="mt-2 justify-start text-muted-foreground"
            onClick={() => setAddingCard(true)}
          >
            <Plus className="size-3.5" />
            Add card
          </Button>
        )
      ) : null}
    </div>
  );
}

export interface KanbanBoardProps {
  doc: Y.Doc;
  provider: WebsocketProvider;
  user: { id: string; name: string; color: string };
  role: Role;
  editable: boolean;
  members: WorkspaceMember[];
  peers: CollabPeer[];
  onLocalChange: () => void;
  onActiveCardChange: (cardId: string | null) => void;
  commentCounts?: Record<string, number>;
  renderCardComments?: (cardId: string) => React.ReactNode;
}

export function KanbanBoard({
  doc,
  provider,
  user,
  role,
  editable,
  members,
  peers,
  onLocalChange,
  onActiveCardChange,
  commentCounts = {},
  renderCardComments,
}: KanbanBoardProps) {
  const [columns, setColumns] = React.useState<KanbanColumn[]>(() => readColumns(doc));
  const [cards, setCards] = React.useState<KanbanCard[]>(() => readCards(doc));
  const [selectedCardId, setSelectedCardId] = React.useState<string | null>(null);
  const [labelFilter, setLabelFilter] = React.useState<string>("all");
  const [assigneeFilter, setAssigneeFilter] = React.useState<string>("all");
  const [addingCol, setAddingCol] = React.useState(false);
  const [newColTitle, setNewColTitle] = React.useState("");
  const [activeDragCard, setActiveDragCard] = React.useState<KanbanCard | null>(null);

  const undoManagerRef = React.useRef<Y.UndoManager | null>(null);
  const [canUndo, setCanUndo] = React.useState(false);
  const [canRedo, setCanRedo] = React.useState(false);

  const membersById = React.useMemo(() => new Map(members.map((m) => [m.user_id, m])), [members]);

  // Sync Yjs maps to React state and seed defaults once on an empty board after initial sync.
  React.useEffect(() => {
    const refresh = () => {
      setColumns(readColumns(doc));
      setCards(readCards(doc));
    };
    const colsMap = getColumnsMap(doc);
    const cardsMap = getCardsMap(doc);
    colsMap.observeDeep(refresh);
    cardsMap.observeDeep(refresh);

    const onSync = (synced: boolean) => {
      if (synced && editable) {
        seedDefaultColumnsIfEmpty(doc);
      }
      refresh();
    };
    provider.on("sync", onSync);
    if (provider.synced && editable) {
      seedDefaultColumnsIfEmpty(doc);
    }
    refresh();

    const um = createBoardUndoManager(doc);
    undoManagerRef.current = um;
    const syncStack = () => {
      setCanUndo(um.canUndo());
      setCanRedo(um.canRedo());
    };
    um.on("stack-item-added", syncStack);
    um.on("stack-item-popped", syncStack);
    um.on("stack-cleared", syncStack);
    syncStack();

    return () => {
      colsMap.unobserveDeep(refresh);
      cardsMap.unobserveDeep(refresh);
      provider.off("sync", onSync);
      um.off("stack-item-added", syncStack);
      um.off("stack-item-popped", syncStack);
      um.off("stack-cleared", syncStack);
      um.destroy();
      undoManagerRef.current = null;
    };
  }, [doc, provider, editable]);

  // Keyboard shortcuts for per-user board undo/redo (when not focused inside an input/editor).
  React.useEffect(() => {
    if (!editable) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        undoManagerRef.current?.undo();
      } else if ((e.key.toLowerCase() === "z" && e.shiftKey) || e.key.toLowerCase() === "y") {
        e.preventDefault();
        undoManagerRef.current?.redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [editable]);

  React.useEffect(() => {
    onActiveCardChange(selectedCardId);
    return () => onActiveCardChange(null);
  }, [selectedCardId, onActiveCardChange]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const allLabels = React.useMemo(() => {
    const set = new Set<string>();
    for (const c of cards) {
      for (const l of c.labels) set.add(l);
    }
    return [...set].sort();
  }, [cards]);

  const filteredCards = React.useMemo(() => {
    return cards.filter((c) => {
      if (labelFilter !== "all" && !c.labels.includes(labelFilter)) return false;
      if (assigneeFilter === "unassigned" && c.assigneeId !== null) return false;
      if (
        assigneeFilter !== "all" &&
        assigneeFilter !== "unassigned" &&
        c.assigneeId !== assigneeFilter
      ) {
        return false;
      }
      return true;
    });
  }, [cards, labelFilter, assigneeFilter]);

  function handleDragStart(event: DragStartEvent) {
    const data = event.active.data.current;
    if (data?.type === "card") {
      setActiveDragCard(data.card as KanbanCard);
    }
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveDragCard(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const activeStr = String(active.id);
    const overStr = String(over.id);

    if (activeStr.startsWith("col:") && overStr.startsWith("col:")) {
      const colId = activeStr.slice(4);
      const targetColId = overStr.slice(4);
      const targetIdx = columns.findIndex((c) => c.id === targetColId);
      if (targetIdx !== -1) {
        moveColumn(doc, colId, targetIdx);
        onLocalChange();
      }
      return;
    }

    if (activeStr.startsWith("card:")) {
      const cardId = activeStr.slice(5);
      if (overStr.startsWith("col:")) {
        const targetColId = overStr.slice(4);
        const targetLen = cards.filter((c) => c.columnId === targetColId && c.id !== cardId).length;
        moveCard(doc, cardId, targetColId, targetLen);
        onLocalChange();
        return;
      }
      if (overStr.startsWith("card:")) {
        const overCardId = overStr.slice(5);
        const overCard = cards.find((c) => c.id === overCardId);
        if (!overCard) return;
        const targetSiblings = cards.filter(
          (c) => c.columnId === overCard.columnId && c.id !== cardId,
        );
        const overIdx = targetSiblings.findIndex((c) => c.id === overCardId);
        moveCard(doc, cardId, overCard.columnId, overIdx === -1 ? targetSiblings.length : overIdx);
        onLocalChange();
      }
    }
  }

  function submitNewColumn(e: React.FormEvent) {
    e.preventDefault();
    const clean = newColTitle.trim();
    if (!clean) return;
    createColumn(doc, clean);
    onLocalChange();
    setNewColTitle("");
    setAddingCol(false);
  }

  const selectedCard = selectedCardId ? (cards.find((c) => c.id === selectedCardId) ?? null) : null;

  return (
    <div className="flex flex-1 flex-col gap-4">
      {!editable ? (
        <div className="flex items-center gap-2 rounded-lg border bg-muted/50 px-3.5 py-2 text-xs text-muted-foreground">
          <Eye className="size-3.5 shrink-0" />
          <span>
            You have <strong className="font-medium capitalize text-foreground">{role}</strong>{" "}
            access. This board is read-only.
          </span>
        </div>
      ) : null}

      {/* Filter & undo bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Filter className="size-3.5" />
            <span>Filter:</span>
          </div>
          <Select value={labelFilter} onValueChange={(v) => setLabelFilter(v ?? "all")}>
            <SelectTrigger className="h-7 w-36 text-xs">
              <SelectValue placeholder="All labels" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All labels</SelectItem>
              {allLabels.map((l) => (
                <SelectItem key={l} value={l}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={assigneeFilter} onValueChange={(v) => setAssigneeFilter(v ?? "all")}>
            <SelectTrigger className="h-7 w-40 text-xs">
              <SelectValue placeholder="All assignees" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All assignees</SelectItem>
              <SelectItem value="unassigned">Unassigned</SelectItem>
              {members.map((m) => (
                <SelectItem key={m.user_id} value={m.user_id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {labelFilter !== "all" || assigneeFilter !== "all" ? (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setLabelFilter("all");
                setAssigneeFilter("all");
              }}
            >
              <X className="size-3" />
              Clear
            </Button>
          ) : null}
        </div>

        {editable ? (
          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={!canUndo}
                    onClick={() => undoManagerRef.current?.undo()}
                    aria-label="Undo board change"
                  >
                    <Undo2 className="size-3.5" />
                  </Button>
                }
              />
              <TooltipContent>Undo your board change (Ctrl/Cmd+Z)</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={!canRedo}
                    onClick={() => undoManagerRef.current?.redo()}
                    aria-label="Redo board change"
                  >
                    <Redo2 className="size-3.5" />
                  </Button>
                }
              />
              <TooltipContent>Redo your board change (Ctrl/Cmd+Shift+Z)</TooltipContent>
            </Tooltip>
          </div>
        ) : null}
      </div>

      {/* Board columns */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCorners}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <div className="flex items-start gap-3 overflow-x-auto pb-6">
          <SortableContext
            items={columns.map((c) => `col:${c.id}`)}
            strategy={horizontalListSortingStrategy}
          >
            {columns.map((col) => (
              <SortableColumn
                key={col.id}
                column={col}
                cards={filteredCards.filter((c) => c.columnId === col.id)}
                membersById={membersById}
                peers={peers}
                commentCounts={commentCounts}
                editable={editable}
                onSelectCard={setSelectedCardId}
                onAddCard={(columnId, title) => {
                  createCard(doc, columnId, title);
                  onLocalChange();
                }}
                onRenameColumn={(columnId, title) => {
                  renameColumn(doc, columnId, title);
                  onLocalChange();
                }}
                onDeleteColumn={(columnId) => {
                  deleteColumn(doc, columnId);
                  onLocalChange();
                }}
              />
            ))}
          </SortableContext>

          {editable ? (
            addingCol ? (
              <form
                onSubmit={submitNewColumn}
                className="w-72 shrink-0 space-y-2 rounded-xl border bg-muted/25 p-3"
              >
                <Input
                  autoFocus
                  value={newColTitle}
                  onChange={(e) => setNewColTitle(e.target.value)}
                  placeholder="Column title…"
                  className="h-8 bg-background text-xs"
                />
                <div className="flex gap-1">
                  <Button type="submit" size="xs">
                    Add column
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      setAddingCol(false);
                      setNewColTitle("");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <Button
                variant="outline"
                size="sm"
                className="h-10 w-60 shrink-0 justify-start border-dashed"
                onClick={() => setAddingCol(true)}
              >
                <Plus className="size-4" />
                Add column
              </Button>
            )
          ) : null}
        </div>

        <DragOverlay>
          {activeDragCard ? (
            <div className="w-72 rounded-lg border bg-card p-3 shadow-lg">
              <p className="text-sm font-medium">{activeDragCard.title}</p>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>

      <CardDetailDrawer
        doc={doc}
        provider={provider}
        user={user}
        card={selectedCard}
        members={members}
        editable={editable}
        onClose={() => setSelectedCardId(null)}
        onLocalChange={onLocalChange}
        extraFooter={
          selectedCard && renderCardComments ? renderCardComments(selectedCard.id) : undefined
        }
      />
    </div>
  );
}
