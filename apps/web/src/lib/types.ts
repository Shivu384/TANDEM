export type Role = "owner" | "editor" | "commenter" | "viewer";
export type InviteRole = "editor" | "commenter" | "viewer";
export type DocumentType = "doc" | "board";

export interface NullUUID {
  UUID?: string;
  Valid?: boolean;
}

export interface User {
  id: string;
  email: string;
  name: string;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface Workspace {
  id: string;
  name: string;
  created_by?: string | NullUUID | null;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceListItem {
  id: string;
  name: string;
  created_by?: string | NullUUID | null;
  created_at: string;
  updated_at: string;
  role: Role;
  joined_at: string;
}

export interface WorkspaceMember {
  workspace_id: string;
  user_id: string;
  role: Role;
  joined_at: string;
  email: string;
  name: string;
  avatar_url: string | null;
}

export interface WorkspaceInvite {
  id: string;
  workspace_id: string;
  email: string;
  role: InviteRole;
  invited_by?: string | NullUUID | null;
  expires_at: string;
  accepted_at: string | null;
  accepted_by?: string | NullUUID | null;
  revoked_at: string | null;
  created_at: string;
}

export interface CreateInviteResponse {
  invite: WorkspaceInvite;
  token: string;
  invite_url: string;
}

export interface DocumentItem {
  id: string;
  workspace_id: string;
  parent_id: string | NullUUID | null;
  type: DocumentType;
  title: string;
  icon: string;
  created_by?: string | NullUUID | null;
  trashed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentNode {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  type: DocumentType;
  title: string;
  icon: string;
  created_by: string | null;
  trashed_at: string | null;
  created_at: string;
  updated_at: string;
  is_favorite: boolean;
  children: DocumentNode[];
}

export interface FavoriteDocument {
  id: string;
  workspace_id: string;
  parent_id: string | NullUUID | null;
  type: DocumentType;
  title: string;
  icon: string;
  created_by?: string | NullUUID | null;
  trashed_at: string | null;
  created_at: string;
  updated_at: string;
  favorited_at: string;
}

export interface DocumentDetailResponse {
  document: DocumentItem;
  role: Role;
  via_share: boolean;
  is_favorite: boolean;
}

export interface ShareLink {
  id: string;
  doc_id: string;
  role: InviteRole;
  created_by?: string | NullUUID | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface CreateShareLinkResponse {
  share_link: ShareLink;
  token: string;
  share_url: string;
}

export interface ApiErrorPayload {
  error: {
    code: string;
    message: string;
    details?: Record<string, string>;
    request_id?: string;
  };
}

export interface SearchResult {
  id: string;
  workspace_id: string;
  type: DocumentType;
  title: string;
  icon: string;
  updated_at: string;
  rank: number;
  snippet: string;
}

export interface DocVersionMeta {
  id: string;
  doc_id: string;
  name: string;
  created_by?: string | NullUUID | null;
  created_by_name: string;
  created_at: string;
}

export interface CommentItem {
  id: string;
  thread_id: string;
  author_id?: string | NullUUID | null;
  author_name: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export interface CommentThread {
  id: string;
  doc_id: string;
  anchor_id: string;
  created_by?: string | NullUUID | null;
  resolved_at: string | null;
  resolved_by?: string | NullUUID | null;
  created_at: string;
  updated_at: string;
  comments: CommentItem[];
}

export interface NotificationItem {
  id: string;
  user_id: string;
  type: "mention" | "invite" | "comment_reply";
  workspace_id?: string | NullUUID | null;
  doc_id?: string | NullUUID | null;
  actor_id?: string | NullUUID | null;
  actor_name: string;
  payload: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
}

export interface ActivityItem {
  id: string;
  doc_id: string;
  user_id?: string | NullUUID | null;
  user_name: string;
  action: "edited" | "version_saved" | "commented" | "shared";
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export function extractUUID(value: string | NullUUID | null | undefined): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (value.Valid && value.UUID) return value.UUID;
  return null;
}
