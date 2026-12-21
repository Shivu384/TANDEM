"use client";

import * as React from "react";

export type ConnectionState = "connected" | "syncing" | "offline";

export interface CollabPeer {
  clientId: number;
  userId?: string;
  name: string;
  color: string;
  isTyping: boolean;
  isSelf: boolean;
  activeCardId?: string | null;
}

export interface CollabState {
  docId: string | null;
  status: ConnectionState;
  localReady: boolean;
  peers: CollabPeer[];
}

interface CollabContextValue {
  state: CollabState;
  setState: (next: CollabState) => void;
  clear: () => void;
}

const DEFAULT_STATE: CollabState = {
  docId: null,
  status: "offline",
  localReady: false,
  peers: [],
};

const CollabContext = React.createContext<CollabContextValue>({
  state: DEFAULT_STATE,
  setState: () => {},
  clear: () => {},
});

export function CollabProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<CollabState>(DEFAULT_STATE);
  const clear = React.useCallback(() => setState(DEFAULT_STATE), []);
  const value = React.useMemo(() => ({ state, setState, clear }), [state, clear]);

  return <CollabContext.Provider value={value}>{children}</CollabContext.Provider>;
}

export function useCollabContext() {
  return React.useContext(CollabContext);
}
