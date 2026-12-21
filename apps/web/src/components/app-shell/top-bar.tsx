"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, LogOut, Search, Settings, Share2, Wifi, WifiOff } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { useDocument, useDocumentTree, useMe, useWorkspace } from "@/lib/queries";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ThemeToggle } from "@/components/theme-toggle";
import { useCollabContext } from "@/components/collab/collab-context";
import { canEdit, findBreadcrumbPath, initials } from "@/components/app-shell/doc-utils";
import { CommandPalette } from "@/components/app-shell/command-palette";
import { ShareDialog } from "@/components/app-shell/share-dialog";
import { NotificationsBell } from "@/components/notifications/notifications-bell";

export function TopBar() {
  const params = useParams<{ workspaceId: string; docId?: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();

  const workspaceId = params.workspaceId;
  const docId = params.docId;

  const me = useMe();
  const workspace = useWorkspace(workspaceId);
  const tree = useDocumentTree(workspaceId);
  const doc = useDocument(docId ?? "");
  const { state: collab } = useCollabContext();

  const [shareOpen, setShareOpen] = React.useState(false);
  const [paletteOpen, setPaletteOpen] = React.useState(false);

  const showCollab = Boolean(docId && collab.docId === docId);
  const typingPeers = showCollab ? collab.peers.filter((p) => !p.isSelf && p.isTyping) : [];
  const typingLabel =
    typingPeers.length === 1
      ? `${typingPeers[0].name} is typing…`
      : typingPeers.length > 1
        ? `${typingPeers.length} people typing…`
        : null;

  const wsName = workspace.data?.workspace.name ?? "Workspace";
  const pathNodes = docId ? findBreadcrumbPath(tree.data ?? [], docId) : [];

  const isTrash = pathname === `/w/${workspaceId}/trash`;
  const isSettings = pathname === `/w/${workspaceId}/settings`;

  async function handleLogout() {
    try {
      await api.auth.logout();
      queryClient.clear();
      toast.success("Signed out");
      router.replace("/login");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to sign out");
    }
  }

  return (
    <>
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3">
        <div className="flex min-w-0 items-center gap-2">
          <SidebarTrigger className="-ml-1" />
          <Separator orientation="vertical" className="mr-1 h-4" />
          <Breadcrumb className="min-w-0">
            <BreadcrumbList className="flex-nowrap truncate">
              <BreadcrumbItem className="shrink-0">
                <BreadcrumbLink render={<Link href={`/w/${workspaceId}`} />}>
                  {wsName}
                </BreadcrumbLink>
              </BreadcrumbItem>

              {isTrash ? (
                <>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem>
                    <BreadcrumbPage>Trash</BreadcrumbPage>
                  </BreadcrumbItem>
                </>
              ) : null}

              {isSettings ? (
                <>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem>
                    <BreadcrumbPage>Settings</BreadcrumbPage>
                  </BreadcrumbItem>
                </>
              ) : null}

              {docId
                ? pathNodes.length > 0
                  ? pathNodes.map((node, idx) => {
                      const isLast = idx === pathNodes.length - 1;
                      return (
                        <React.Fragment key={node.id}>
                          <BreadcrumbSeparator />
                          <BreadcrumbItem className="min-w-0">
                            {isLast ? (
                              <BreadcrumbPage className="truncate">
                                {node.icon ? `${node.icon} ` : ""}
                                {node.title}
                              </BreadcrumbPage>
                            ) : (
                              <BreadcrumbLink
                                className="truncate"
                                render={<Link href={`/w/${workspaceId}/d/${node.id}`} />}
                              >
                                {node.icon ? `${node.icon} ` : ""}
                                {node.title}
                              </BreadcrumbLink>
                            )}
                          </BreadcrumbItem>
                        </React.Fragment>
                      );
                    })
                  : doc.data?.document && (
                      <>
                        <BreadcrumbSeparator />
                        <BreadcrumbItem className="min-w-0">
                          <BreadcrumbPage className="truncate">
                            {doc.data.document.icon ? `${doc.data.document.icon} ` : ""}
                            {doc.data.document.title}
                          </BreadcrumbPage>
                        </BreadcrumbItem>
                      </>
                    )
                : null}
            </BreadcrumbList>
          </Breadcrumb>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {showCollab ? (
            <div className="hidden items-center gap-2 md:flex">
              {typingLabel ? (
                <span className="animate-pulse text-xs text-muted-foreground">{typingLabel}</span>
              ) : null}

              {collab.peers.length > 0 ? (
                <div className="flex -space-x-1.5">
                  {collab.peers.slice(0, 5).map((peer) => (
                    <Tooltip key={peer.clientId}>
                      <TooltipTrigger
                        render={
                          <Avatar className="size-6 ring-2 ring-background">
                            <AvatarFallback
                              className="text-[10px] font-medium text-white"
                              style={{ backgroundColor: peer.color }}
                            >
                              {initials(peer.name)}
                            </AvatarFallback>
                          </Avatar>
                        }
                      />
                      <TooltipContent>
                        {peer.name}
                        {peer.isSelf ? " (you)" : ""}
                        {peer.isTyping ? " • typing…" : ""}
                      </TooltipContent>
                    </Tooltip>
                  ))}
                  {collab.peers.length > 5 ? (
                    <div className="flex size-6 items-center justify-center rounded-full bg-muted text-[10px] font-medium ring-2 ring-background">
                      +{collab.peers.length - 5}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <Badge variant="outline" className="gap-1 px-2 py-0.5 text-[11px] font-normal">
                {collab.status === "connected" ? (
                  <>
                    <Wifi className="size-3 text-emerald-500" />
                    <span>Connected</span>
                  </>
                ) : collab.status === "syncing" ? (
                  <>
                    <Loader2 className="size-3 animate-spin text-amber-500" />
                    <span>Syncing</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="size-3 text-destructive" />
                    <span className="hidden lg:inline">Offline (edits saved locally)</span>
                    <span className="lg:hidden">Offline</span>
                  </>
                )}
              </Badge>
            </div>
          ) : null}

          <Button
            variant="outline"
            size="sm"
            className="hidden h-7 gap-1.5 px-2 text-xs text-muted-foreground sm:inline-flex"
            onClick={() => setPaletteOpen(true)}
            aria-label="Search (Cmd+K)"
          >
            <Search className="size-3.5" />
            <span>Search</span>
            <kbd className="rounded-sm bg-muted px-1 text-[10px] font-medium">⌘K</kbd>
          </Button>

          {docId && doc.data?.document ? (
            <Button variant="outline" size="sm" onClick={() => setShareOpen(true)}>
              <Share2 className="size-3.5" />
              <span className="hidden sm:inline">Share</span>
            </Button>
          ) : null}

          <NotificationsBell />
          <ThemeToggle />

          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="rounded-full"
                  aria-label="User menu"
                >
                  <Avatar className="size-7">
                    <AvatarFallback className="text-[11px] font-medium">
                      {initials(me.data?.name ?? "")}
                    </AvatarFallback>
                  </Avatar>
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <div className="flex flex-col space-y-0.5">
                  <p className="truncate text-sm font-medium">{me.data?.name ?? "Loading…"}</p>
                  <p className="truncate text-xs text-muted-foreground">{me.data?.email ?? ""}</p>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => router.push(`/w/${workspaceId}/settings`)}>
                <Settings className="size-4" />
                Settings
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => void handleLogout()}>
                <LogOut className="size-4" />
                Log out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <CommandPalette
        workspaceId={workspaceId}
        editable={canEdit(workspace.data?.role)}
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
      />

      {docId && doc.data?.document ? (
        <ShareDialog
          open={shareOpen}
          onOpenChange={setShareOpen}
          workspaceId={workspaceId}
          docId={docId}
          docTitle={doc.data.document.title}
          canManage={canEdit(doc.data.role)}
          canInvite={workspace.data?.role === "owner"}
        />
      ) : null}
    </>
  );
}
