import type {
  ActivityItem,
  ApiErrorPayload,
  CommentItem,
  CommentThread,
  CreateInviteResponse,
  CreateShareLinkResponse,
  DocumentDetailResponse,
  DocumentItem,
  DocumentNode,
  DocumentType,
  DocVersionMeta,
  FavoriteDocument,
  InviteRole,
  NotificationItem,
  Role,
  SearchResult,
  ShareLink,
  User,
  Workspace,
  WorkspaceInvite,
  WorkspaceListItem,
  WorkspaceMember,
} from "@/lib/types";

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") ?? "http://localhost:8080";

export const WS_BASE_URL =
  process.env.NEXT_PUBLIC_WS_URL?.replace(/\/$/, "") ?? "ws://localhost:8080";

const CSRF_COOKIE_NAME = "tandem_csrf";
const CSRF_HEADER_NAME = "X-CSRF-Token";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, string>;
  requestId?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, string>,
    requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const cookies = document.cookie ? document.cookie.split("; ") : [];
  for (const entry of cookies) {
    const idx = entry.indexOf("=");
    if (idx === -1) continue;
    if (entry.slice(0, idx) === name) {
      return decodeURIComponent(entry.slice(idx + 1));
    }
  }
  return null;
}

let inflightRefresh: Promise<boolean> | null = null;

