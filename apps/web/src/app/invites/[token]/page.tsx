"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, MailOpen } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { queryKeys, useMe } from "@/lib/queries";
import { AuthShell } from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function AcceptInvitePage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const me = useMe();

  const token = params.token;
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [acceptedWorkspaceId, setAcceptedWorkspaceId] = React.useState<string | null>(null);

  const nextPath = `/invites/${encodeURIComponent(token)}`;

  async function handleAccept() {
    setError(null);
    setSubmitting(true);
    try {
      const res = await api.invites.accept(token);
      setAcceptedWorkspaceId(res.member.workspace_id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
      toast.success("Invitation accepted");
      router.push(`/w/${res.member.workspace_id}`);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Could not accept invitation";
      setError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell>
      <Card>
        <CardHeader className="text-center">
          <div className="mx-auto mb-2 flex size-10 items-center justify-center rounded-lg bg-muted">
            {acceptedWorkspaceId ? (
              <CheckCircle2 className="size-5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <MailOpen className="size-5" />
            )}
          </div>
          <CardTitle className="text-xl">
            {acceptedWorkspaceId ? "You're in!" : "Workspace invitation"}
          </CardTitle>
          <CardDescription>
            {me.isLoading
              ? "Checking your session…"
              : me.data
                ? `Signed in as ${me.data.email}. Accept to join the workspace.`
                : "Sign in or create an account with the invited email address to accept."}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3">
          {error ? (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          ) : null}
          {me.isLoading ? (
            <div className="flex justify-center py-4">
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            </div>
          ) : me.data ? (
            acceptedWorkspaceId ? (
              <Button
                className="w-full"
                nativeButton={false}
                render={<Link href={`/w/${acceptedWorkspaceId}`}>Open workspace</Link>}
              />
            ) : (
              <Button className="w-full" onClick={handleAccept} disabled={submitting}>
                {submitting ? <Loader2 className="size-4 animate-spin" /> : null}
                Accept invitation
              </Button>
            )
          ) : (
            <div className="grid gap-2">
              <Button
                className="w-full"
                nativeButton={false}
                render={<Link href={`/login?next=${encodeURIComponent(nextPath)}`}>Sign in</Link>}
              />
              <Button
                variant="outline"
                className="w-full"
                nativeButton={false}
                render={
                  <Link href={`/signup?next=${encodeURIComponent(nextPath)}`}>Create account</Link>
                }
              />
            </div>
          )}
        </CardContent>
        <CardFooter className="justify-center text-xs text-muted-foreground">
          Invitations expire 7 days after they are sent.
        </CardFooter>
      </Card>
    </AuthShell>
  );
}
