"use client";

import * as React from "react";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Link2, Loader2, LogOut, MailPlus, Trash2, UserMinus } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import {
  queryKeys,
  useDocumentTree,
  useInvites,
  useMe,
  useMembers,
  useShareLinks,
  useWorkspace,
} from "@/lib/queries";
import type { InviteRole, Role } from "@/lib/types";
import { canEdit, flattenTree, initials, isOwner } from "@/components/app-shell/doc-utils";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function SettingsPage() {
  const params = useParams<{ workspaceId: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const workspaceId = params.workspaceId;

  const me = useMe();
  const workspace = useWorkspace(workspaceId);
  const members = useMembers(workspaceId);
  const owner = isOwner(workspace.data?.role);
  const editable = canEdit(workspace.data?.role);
  const invites = useInvites(workspaceId, owner);
  const tree = useDocumentTree(workspaceId);
  const flatDocs = React.useMemo(() => flattenTree(tree.data ?? []), [tree.data]);

  // Workspace rename
  const [wsName, setWsName] = React.useState("");
  const [savingWs, setSavingWs] = React.useState(false);
  const [leaveOpen, setLeaveOpen] = React.useState(false);

  React.useEffect(() => {
    if (workspace.data?.workspace.name) {
      setWsName(workspace.data.workspace.name);
    }
  }, [workspace.data?.workspace.name]);

  // Invite form
  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<InviteRole>("editor");
  const [inviting, setInviting] = React.useState(false);
  const [latestInviteUrl, setLatestInviteUrl] = React.useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = React.useState(false);

  // Share links tab
  const [selectedDocId, setSelectedDocId] = React.useState<string>("");
  React.useEffect(() => {
    if (!selectedDocId && flatDocs.length > 0) {
      setSelectedDocId(flatDocs[0].id);
    }
  }, [flatDocs, selectedDocId]);

  const shareLinks = useShareLinks(selectedDocId, Boolean(selectedDocId) && editable);
  const [newShareRole, setNewShareRole] = React.useState<InviteRole>("viewer");
  const [creatingShare, setCreatingShare] = React.useState(false);
  const [latestShareUrl, setLatestShareUrl] = React.useState<string | null>(null);
  const [copiedShare, setCopiedShare] = React.useState(false);

  async function handleRenameWorkspace(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = wsName.trim();
    if (!trimmed) return;
    setSavingWs(true);
    try {
      await api.workspaces.rename(workspaceId, { name: trimmed });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.workspace(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.workspaces }),
      ]);
      toast.success("Workspace renamed");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to rename workspace");
    } finally {
      setSavingWs(false);
    }
  }

  async function handleLeaveWorkspace() {
    try {
      await api.workspaces.leave(workspaceId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
      toast.success("Left workspace");
      router.replace("/");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to leave workspace");
    } finally {
      setLeaveOpen(false);
    }
  }

  async function handleInvite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = inviteEmail.trim();
    if (!email) return;
    setInviting(true);
    try {
      const res = await api.invites.create(workspaceId, { email, role: inviteRole });
      setLatestInviteUrl(res.invite_url);
      setInviteEmail("");
      await queryClient.invalidateQueries({ queryKey: queryKeys.invites(workspaceId) });
      toast.success("Invitation created");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create invitation");
    } finally {
      setInviting(false);
    }
  }

  async function handleRevokeInvite(inviteId: string) {
    try {
      await api.invites.revoke(workspaceId, inviteId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.invites(workspaceId) });
      toast.success("Invitation revoked");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to revoke invitation");
    }
  }

  async function handleChangeRole(memberId: string, role: Role) {
    try {
      await api.workspaces.updateMemberRole(workspaceId, memberId, role);
      await queryClient.invalidateQueries({ queryKey: queryKeys.members(workspaceId) });
      toast.success("Role updated");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to update role");
    }
  }

  async function handleRemoveMember(memberId: string) {
    try {
      await api.workspaces.removeMember(workspaceId, memberId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.members(workspaceId) });
      toast.success("Member removed");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to remove member");
    }
  }

  async function handleCreateShareLink() {
    if (!selectedDocId) return;
    setCreatingShare(true);
    try {
      const res = await api.shareLinks.create(selectedDocId, { role: newShareRole });
      setLatestShareUrl(res.share_url);
      await queryClient.invalidateQueries({ queryKey: queryKeys.shareLinks(selectedDocId) });
      toast.success("Share link created");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create share link");
    } finally {
      setCreatingShare(false);
    }
  }

  async function handleRevokeShareLink(linkId: string) {
    if (!selectedDocId) return;
    try {
      await api.shareLinks.revoke(selectedDocId, linkId);
      await queryClient.invalidateQueries({ queryKey: queryKeys.shareLinks(selectedDocId) });
      toast.success("Share link revoked");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to revoke share link");
    }
  }

  async function copy(text: string, onDone: (v: boolean) => void) {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      toast.success("Copied to clipboard");
      setTimeout(() => onDone(false), 1800);
    } catch {
      toast.error("Failed to copy link");
    }
  }

  const activeInvites = (invites.data ?? []).filter((inv) => !inv.revoked_at && !inv.accepted_at);
  const activeShareLinks = (shareLinks.data ?? []).filter((l) => !l.revoked_at);

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 p-6 md:p-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Manage your profile, workspace preferences, members, and share links.
        </p>
      </div>

      <Tabs defaultValue="workspace" className="w-full space-y-4">
        <TabsList>
          <TabsTrigger value="workspace">Workspace</TabsTrigger>
          <TabsTrigger value="members">Members</TabsTrigger>
          <TabsTrigger value="shares">Share links</TabsTrigger>
          <TabsTrigger value="profile">Profile</TabsTrigger>
        </TabsList>

        {/* Workspace tab */}
        <TabsContent value="workspace" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>General</CardTitle>
              <CardDescription>
                {owner
                  ? "Update your workspace display name."
                  : "Only workspace owners can rename this workspace."}
              </CardDescription>
            </CardHeader>
            <form onSubmit={handleRenameWorkspace}>
              <CardContent className="space-y-4">
                <div className="grid max-w-md gap-2">
                  <Label htmlFor="settings-ws-name">Workspace name</Label>
                  <Input
                    id="settings-ws-name"
                    value={wsName}
                    onChange={(e) => setWsName(e.target.value)}
                    disabled={!owner}
                    maxLength={100}
                    required
                  />
                </div>
              </CardContent>
              {owner ? (
                <CardFooter className="mt-2 border-t pt-4">
                  <Button type="submit" size="sm" disabled={savingWs}>
                    {savingWs ? <Loader2 className="size-4 animate-spin" /> : null}
                    Save changes
                  </Button>
                </CardFooter>
              ) : null}
            </form>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Leave workspace</CardTitle>
              <CardDescription>
                Remove yourself from this workspace. Owners must transfer ownership before leaving.
              </CardDescription>
            </CardHeader>
            <CardFooter>
              <Button variant="destructive" size="sm" onClick={() => setLeaveOpen(true)}>
                <LogOut className="size-3.5" />
                Leave workspace
              </Button>
            </CardFooter>
          </Card>
        </TabsContent>

        {/* Members tab */}
        <TabsContent value="members" className="space-y-4">
          {owner ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <MailPlus className="size-4" />
                  Invite member
                </CardTitle>
                <CardDescription>
                  Send a 7-day invite link for a teammate to join this workspace.
                </CardDescription>
              </CardHeader>
              <form onSubmit={handleInvite}>
                <CardContent className="space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                    <div className="grid flex-1 gap-1.5">
                      <Label htmlFor="invite-email">Email</Label>
                      <Input
                        id="invite-email"
                        type="email"
                        placeholder="teammate@company.com"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        required
                      />
                    </div>
                    <div className="grid w-full gap-1.5 sm:w-40">
                      <Label htmlFor="invite-role">Role</Label>
                      <Select
                        value={inviteRole}
                        onValueChange={(v) => setInviteRole((v as InviteRole) ?? "editor")}
                      >
                        <SelectTrigger id="invite-role" className="w-full">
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
                      {inviting ? <Loader2 className="size-4 animate-spin" /> : null}
                      Send invite
                    </Button>
                  </div>

                  {latestInviteUrl ? (
                    <div className="space-y-1.5 rounded-lg border bg-muted/40 p-3">
                      <p className="text-xs font-medium text-muted-foreground">
                        Invite link created — copy and share it now:
                      </p>
                      <div className="flex items-center gap-2">
                        <Input readOnly value={latestInviteUrl} className="h-8 font-mono text-xs" />
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="outline"
                          onClick={() => void copy(latestInviteUrl, setCopiedInvite)}
                          aria-label="Copy invite link"
                        >
                          {copiedInvite ? (
                            <Check className="size-3.5" />
                          ) : (
                            <Copy className="size-3.5" />
                          )}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </form>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle>Members</CardTitle>
              <CardDescription>
                {members.data ? `${members.data.length} workspace member(s)` : "Loading members…"}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {members.isLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-10 w-full" />
                  <Skeleton className="h-10 w-full" />
                </div>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Member</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Joined</TableHead>
                      {owner ? <TableHead className="w-14 text-right">Action</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(members.data ?? []).map((member) => (
                      <TableRow key={member.user_id}>
                        <TableCell>
                          <div className="flex items-center gap-2.5">
                            <Avatar className="size-7">
                              <AvatarFallback className="text-[11px]">
                                {initials(member.name)}
                              </AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">{member.name}</p>
                              <p className="truncate text-xs text-muted-foreground">
                                {member.email}
                              </p>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          {owner ? (
                            <Select
                              value={member.role}
                              onValueChange={(v) => {
                                if (v) void handleChangeRole(member.user_id, v as Role);
                              }}
                            >
                              <SelectTrigger className="h-7 w-32 text-xs">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="owner">Owner</SelectItem>
                                <SelectItem value="editor">Editor</SelectItem>
                                <SelectItem value="commenter">Commenter</SelectItem>
                                <SelectItem value="viewer">Viewer</SelectItem>
                              </SelectContent>
                            </Select>
                          ) : (
                            <Badge variant="secondary" className="capitalize">
                              {member.role}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {new Date(member.joined_at).toLocaleDateString()}
                        </TableCell>
                        {owner ? (
                          <TableCell className="text-right">
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => void handleRemoveMember(member.user_id)}
                              aria-label={`Remove ${member.name}`}
                            >
                              <UserMinus className="size-3.5" />
                            </Button>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>

          {owner && activeInvites.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle>Pending invitations</CardTitle>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Email</TableHead>
                      <TableHead>Role</TableHead>
                      <TableHead>Expires</TableHead>
                      <TableHead className="w-14 text-right">Revoke</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {activeInvites.map((inv) => (
                      <TableRow key={inv.id}>
                        <TableCell className="text-sm">{inv.email}</TableCell>
                        <TableCell>
                          <Badge variant="outline" className="capitalize">
                            {inv.role}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {new Date(inv.expires_at).toLocaleDateString()}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => void handleRevokeInvite(inv.id)}
                            aria-label={`Revoke invite for ${inv.email}`}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          ) : null}
        </TabsContent>

        {/* Share links tab */}
        <TabsContent value="shares" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Link2 className="size-4" />
                Share links
              </CardTitle>
              <CardDescription>
                {editable
                  ? "Select a document to create or revoke public share links."
                  : "Only workspace owners and editors can manage share links."}
              </CardDescription>
            </CardHeader>
            {editable ? (
              <CardContent className="space-y-4">
                {flatDocs.length === 0 ? (
                  <p className="rounded-md border border-dashed py-6 text-center text-sm text-muted-foreground">
                    Create a document first to manage share links.
                  </p>
                ) : (
                  <>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <div className="grid flex-1 gap-1.5">
                        <Label htmlFor="share-doc">Document</Label>
                        <Select
                          value={selectedDocId}
                          onValueChange={(v) => {
                            if (v) {
                              setSelectedDocId(v);
                              setLatestShareUrl(null);
                            }
                          }}
                        >
                          <SelectTrigger id="share-doc" className="w-full">
                            <SelectValue placeholder="Choose a document" />
                          </SelectTrigger>
                          <SelectContent>
                            {flatDocs.map((d) => (
                              <SelectItem key={d.id} value={d.id}>
                                {d.icon ? `${d.icon} ` : ""}
                                {d.title}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="grid w-full gap-1.5 sm:w-40">
                        <Label htmlFor="settings-share-role">Role</Label>
                        <Select
                          value={newShareRole}
                          onValueChange={(v) => setNewShareRole((v as InviteRole) ?? "viewer")}
                        >
                          <SelectTrigger id="settings-share-role" className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="viewer">Viewer</SelectItem>
                            <SelectItem value="commenter">Commenter</SelectItem>
                            <SelectItem value="editor">Editor</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <Button onClick={() => void handleCreateShareLink()} disabled={creatingShare}>
                        {creatingShare ? <Loader2 className="size-4 animate-spin" /> : null}
                        Create link
                      </Button>
                    </div>

                    {latestShareUrl ? (
                      <div className="space-y-1.5 rounded-lg border bg-muted/40 p-3">
                        <p className="text-xs font-medium text-muted-foreground">
                          Copy this share link now — it won&apos;t be shown again.
                        </p>
                        <div className="flex items-center gap-2">
                          <Input
                            readOnly
                            value={latestShareUrl}
                            className="h-8 font-mono text-xs"
                          />
                          <Button
                            size="icon-sm"
                            variant="outline"
                            onClick={() => void copy(latestShareUrl, setCopiedShare)}
                            aria-label="Copy share link"
                          >
                            {copiedShare ? (
                              <Check className="size-3.5" />
                            ) : (
                              <Copy className="size-3.5" />
                            )}
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {shareLinks.isLoading ? (
                      <Skeleton className="h-20 w-full" />
                    ) : activeShareLinks.length === 0 ? (
                      <p className="rounded-md border border-dashed py-4 text-center text-xs text-muted-foreground">
                        No active share links for this document.
                      </p>
                    ) : (
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Role</TableHead>
                            <TableHead>Created</TableHead>
                            <TableHead>Expires</TableHead>
                            <TableHead className="w-14 text-right">Revoke</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {activeShareLinks.map((link) => (
                            <TableRow key={link.id}>
                              <TableCell>
                                <Badge variant="secondary" className="capitalize">
                                  {link.role}
                                </Badge>
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {new Date(link.created_at).toLocaleString()}
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {link.expires_at
                                  ? new Date(link.expires_at).toLocaleDateString()
                                  : "Never"}
                              </TableCell>
                              <TableCell className="text-right">
                                <Button
                                  size="icon-xs"
                                  variant="ghost"
                                  className="text-muted-foreground hover:text-destructive"
                                  onClick={() => void handleRevokeShareLink(link.id)}
                                  aria-label="Revoke share link"
                                >
                                  <Trash2 className="size-3.5" />
                                </Button>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </>
                )}
              </CardContent>
            ) : null}
          </Card>
        </TabsContent>

        {/* Profile tab */}
        <TabsContent value="profile">
          <Card>
            <CardHeader>
              <CardTitle>Profile</CardTitle>
              <CardDescription>Your Tandem account details.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {me.isLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-12 w-64" />
                  <Skeleton className="h-8 w-80" />
                </div>
              ) : me.data ? (
                <>
                  <div className="flex items-center gap-3">
                    <Avatar className="size-12">
                      <AvatarFallback>{initials(me.data.name)}</AvatarFallback>
                    </Avatar>
                    <div>
                      <p className="font-medium">{me.data.name}</p>
                      <p className="text-sm text-muted-foreground">{me.data.email}</p>
                    </div>
                  </div>
                  <div className="grid max-w-md gap-3 pt-2">
                    <div className="grid gap-1">
                      <Label>Name</Label>
                      <Input readOnly value={me.data.name} />
                    </div>
                    <div className="grid gap-1">
                      <Label>Email</Label>
                      <Input readOnly value={me.data.email} />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Member since {new Date(me.data.created_at).toLocaleDateString()}
                    </p>
                  </div>
                </>
              ) : null}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <AlertDialog open={leaveOpen} onOpenChange={setLeaveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave workspace?</AlertDialogTitle>
            <AlertDialogDescription>
              You will lose access to all documents and boards in &ldquo;
              {workspace.data?.workspace.name}&rdquo; until you are invited back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => void handleLeaveWorkspace()}>
              Leave workspace
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
