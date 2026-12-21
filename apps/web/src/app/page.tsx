"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";

export default function HomePage() {
  const router = useRouter();

  React.useEffect(() => {
    let cancelled = false;
    async function resolveLanding() {
      try {
        await api.auth.me();
        const { workspaces } = await api.workspaces.list();
        if (cancelled) return;
        if (workspaces.length > 0) {
          router.replace(`/w/${workspaces[0].id}`);
        } else {
          router.replace("/onboarding");
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          router.replace("/login");
        } else {
          router.replace("/login");
        }
      }
    }
    void resolveLanding();
    return () => {
      cancelled = true;
    };
  }, [router]);

  return (
    <main className="flex min-h-svh items-center justify-center bg-background">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        Loading workspace…
      </div>
    </main>
  );
}
