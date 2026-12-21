"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, Edit3, History, MessageSquare, Share2 } from "lucide-react";
import { api } from "@/lib/api";
import type { ActivityItem } from "@/lib/types";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";

function describe(item: ActivityItem): { label: string; Icon: typeof Activity } {
  const actor = item.user_name || "Someone";
  switch (item.action) {
    case "edited":
      return { label: `${actor} edited this page`, Icon: Edit3 };
    case "version_saved": {
      const name = typeof item.metadata?.name === "string" ? ` "${item.metadata.name}"` : "";
      return { label: `${actor} saved version${name}`, Icon: History };
    }
    case "commented":
      return { label: `${actor} commented`, Icon: MessageSquare };
    case "shared":
      return { label: `${actor} created a share link`, Icon: Share2 };
    default:
      return { label: `${actor} updated this page`, Icon: Activity };
  }
}

export function ActivityPanel({
  open,
  onOpenChange,
  docId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  docId: string;
}) {
  const query = useQuery({
    queryKey: ["document", docId, "activity"],
    queryFn: async () => (await api.activity.list(docId)).activity,
    enabled: open && Boolean(docId),
  });

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Activity className="size-4" />
            Activity
          </SheetTitle>
          <SheetDescription>
            Recent edits (batched every 5 min), versions, comments, and sharing.
          </SheetDescription>
        </SheetHeader>

        <div className="space-y-2">
          {query.isLoading ? (
            <>
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </>
          ) : (query.data?.length ?? 0) === 0 ? (
            <p className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">
              No activity recorded yet.
            </p>
          ) : (
            (query.data ?? []).map((item) => {
              const { label, Icon } = describe(item);
              return (
                <div
                  key={item.id}
                  className="flex items-start gap-2.5 rounded-md border px-3 py-2 text-xs"
                >
                  <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                    <p className="font-medium">{label}</p>
                    <p className="text-[10px] text-muted-foreground">
                      {new Date(item.updated_at).toLocaleString()}
                    </p>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
