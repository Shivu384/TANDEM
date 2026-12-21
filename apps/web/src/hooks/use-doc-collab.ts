"use client";

import * as React from "react";
import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { WebsocketProvider } from "y-websocket";
import { api, ApiError, WS_BASE_URL } from "@/lib/api";
import { getUserColor } from "@/lib/collab-colors";
import type { CollabPeer, ConnectionState } from "@/components/collab/collab-context";

const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;
const TYPING_TIMEOUT_MS = 2_000;
const TYPING_STALE_MS = 4_000;

interface UseDocCollabInput {
  docId: string;
  user: { id: string; name: string } | null;
  enabled: boolean;
}

export interface DocCollabSession {
  doc: Y.Doc | null;
  provider: WebsocketProvider | null;
  status: ConnectionState;
  localReady: boolean;
  peers: CollabPeer[];
  userColor: string;
  notifyTyping: () => void;
  setActiveCardId: (cardId: string | null) => void;
  docDeleted: boolean;
  sessionExpired: boolean;
}

/**
 * Shared hook used by both documents and kanban boards.
 * Creates a Y.Doc backed by IndexedDB offline storage and a y-websocket WebsocketProvider
 * that fetches a fresh single-use /ws-ticket before every connect and reconnect,
 * with exponential backoff + jitter.
 */
