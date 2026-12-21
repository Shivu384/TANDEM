"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronRight,
  ChevronsUpDown,
  FilePlus2,
  FileText,
  KanbanSquare,
  Layers,
  Loader2,
  MoreHorizontal,
  Plus,
  Settings,
  Star,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import {
  queryKeys,
  useDocumentTree,
  useFavorites,
  useWorkspace,
  useWorkspaces,
} from "@/lib/queries";
import type { DocumentNode, DocumentType } from "@/lib/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarRail,
} from "@/components/ui/sidebar";
import { canEdit, collectSubtreeIds } from "@/components/app-shell/doc-utils";
import { cn } from "cn";

export function AppSidebar() {
  const params = useParams<{ workspaceId: string; docId?: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();

  const workspaceId = params.workspaceId;
  const activeDocId = params.docId;

  const workspaces = useWorkspaces();
  const workspace = useWorkspace(workspaceId);
  const tree = useDocumentTree(workspaceId);
  const favorites = useFavorites(workspaceId);

  const editable = canEdit(workspace.data?.role);
  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set());
  const [draggingId, setDraggingId] = React.useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = React.useState<string | "ROOT" | null>(null);
  const [createWsOpen, setCreateWsOpen] = React.useState(false);
  const [newWsName, setNewWsName] = React.useState("");
  const [creatingWs, setCreatingWs] = React.useState(false);
  const [creatingDoc, setCreatingDoc] = React.useState(false);

  const currentWsName =
    workspace.data?.workspace.name ??
    workspaces.data?.find((w) => w.id === workspaceId)?.name ??
    "Workspace";

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleCreateDoc(type: DocumentType, parentId?: string | null) {
    if (!editable || creatingDoc) return;
    setCreatingDoc(true);
    try {
      const { document } = await api.documents.create(workspaceId, {
        type,
        title: type === "board" ? "Untitled board" : "Untitled",
        icon: type === "board" ? "📋" : "📄",
        parent_id: parentId ?? null,
      });
      if (parentId) {
        setExpanded((prev) => new Set(prev).add(parentId));
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) });
      toast.success(type === "board" ? "Board created" : "Document created");
      router.push(`/w/${workspaceId}/d/${document.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create page");
    } finally {
      setCreatingDoc(false);
    }
  }

  async function handleReparent(docId: string, newParentId: string | null) {
    if (!editable) return;
    const nodes = tree.data ?? [];
    if (newParentId) {
      const forbidden = collectSubtreeIds(nodes, docId);
      if (forbidden.has(newParentId)) {
        toast.error("Cannot move a page inside itself or its subpage");
        return;
      }
    }
    try {
      await api.documents.update(
        docId,
        newParentId ? { parent_id: newParentId } : { move_to_root: true },
      );
      if (newParentId) {
        setExpanded((prev) => new Set(prev).add(newParentId));
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) });
      toast.success(newParentId ? "Page moved" : "Moved to top level");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to move page");
    }
  }

  async function handleToggleFavorite(docId: string, currentlyFav: boolean) {
    try {
      if (currentlyFav) {
        await api.favorites.remove(docId);
        toast.success("Removed from favorites");
      } else {
        await api.favorites.add(docId);
        toast.success("Added to favorites");
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.favorites(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.document(docId) }),
      ]);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to update favorite");
    }
  }

  async function handleTrash(docId: string) {
    try {
      await api.documents.trash(docId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.favorites(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.trash(workspaceId) }),
      ]);
      toast.success("Moved to trash");
      if (activeDocId === docId) {
        router.push(`/w/${workspaceId}`);
      }
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to move to trash");
    }
  }

  async function handleCreateWorkspace(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = newWsName.trim();
    if (!trimmed) return;
    setCreatingWs(true);
    try {
      const { workspace: created } = await api.workspaces.create({ name: trimmed });
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
      setCreateWsOpen(false);
      setNewWsName("");
      toast.success(`Workspace "${created.name}" created`);
      router.push(`/w/${created.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create workspace");
    } finally {
      setCreatingWs(false);
    }
  }

  function renderTreeNodes(nodes: DocumentNode[], depth = 0): React.ReactNode {
    return nodes.map((node) => {
      const hasChildren = node.children.length > 0;
      const isExpanded = expanded.has(node.id);
      const isDropTarget = dropTargetId === node.id;

      return (
        <React.Fragment key={node.id}>
          <SidebarMenuItem
            draggable={editable}
            onDragStart={(e) => {
              if (!editable) return;
              e.stopPropagation();
              setDraggingId(node.id);
              e.dataTransfer.setData("text/plain", node.id);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragEnd={() => {
              setDraggingId(null);
              setDropTargetId(null);
            }}
            onDragOver={(e) => {
              if (!editable || !draggingId || draggingId === node.id) return;
              e.preventDefault();
              e.stopPropagation();
              setDropTargetId(node.id);
            }}
            onDragLeave={(e) => {
              e.stopPropagation();
              if (dropTargetId === node.id) setDropTargetId(null);
            }}
            onDrop={(e) => {
              if (!editable) return;
              e.preventDefault();
              e.stopPropagation();
              const draggedId = draggingId ?? e.dataTransfer.getData("text/plain");
              setDraggingId(null);
              setDropTargetId(null);
              if (draggedId && draggedId !== node.id) {
                void handleReparent(draggedId, node.id);
              }
            }}
            className={cn(
              isDropTarget && "rounded-md ring-2 ring-sidebar-ring ring-inset",
              draggingId === node.id && "opacity-50",
            )}
          >
            <SidebarMenuButton
              isActive={activeDocId === node.id}
              tooltip={node.title}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              render={<Link href={`/w/${workspaceId}/d/${node.id}`} />}
            >
              <span
                role="button"
                tabIndex={-1}
                aria-label={isExpanded ? "Collapse" : "Expand"}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  toggleExpand(node.id);
                }}
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-sm hover:bg-sidebar-accent-foreground/10",
                  !hasChildren && "opacity-0 group-hover/menu-item:opacity-40",
                )}
              >
                <ChevronRight
                  className={cn("size-3 transition-transform", isExpanded && "rotate-90")}
                />
              </span>
              {node.icon ? (
                <span className="shrink-0 text-sm leading-none">{node.icon}</span>
              ) : node.type === "board" ? (
                <KanbanSquare className="size-4 shrink-0 text-muted-foreground" />
              ) : (
                <FileText className="size-4 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">{node.title}</span>
            </SidebarMenuButton>

            <DropdownMenu>
              <DropdownMenuTrigger
                render={<SidebarMenuAction showOnHover aria-label={`Actions for ${node.title}`} />}
              >
                <MoreHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start" className="w-44">
                <DropdownMenuItem
                  onClick={() => void handleToggleFavorite(node.id, node.is_favorite)}
                >
                  <Star
                    className={cn("size-4", node.is_favorite && "fill-amber-400 text-amber-400")}
                  />
                  {node.is_favorite ? "Remove favorite" : "Add to favorites"}
                </DropdownMenuItem>
                {editable ? (
                  <>
                    <DropdownMenuItem onClick={() => void handleCreateDoc("doc", node.id)}>
                      <FilePlus2 className="size-4" />
                      Add subpage
                    </DropdownMenuItem>
                    {node.parent_id ? (
                      <DropdownMenuItem onClick={() => void handleReparent(node.id, null)}>
                        <ChevronRight className="size-4 -rotate-90" />
                        Move to top level
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      variant="destructive"
                      onClick={() => void handleTrash(node.id)}
                    >
                      <Trash2 className="size-4" />
                      Move to trash
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>

          {hasChildren && isExpanded ? renderTreeNodes(node.children, depth + 1) : null}
        </React.Fragment>
      );
    });
  }

  return (
    <>
      <Sidebar collapsible="icon" variant="inset">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <SidebarMenuButton
                      size="lg"
                      className="data-popup-open:bg-sidebar-accent data-popup-open:text-sidebar-accent-foreground"
                    />
                  }
                >
                  <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                    <Layers className="size-4" />
                  </div>
                  <div className="grid flex-1 text-left text-sm leading-tight">
                    <span className="truncate font-semibold">{currentWsName}</span>
                    <span className="truncate text-xs capitalize text-muted-foreground">
                      {workspace.data?.role ?? "member"}
                    </span>
                  </div>
                  <ChevronsUpDown className="ml-auto size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-60" align="start" sideOffset={4}>
                  <DropdownMenuLabel>Workspaces</DropdownMenuLabel>
                  {(workspaces.data ?? []).map((ws) => (
                    <DropdownMenuItem
                      key={ws.id}
                      onClick={() => router.push(`/w/${ws.id}`)}
                      className="justify-between"
                    >
                      <span className="truncate">{ws.name}</span>
                      <span className="text-xs capitalize text-muted-foreground">{ws.role}</span>
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => setCreateWsOpen(true)}>
                    <Plus className="size-4" />
                    New workspace
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>

        <SidebarContent>
          {/* Quick create */}
          {editable ? (
            <SidebarGroup className="py-1">
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      tooltip="New doc"
                      onClick={() => void handleCreateDoc("doc")}
                      disabled={creatingDoc}
                    >
                      <FilePlus2 />
                      <span>New doc</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                  <SidebarMenuItem>
                    <SidebarMenuButton
                      tooltip="New board"
                      onClick={() => void handleCreateDoc("board")}
                      disabled={creatingDoc}
                    >
                      <KanbanSquare />
                      <span>New board</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ) : null}

          {/* Favorites */}
          {(favorites.data?.length ?? 0) > 0 ? (
            <SidebarGroup>
              <SidebarGroupLabel>Favorites</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {(favorites.data ?? []).map((fav) => (
                    <SidebarMenuItem key={fav.id}>
                      <SidebarMenuButton
                        isActive={activeDocId === fav.id}
                        tooltip={fav.title}
                        render={<Link href={`/w/${workspaceId}/d/${fav.id}`} />}
                      >
                        {fav.icon ? (
                          <span className="shrink-0 text-sm leading-none">{fav.icon}</span>
                        ) : fav.type === "board" ? (
                          <KanbanSquare className="size-4 shrink-0 text-muted-foreground" />
                        ) : (
                          <FileText className="size-4 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate">{fav.title}</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ) : null}

          {/* Pages tree with drop-to-root header */}
          <SidebarGroup
            onDragOver={(e) => {
              if (!editable || !draggingId) return;
              e.preventDefault();
              setDropTargetId("ROOT");
            }}
            onDragLeave={() => {
              if (dropTargetId === "ROOT") setDropTargetId(null);
            }}
            onDrop={(e) => {
              if (!editable) return;
              e.preventDefault();
              const draggedId = draggingId ?? e.dataTransfer.getData("text/plain");
              setDraggingId(null);
              setDropTargetId(null);
              if (draggedId) {
                void handleReparent(draggedId, null);
              }
            }}
          >
            <SidebarGroupLabel
              className={cn(dropTargetId === "ROOT" && "rounded-md ring-2 ring-sidebar-ring")}
            >
              Pages
            </SidebarGroupLabel>
            {editable ? (
              <SidebarGroupAction
                title="New doc"
                aria-label="New doc"
                onClick={() => void handleCreateDoc("doc")}
              >
                <Plus />
              </SidebarGroupAction>
            ) : null}
            <SidebarGroupContent>
              <SidebarMenu>
                {tree.isLoading ? (
                  <>
                    <SidebarMenuSkeleton showIcon />
                    <SidebarMenuSkeleton showIcon />
                    <SidebarMenuSkeleton showIcon />
                  </>
                ) : (tree.data?.length ?? 0) === 0 ? (
                  <li className="px-2 py-3 text-xs text-muted-foreground group-data-[collapsible=icon]:hidden">
                    No pages yet.
                  </li>
                ) : (
                  renderTreeNodes(tree.data ?? [])
                )}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={pathname === `/w/${workspaceId}/trash`}
                tooltip="Trash"
                render={<Link href={`/w/${workspaceId}/trash`} />}
              >
                <Trash2 />
                <span>Trash</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={pathname === `/w/${workspaceId}/settings`}
                tooltip="Settings"
                render={<Link href={`/w/${workspaceId}/settings`} />}
              >
                <Settings />
                <span>Settings</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>

      <Dialog open={createWsOpen} onOpenChange={setCreateWsOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Create workspace</DialogTitle>
            <DialogDescription>
              Create a new workspace to organize docs, boards, and members.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateWorkspace} className="space-y-4">
            <div className="grid gap-2">
              <Label htmlFor="new-ws-name">Workspace name</Label>
              <Input
                id="new-ws-name"
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
                placeholder="Engineering"
                maxLength={100}
                required
                autoFocus
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateWsOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={creatingWs}>
                {creatingWs ? <Loader2 className="size-4 animate-spin" /> : null}
                Create
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
