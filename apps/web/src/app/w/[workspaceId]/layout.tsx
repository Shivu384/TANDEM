"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { ApiError } from "@/lib/api";
import { useWorkspace } from "@/lib/queries";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-shell/app-sidebar";
import { TopBar } from "@/components/app-shell/top-bar";
import { CollabProvider } from "@/components/collab/collab-context";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export default function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const params = useParams<{ workspaceId: string }>();
  const router = useRouter();
  const workspace = useWorkspace(params.workspaceId);

  React.useEffect(() => {
    if (workspace.error instanceof ApiError && workspace.error.status === 401) {
      router.replace("/login");
    }
  }, [workspace.error, router]);

  if (workspace.error instanceof ApiError && workspace.error.status >= 403) {
    return (
      <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Workspace unavailable</h1>
          <p className="text-sm text-muted-foreground">{workspace.error.message}</p>
        </div>
        <Button onClick={() => router.replace("/")}>Back to workspaces</Button>
      </main>
    );
  }

  return (
    <CollabProvider>
      <SidebarProvider>
        <AppSidebar />
        <SidebarInset>
          <TopBar />
          <div className="flex flex-1 flex-col">
            {workspace.isLoading ? (
              <div className="mx-auto w-full max-w-4xl space-y-4 p-8">
                <Skeleton className="h-8 w-56" />
                <Skeleton className="h-4 w-96" />
                <Skeleton className="h-48 w-full" />
              </div>
            ) : (
              children
            )}
          </div>
        </SidebarInset>
      </SidebarProvider>
    </CollabProvider>
  );
}