export function useCollabDoc({ docId, user, enabled }: UseDocCollabInput): DocCollabSession {
  const userId = user?.id ?? "";
  const userName = user?.name ?? "";
  const userColor = React.useMemo(() => getUserColor(userId || "anonymous"), [userId]);

  const [doc, setDoc] = React.useState<Y.Doc | null>(null);
  const [provider, setProvider] = React.useState<WebsocketProvider | null>(null);
  const [status, setStatus] = React.useState<ConnectionState>("syncing");
  const [localReady, setLocalReady] = React.useState(false);
  const [peers, setPeers] = React.useState<CollabPeer[]>([]);
  const [docDeleted, setDocDeleted] = React.useState(false);
  const [sessionExpired, setSessionExpired] = React.useState(false);

  const providerRef = React.useRef<WebsocketProvider | null>(null);
  const typingTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const notifyTyping = React.useCallback(() => {
    const p = providerRef.current;
    if (!p) return;
    p.awareness.setLocalStateField("typing", { active: true, at: Date.now() });
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
    }
    typingTimerRef.current = setTimeout(() => {
      providerRef.current?.awareness.setLocalStateField("typing", {
        active: false,
        at: Date.now(),
      });
    }, TYPING_TIMEOUT_MS);
  }, []);

  const setActiveCardId = React.useCallback((cardId: string | null) => {
    providerRef.current?.awareness.setLocalStateField("activeCardId", cardId);
  }, []);

  React.useEffect(() => {
    if (!enabled || !docId || !userId) {
      setDoc(null);
      setProvider(null);
      providerRef.current = null;
      setLocalReady(false);
      setPeers([]);
      setStatus("offline");
      return;
    }

    let disposed = false;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let connecting = false;

    const ydoc = new Y.Doc();
    const idb = new IndexeddbPersistence(`tandem-doc-${docId}`, ydoc);

    // connect: false so we control every handshake with a fresh single-use ticket.
    const wsProvider = new WebsocketProvider(`${WS_BASE_URL}/ws/docs`, docId, ydoc, {
      connect: false,
      disableBc: false,
    });
    wsProvider.shouldConnect = false;
    providerRef.current = wsProvider;

    wsProvider.awareness.setLocalStateField("user", {
      id: userId,
      name: userName,
      color: userColor,
    });
    wsProvider.awareness.setLocalStateField("typing", { active: false, at: 0 });

    const clearReconnectTimer = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setStatus("offline");
        return;
      }
      const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, attempt));
      const jittered = Math.round(exp * (0.5 + Math.random()));
      attempt = Math.min(attempt + 1, 10);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        void connectWithFreshTicket();
      }, jittered);
    };

    const connectWithFreshTicket = async () => {
      if (disposed || connecting) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        setStatus("offline");
        return;
      }
      clearReconnectTimer();
      connecting = true;
      setStatus("syncing");
      try {
        const { ticket } = await api.ws.issueTicket(docId);
        if (disposed) return;
        wsProvider.params = { ticket };
        // y-websocket sets shouldConnect=true on connect(); we intercept disconnect to fetch a new ticket.
        wsProvider.connect();
      } catch (err) {
        if (disposed) return;
        if (err instanceof ApiError && err.status === 401) {
          setSessionExpired(true);
          setStatus("offline");
          return;
        }
        if (err instanceof ApiError && err.status === 404) {
          setDocDeleted(true);
          setStatus("offline");
          return;
        }
        setStatus("offline");
        scheduleReconnect();
      } finally {
        connecting = false;
      }
    };

    const readPeers = () => {
      const now = Date.now();
      const selfId = wsProvider.awareness.clientID;
      const list: CollabPeer[] = [];
      wsProvider.awareness.getStates().forEach((state, clientId) => {
        const u = state.user as { id?: string; name?: string; color?: string } | undefined;
        if (!u?.name) return;
        const typing = state.typing as { active?: boolean; at?: number } | undefined;
        const isTyping = Boolean(typing?.active && typing.at && now - typing.at < TYPING_STALE_MS);
        const activeCardId = typeof state.activeCardId === "string" ? state.activeCardId : null;
        list.push({
          clientId,
          userId: u.id,
          name: u.name,
          color: u.color ?? getUserColor(u.id ?? String(clientId)),
          isTyping,
          isSelf: clientId === selfId,
          activeCardId,
        });
      });
      setPeers(list);
    };

    const handleIdbSynced = () => {
      if (!disposed) setLocalReady(true);
    };
    const handleStatus = (event: { status: "connected" | "disconnected" | "connecting" }) => {
      if (disposed) return;
      if (event.status === "connected") {
        attempt = 0;
        clearReconnectTimer();
        setStatus(wsProvider.synced ? "connected" : "syncing");
      } else if (event.status === "connecting") {
        setStatus("syncing");
      } else {
        // Stop y-websocket's internal reconnect loop so it never reuses a consumed single-use ticket.
        if (wsProvider.shouldConnect) {
          wsProvider.shouldConnect = false;
          wsProvider.disconnect();
        }
        setStatus("offline");
        scheduleReconnect();
      }
    };
    const handleSync = (isSynced: boolean) => {
      if (disposed) return;
      if (isSynced && wsProvider.wsconnected) {
        setStatus("connected");
      } else if (wsProvider.wsconnected) {
        setStatus("syncing");
      }
    };
    const handleConnectionClose = (event: CloseEvent | null) => {
      if (disposed || !event) return;
      if (event.code === 4404) {
        wsProvider.shouldConnect = false;
        setDocDeleted(true);
        setStatus("offline");
        clearReconnectTimer();
      }
    };
    const handleOnline = () => {
      attempt = 0;
      clearReconnectTimer();
      void connectWithFreshTicket();
    };
    const handleOffline = () => {
      clearReconnectTimer();
      wsProvider.shouldConnect = false;
      wsProvider.disconnect();
      setStatus("offline");
    };

    idb.once("synced", handleIdbSynced);
    wsProvider.on("status", handleStatus);
    wsProvider.on("sync", handleSync);
    wsProvider.on("connection-close", handleConnectionClose);
    wsProvider.awareness.on("change", readPeers);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const typingSweep = setInterval(readPeers, 1_500);

    setDoc(ydoc);
    setProvider(wsProvider);
    readPeers();
    void connectWithFreshTicket();

    return () => {
      disposed = true;
      clearReconnectTimer();
      clearInterval(typingSweep);
      if (typingTimerRef.current) {
        clearTimeout(typingTimerRef.current);
        typingTimerRef.current = null;
      }
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      idb.off("synced", handleIdbSynced);
      wsProvider.off("status", handleStatus);
      wsProvider.off("sync", handleSync);
      wsProvider.off("connection-close", handleConnectionClose);
      wsProvider.awareness.off("change", readPeers);
      wsProvider.shouldConnect = false;
      wsProvider.destroy();
      void idb.destroy();
      ydoc.destroy();
      providerRef.current = null;
    };
  }, [docId, userId, userName, userColor, enabled]);

  return {
    doc,
    provider,
    status,
    localReady,
    peers,
    userColor,
    notifyTyping,
    setActiveCardId,
    docDeleted,
    sessionExpired,
  };
}

// Backwards-compatible alias for existing imports.
export const useDocCollab = useCollabDoc;
