"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, Loader2, MailPlus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { queryKeys, useShareLinks } from "@/lib/queries";
import type { InviteRole } from "@/lib/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function ShareDialog({
  open,
  onOpenChange,
  workspaceId,
  docId,
  docTitle,
  canManage,
  canInvite = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  docId: string;
  docTitle: string;
  canManage: boolean;
  canInvite?: boolean;
}) {
  const queryClient = useQueryClient();
  const shareLinks = useShareLinks(docId, open && canManage);

  const [role, setRole] = React.useState<InviteRole>("viewer");
  const [creating, setCreating] = React.useState(false);
  const [latestUrl, setLatestUrl] = React.useState<string | null>(null);
  const [copied, setCopied] = React.useState(false);

  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<InviteRole>("editor");
  const [inviting, setInviting] = React.useState(false);
  const [latestInviteUrl, setLatestInviteUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      setLatestUrl(null);
      setLatestInviteUrl(null);
      setCopied(false);
    }
  }, [open]);

  async function handleCreate() {
    setCreating(true);
    try {
      const res = await api.shareLinks.create(docId, { role });
      setLatestUrl(res.share_url);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.shareLinks(docId) }),
        queryClient.invalidateQueries({ queryKey: ["document", docId, "activity"] }),
      ]);
      toast.success("Share link created");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create share link");
    } finally {
      setCreating(false);
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    setInviting(true);
    try {
      const res = await api.invites.create(workspaceId, {
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setLatestInviteUrl(res.invite_url);
      setInviteEmail("");
      await queryClient.invalidateQueries({ queryKey: queryKeys.invites(workspaceId) });
      toast.success("Invitation created");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create invite");
    } finally {
      setInviting(false);
    }
  }

  async function handleRevoke(linkId: string) {
    try {
      await api.shareLinks.revoke(docId, linkId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.shareLinks(docId) });
      toast.success("Share link revoked");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to revoke share link");
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Link copied to clipboard");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not copy link");
    }
  }

  const activeLinks = (shareLinks.data ?? []).filter((l) => !l.revoked_at);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 className="size-4" />
            Share &ldquo;{docTitle}&rdquo;
          </DialogTitle>
          <DialogDescription>
            Invite workspace members or create revocable share links.
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="links" className="space-y-3">
          <TabsList className="w-full">
            <TabsTrigger value="links" className="flex-1">
              Share links
            </TabsTrigger>
            {canInvite ? (
              <TabsTrigger value="invite" className="flex-1">
                Invite members
              </TabsTrigger>
            ) : null}
          </TabsList>

          <TabsContent value="links" className="space-y-4">
            {canManage ? (
              <>
                <div className="flex items-end gap-2">
                  <div className="grid flex-1 gap-1.5">
                    <Label htmlFor="share-role">Access role</Label>
                    <Select
                      value={role}
                      onValueChange={(v) => setRole((v as InviteRole) ?? "viewer")}
                    >
                      <SelectTrigger id="share-role" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="viewer">Viewer (read-only)</SelectItem>
                        <SelectItem value="commenter">Commenter</SelectItem>
                        <SelectItem value="editor">Editor</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Button onClick={handleCreate} disabled={creating}>
                    {creating ? <Loader2 className="size-4 animate-spin" /> : null}
                    Create link
                  </Button>
                </div>

                {latestUrl ? (
                  <div className="space-y-1.5 rounded-lg border bg-muted/40 p-3">
                    <p className="text-xs font-medium text-muted-foreground">
                      Copy this link now — it won&apos;t be shown again.
                    </p>
                    <div className="flex items-center gap-2">
                      <Input readOnly value={latestUrl} className="h-8 font-mono text-xs" />
                      <Button
                        size="icon-sm"
                        variant="outline"
                        onClick={() => void copyText(latestUrl)}
                        aria-label="Copy share link"
                      >
                        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      </Button>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <p className="text-xs font-medium text-muted-foreground">Active share links</p>
                  {shareLinks.isLoading ? (
                    <div className="space-y-2">
                      <Skeleton className="h-9 w-full" />
                    </div>
                  ) : activeLinks.length === 0 ? (
                    <p className="rounded-md border border-dashed py-4 text-center text-xs text-muted-foreground">
                      No active share links yet.
                    </p>
                  ) : (
                    <div className="max-h-48 space-y-1.5 overflow-y-auto">
                      {activeLinks.map((link) => (
                        <div
                          key={link.id}
                          className="flex items-center justify-between rounded-md border px-3 py-2 text-xs"
                        >
                          <div className="flex items-center gap-2">
                            <Badge variant="secondary" className="capitalize">
                              {link.role}
                            </Badge>
                            <span className="text-muted-foreground">
                              Created {new Date(link.created_at).toLocaleDateString()}
                            </span>
                          </div>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => void handleRevoke(link.id)}
                            aria-label="Revoke share link"
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <p className="rounded-md border bg-muted/40 px-3 py-4 text-center text-xs text-muted-foreground">
                Only workspace owners and editors can manage share links.
              </p>
            )}
          </TabsContent>

          {canInvite ? (
            <TabsContent value="invite" className="space-y-3">
              <form onSubmit={handleInvite} className="space-y-3">
                <div className="grid gap-1.5">
                  <Label htmlFor="dialog-invite-email">Teammate email</Label>
                  <Input
                    id="dialog-invite-email"
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="teammate@company.com"
                    required
                  />
                </div>
                <div className="flex items-end gap-2">
                  <div className="grid flex-1 gap-1.5">
                    <Label htmlFor="dialog-invite-role">Role</Label>
                    <Select
                      value={inviteRole}
                      onValueChange={(v) => setInviteRole((v as InviteRole) ?? "editor")}
                    >
                      <SelectTrigger id="dialog-invite-role" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="editor">Editor</SelectItem>
                        <SelectItem value="commenter">Commenter</SelectItem>
                        <SelectItem value="viewer">Viewer</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Button type="submit" disabled={inviting}>
                    {inviting ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <MailPlus className="size-4" />
                    )}
                    Invite
                  </Button>
                </div>
              </form>

              {latestInviteUrl ? (
                <div className="space-y-1.5 rounded-lg border bg-muted/40 p-3">
                  <p className="text-xs font-medium text-muted-foreground">Invite link created:</p>
                  <div className="flex items-center gap-2">
                    <Input readOnly value={latestInviteUrl} className="h-8 font-mono text-xs" />
                    <Button
                      size="icon-sm"
                      variant="outline"
                      onClick={() => void copyText(latestInviteUrl)}
                      aria-label="Copy invite link"
                    >
                      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                    </Button>
                  </div>
                </div>
              ) : null}
            </TabsContent>
          ) : null}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
