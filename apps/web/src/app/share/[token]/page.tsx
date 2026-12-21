"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { FileText, KanbanSquare, Layers, Lock } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { ThemeToggle } from "@/components/theme-toggle";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function ShareLinkPage() {
  const params = useParams<{ token: string }>();
  const query = useQuery({
    queryKey: ["share-link", params.token],
    queryFn: () => api.shareLinks.resolve(params.token),
    retry: false,
  });

  return (
    <div className="flex min-h-svh flex-col bg-background">
      <header className="flex h-12 items-center justify-between border-b px-4">
        <Link href="/" className="flex items-center gap-2 text-sm font-medium">
          <div className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Layers className="size-3.5" />
          </div>
          Tandem
        </Link>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <Button
            size="sm"
            variant="outline"
            nativeButton={false}
            render={<Link href="/login">Sign in</Link>}
          />
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-6 md:p-12">
        {query.isLoading ? (
          <div className="space-y-4">
            <Skeleton className="h-10 w-64" />
            <Skeleton className="h-64 w-full" />
          </div>
        ) : query.error || !query.data ? (
          <Card className="mx-auto mt-12 w-full max-w-md text-center">
            <CardHeader className="items-center">
              <div className="mb-2 flex size-10 items-center justify-center rounded-lg bg-muted">
                <Lock className="size-5 text-muted-foreground" />
              </div>
              <CardTitle>Link unavailable</CardTitle>
              <CardDescription>
                {query.error instanceof ApiError
                  ? query.error.message
                  : "This share link is invalid, expired, or has been revoked."}
              </CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <span className="text-3xl leading-none">
                {query.data.document.icon ? (
                  query.data.document.icon
                ) : query.data.document.type === "board" ? (
                  <KanbanSquare className="size-6 text-muted-foreground" />
                ) : (
                  <FileText className="size-6 text-muted-foreground" />
                )}
              </span>
              <div>
                <h1 className="text-3xl font-bold tracking-tight">{query.data.document.title}</h1>
                <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  <Badge variant="secondary" className="text-[10px] capitalize">
                    Shared • {query.data.role}
                  </Badge>
                  <Badge variant="outline" className="text-[10px] capitalize">
                    {query.data.document.type}
                  </Badge>
                </div>
              </div>
            </div>
            <Card className="min-h-72 border-dashed bg-muted/20">
              <CardHeader className="items-center pt-12 text-center">
                <CardTitle className="text-base">Shared preview</CardTitle>
                <CardDescription className="max-w-sm">
                  Real-time collaborative editing and live viewing arrive in Phase 4.
                </CardDescription>
              </CardHeader>
            </Card>
          </>
        )}
      </main>
    </div>
  );
}