async function ensureCsrfToken(): Promise<string | null> {
  const existing = readCookie(CSRF_COOKIE_NAME);
  if (existing) return existing;
  try {
    const res = await fetch(`${API_BASE_URL}/api/v1/auth/csrf`, {
      method: "GET",
      credentials: "include",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { csrf_token?: string };
    return data.csrf_token ?? readCookie(CSRF_COOKIE_NAME);
  } catch {
    return null;
  }
}

async function refreshSession(): Promise<boolean> {
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    try {
      const csrf = await ensureCsrfToken();
      const headers: Record<string, string> = {};
      if (csrf) {
        headers[CSRF_HEADER_NAME] = csrf;
      }
      const res = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers,
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  skipRefresh?: boolean;
}

async function parseError(res: Response): Promise<ApiError> {
  try {
    const payload = (await res.json()) as Partial<ApiErrorPayload>;
    if (payload.error) {
      return new ApiError(
        res.status,
        payload.error.code || "api_error",
        payload.error.message || res.statusText,
        payload.error.details,
        payload.error.request_id,
      );
    }
  } catch {
    // Non-JSON error response
  }
  return new ApiError(res.status, "api_error", res.statusText || "Request failed");
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {
    ...(options.headers ?? {}),
  };

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  if (MUTATING_METHODS.has(method)) {
    const csrf = readCookie(CSRF_COOKIE_NAME) ?? (await ensureCsrfToken());
    if (csrf) {
      headers[CSRF_HEADER_NAME] = csrf;
    }
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    credentials: "include",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 401 && !options.skipRefresh) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return request<T>(path, { ...options, skipRefresh: true });
    }
  }

  if (!res.ok) {
    throw await parseError(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const api = {
  auth: {
    csrf: () => request<{ csrf_token: string }>("/api/v1/auth/csrf", { skipRefresh: true }),
    signup: (body: { email: string; password: string; name: string }) =>
      request<{ user: User }>("/api/v1/auth/signup", {
        method: "POST",
        body,
        skipRefresh: true,
      }),
    login: (body: { email: string; password: string }) =>
      request<{ user: User }>("/api/v1/auth/login", {
        method: "POST",
        body,
        skipRefresh: true,
      }),
    refresh: () =>
      request<{ user: User }>("/api/v1/auth/refresh", {
        method: "POST",
        skipRefresh: true,
      }),
    logout: () =>
      request<{ status: string }>("/api/v1/auth/logout", {
        method: "POST",
        skipRefresh: true,
      }),
    me: () => request<{ user: User }>("/api/v1/me"),
  },

  ws: {
    issueTicket: (docId?: string) =>
      request<{ ticket: string; expires_at: string }>("/api/v1/ws-ticket", {
        method: "POST",
        body: docId ? { doc_id: docId } : {},
      }),
  },

  workspaces: {
    list: () => request<{ workspaces: WorkspaceListItem[] }>("/api/v1/workspaces"),
    create: (body: { name: string }) =>
      request<{ workspace: Workspace; role: Role }>("/api/v1/workspaces", {
        method: "POST",
        body,
      }),
    get: (workspaceId: string) =>
      request<{ workspace: Workspace; role: Role }>(`/api/v1/workspaces/${workspaceId}`),
    rename: (workspaceId: string, body: { name: string }) =>
      request<{ workspace: Workspace }>(`/api/v1/workspaces/${workspaceId}`, {
        method: "PATCH",
        body,
      }),
    delete: (workspaceId: string) =>
      request<{ status: string }>(`/api/v1/workspaces/${workspaceId}`, {
        method: "DELETE",
      }),
    members: (workspaceId: string) =>
      request<{ members: WorkspaceMember[] }>(`/api/v1/workspaces/${workspaceId}/members`),
    updateMemberRole: (workspaceId: string, memberId: string, role: Role) =>
      request<{ member: { workspace_id: string; user_id: string; role: Role } }>(
        `/api/v1/workspaces/${workspaceId}/members/${memberId}`,
        { method: "PATCH", body: { role } },
      ),
    removeMember: (workspaceId: string, memberId: string) =>
      request<{ status: string }>(`/api/v1/workspaces/${workspaceId}/members/${memberId}`, {
        method: "DELETE",
      }),
    leave: (workspaceId: string) =>
      request<{ status: string }>(`/api/v1/workspaces/${workspaceId}/leave`, {
        method: "POST",
      }),
  },

  invites: {
    list: (workspaceId: string) =>
      request<{ invites: WorkspaceInvite[] }>(`/api/v1/workspaces/${workspaceId}/invites`),
    create: (workspaceId: string, body: { email: string; role: InviteRole }) =>
      request<CreateInviteResponse>(`/api/v1/workspaces/${workspaceId}/invites`, {
        method: "POST",
        body,
      }),
    revoke: (workspaceId: string, inviteId: string) =>
      request<{ status: string }>(`/api/v1/workspaces/${workspaceId}/invites/${inviteId}`, {
        method: "DELETE",
      }),
    accept: (token: string) =>
      request<{ member: { workspace_id: string; user_id: string; role: Role } }>(
        `/api/v1/invites/${encodeURIComponent(token)}/accept`,
        { method: "POST" },
      ),
  },

  documents: {
    listTree: (workspaceId: string) =>
      request<{ documents: DocumentNode[] }>(`/api/v1/workspaces/${workspaceId}/documents`),
    listTrash: (workspaceId: string) =>
      request<{ documents: DocumentItem[] }>(`/api/v1/workspaces/${workspaceId}/documents/trash`),
    create: (
      workspaceId: string,
      body: { type: DocumentType; title: string; icon?: string; parent_id?: string | null },
    ) =>
      request<{ document: DocumentItem }>(`/api/v1/workspaces/${workspaceId}/documents`, {
        method: "POST",
        body: {
          type: body.type,
          title: body.title,
          icon: body.icon ?? "",
          ...(body.parent_id ? { parent_id: body.parent_id } : {}),
        },
      }),
    get: (docId: string, shareToken?: string) =>
      request<DocumentDetailResponse>(`/api/v1/documents/${docId}`, {
        headers: shareToken ? { "X-Share-Token": shareToken } : undefined,
      }),
    update: (
      docId: string,
      body: { title?: string; icon?: string; parent_id?: string; move_to_root?: boolean },
    ) =>
      request<{ document: DocumentItem }>(`/api/v1/documents/${docId}`, {
        method: "PATCH",
        body,
      }),
    trash: (docId: string) =>
      request<{ status: string; trashed_at: string }>(`/api/v1/documents/${docId}/trash`, {
        method: "POST",
      }),
    restore: (docId: string) =>
      request<{ document?: DocumentItem; status?: string }>(`/api/v1/documents/${docId}/restore`, {
        method: "POST",
      }),
    deleteForever: (docId: string) =>
      request<{ status: string }>(`/api/v1/documents/${docId}`, {
        method: "DELETE",
      }),
  },

  favorites: {
    list: (workspaceId: string) =>
      request<{ favorites: FavoriteDocument[] }>(`/api/v1/workspaces/${workspaceId}/favorites`),
    add: (docId: string) =>
      request<{ status: string }>(`/api/v1/documents/${docId}/favorite`, {
        method: "PUT",
      }),
    remove: (docId: string) =>
      request<{ status: string }>(`/api/v1/documents/${docId}/favorite`, {
        method: "DELETE",
      }),
  },

  shareLinks: {
    list: (docId: string) =>
      request<{ share_links: ShareLink[] }>(`/api/v1/documents/${docId}/share-links`),
    create: (docId: string, body: { role: InviteRole; expires_at?: string | null }) =>
      request<CreateShareLinkResponse>(`/api/v1/documents/${docId}/share-links`, {
        method: "POST",
        body: {
          role: body.role,
          ...(body.expires_at ? { expires_at: body.expires_at } : {}),
        },
      }),
    revoke: (docId: string, linkId: string) =>
      request<{ status: string }>(`/api/v1/documents/${docId}/share-links/${linkId}`, {
        method: "DELETE",
      }),
    resolve: (token: string) =>
      request<{ document: DocumentItem; role: InviteRole; expires_at: string | null }>(
        `/api/v1/share-links/${encodeURIComponent(token)}`,
        { skipRefresh: true },
      ),
  },

  search: {
    workspace: (workspaceId: string, q: string) =>
      request<{ results: SearchResult[] }>(
        `/api/v1/workspaces/${workspaceId}/search?q=${encodeURIComponent(q)}`,
      ),
  },

  versions: {
    list: (docId: string) =>
      request<{ versions: DocVersionMeta[] }>(`/api/v1/documents/${docId}/versions`),
    create: (docId: string, body: { name: string; data?: string }) =>
      request<{ version: DocVersionMeta }>(`/api/v1/documents/${docId}/versions`, {
        method: "POST",
        body,
      }),
    get: (docId: string, versionId: string) =>
      request<{ version: DocVersionMeta; data: string }>(
        `/api/v1/documents/${docId}/versions/${versionId}`,
      ),
  },

  comments: {
    list: (docId: string, status: "all" | "open" | "resolved" = "all") =>
      request<{ threads: CommentThread[] }>(`/api/v1/documents/${docId}/comments?status=${status}`),
    create: (
      docId: string,
      body: { anchor_id: string; body: string; mentioned_user_ids?: string[] },
    ) =>
      request<{ thread: CommentThread }>(`/api/v1/documents/${docId}/comments`, {
        method: "POST",
        body,
      }),
    reply: (
      docId: string,
      threadId: string,
      body: { body: string; mentioned_user_ids?: string[] },
    ) =>
      request<{ comment: CommentItem }>(`/api/v1/documents/${docId}/comments/${threadId}/replies`, {
        method: "POST",
        body,
      }),
    update: (commentId: string, body: string) =>
      request<{ comment: CommentItem }>(`/api/v1/comments/${commentId}`, {
        method: "PATCH",
        body: { body },
      }),
    delete: (commentId: string) =>
      request<{ status: string }>(`/api/v1/comments/${commentId}`, {
        method: "DELETE",
      }),
    resolve: (docId: string, threadId: string) =>
      request<{ thread: CommentThread }>(
        `/api/v1/documents/${docId}/comments/${threadId}/resolve`,
        { method: "POST" },
      ),
    reopen: (docId: string, threadId: string) =>
      request<{ thread: CommentThread }>(`/api/v1/documents/${docId}/comments/${threadId}/reopen`, {
        method: "POST",
      }),
  },

  notifications: {
    list: () =>
      request<{ notifications: NotificationItem[]; unread_count: number }>("/api/v1/notifications"),
    markRead: (notificationId: string) =>
      request<{ status: string }>(`/api/v1/notifications/${notificationId}/read`, {
        method: "POST",
      }),
    markAllRead: () =>
      request<{ status: string }>("/api/v1/notifications/read-all", {
        method: "POST",
      }),
  },

  activity: {
    list: (docId: string) =>
      request<{ activity: ActivityItem[] }>(`/api/v1/documents/${docId}/activity`),
  },
};
