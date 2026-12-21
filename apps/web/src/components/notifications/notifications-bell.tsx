"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck } from "lucide-react";
import { toast } from "sonner";
import { api, API_BASE_URL } from "@/lib/api";
import { extractUUID, type NotificationItem } from "@/lib/types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

function notificationSummary(n: NotificationItem): string {
  const actor = n.actor_name || "Someone";
  switch (n.type) {
    case "mention":
      return `${actor} mentioned you in a comment`;
    case "comment_reply":
      return `${actor} replied to your comment thread`;
    case "invite":
      return `${actor} invited you to a workspace`;
    default:
      return `${actor} sent a notification`;
  }
}

export function NotificationsBell() {
  const router = useRouter();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["notifications"],
    queryFn: () => api.notifications.list(),
    refetchOnWindowFocus: false,
  });

  React.useEffect(() => {
    const es = new EventSource(`${API_BASE_URL}/api/v1/notifications/stream`, {
      withCredentials: true,
    });
    const onNotification = (event: MessageEvent<string>) => {
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
      try {
        const parsed = JSON.parse(event.data) as NotificationItem;
        toast.info(notificationSummary(parsed));
      } catch {
        // Ignore malformed event payloads
      }
    };
    es.addEventListener("notification", onNotification);
    return () => {
      es.removeEventListener("notification", onNotification);
      es.close();
    };
  }, [queryClient]);

  const unread = query.data?.unread_count ?? 0;
  const items = query.data?.notifications ?? [];

  async function handleOpen(n: NotificationItem) {
    if (!n.read_at) {
      await api.notifications.markRead(n.id).catch(() => {});
      void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    }
    const wsId = extractUUID(n.workspace_id);
    const docId = extractUUID(n.doc_id);
    const threadId = typeof n.payload?.thread_id === "string" ? n.payload.thread_id : undefined;

    if (n.type === "invite" && typeof n.payload?.token === "string") {
      router.push(`/invites/${n.payload.token}`);
      return;
    }
    if (wsId && docId) {
      const qs = threadId ? `?thread=${encodeURIComponent(threadId)}` : "";
      router.push(`/w/${wsId}/d/${docId}${qs}`);
    }
  }

  async function handleMarkAllRead() {
    await api.notifications.markAllRead().catch(() => {});
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" className="relative" aria-label="Notifications">
            <Bell className="size-4" />
            {unread > 0 ? (
              <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-semibold text-destructive-foreground">
                {unread > 9 ? "9+" : unread}
              </span>
            ) : null}
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel className="flex items-center justify-between">
          <span>Notifications</span>
          {unread > 0 ? (
            <Button size="xs" variant="ghost" onClick={() => void handleMarkAllRead()}>
              <CheckCheck className="size-3" />
              Mark all read
            </Button>
          ) : null}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {items.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            You&apos;re all caught up.
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto">
            {items.map((n) => (
              <DropdownMenuItem
                key={n.id}
                onClick={() => void handleOpen(n)}
                className="flex flex-col items-start gap-0.5 py-2"
              >
                <div className="flex w-full items-center gap-2">
                  {!n.read_at ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                  ) : null}
                  <span className="truncate text-xs font-medium">{notificationSummary(n)}</span>
                </div>
                <span className="text-[10px] text-muted-foreground">
                  {new Date(n.created_at).toLocaleString()}
                </span>
              </DropdownMenuItem>
            ))}
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
