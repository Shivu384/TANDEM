"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const queryKeys = {
  me: ["me"] as const,
  workspaces: ["workspaces"] as const,
  workspace: (workspaceId: string) => ["workspace", workspaceId] as const,
  members: (workspaceId: string) => ["workspace", workspaceId, "members"] as const,
  invites: (workspaceId: string) => ["workspace", workspaceId, "invites"] as const,
  documents: (workspaceId: string) => ["workspace", workspaceId, "documents"] as const,
  trash: (workspaceId: string) => ["workspace", workspaceId, "trash"] as const,
  favorites: (workspaceId: string) => ["workspace", workspaceId, "favorites"] as const,
  document: (docId: string) => ["document", docId] as const,
  shareLinks: (docId: string) => ["document", docId, "share-links"] as const,
};

export function useMe() {
  return useQuery({
    queryKey: queryKeys.me,
    queryFn: async () => (await api.auth.me()).user,
    retry: false,
  });
}

export function useWorkspaces() {
  return useQuery({
    queryKey: queryKeys.workspaces,
    queryFn: async () => (await api.workspaces.list()).workspaces,
  });
}

export function useWorkspace(workspaceId: string) {
  return useQuery({
    queryKey: queryKeys.workspace(workspaceId),
    queryFn: () => api.workspaces.get(workspaceId),
    enabled: Boolean(workspaceId),
  });
}

export function useMembers(workspaceId: string) {
  return useQuery({
    queryKey: queryKeys.members(workspaceId),
    queryFn: async () => (await api.workspaces.members(workspaceId)).members,
    enabled: Boolean(workspaceId),
  });
}

export function useInvites(workspaceId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.invites(workspaceId),
    queryFn: async () => (await api.invites.list(workspaceId)).invites,
    enabled: Boolean(workspaceId) && enabled,
  });
}

export function useDocumentTree(workspaceId: string) {
  return useQuery({
    queryKey: queryKeys.documents(workspaceId),
    queryFn: async () => (await api.documents.listTree(workspaceId)).documents,
    enabled: Boolean(workspaceId),
  });
}

export function useTrash(workspaceId: string) {
  return useQuery({
    queryKey: queryKeys.trash(workspaceId),
    queryFn: async () => (await api.documents.listTrash(workspaceId)).documents,
    enabled: Boolean(workspaceId),
  });
}

export function useFavorites(workspaceId: string) {
  return useQuery({
    queryKey: queryKeys.favorites(workspaceId),
    queryFn: async () => (await api.favorites.list(workspaceId)).favorites,
    enabled: Boolean(workspaceId),
  });
}

export function useDocument(docId: string) {
  return useQuery({
    queryKey: queryKeys.document(docId),
    queryFn: () => api.documents.get(docId),
    enabled: Boolean(docId),
  });
}

export function useShareLinks(docId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.shareLinks(docId),
    queryFn: async () => (await api.shareLinks.list(docId)).share_links,
    enabled: Boolean(docId) && enabled,
  });
}
