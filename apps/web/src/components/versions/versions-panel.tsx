"use client";

import * as React from "react";
import * as Y from "yjs";
import { useTheme } from "next-themes";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCreateBlockNote } from "@blocknote/react";
import { withCollaboration } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/shadcn";
import "@blocknote/shadcn/style.css";
import { History, Loader2, RotateCcw, Save } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import type { DocVersionMeta, DocumentType } from "@/lib/types";
import { base64ToUint8, restoreYjsSnapshot, uint8ToBase64 } from "@/lib/yjs-restore";
import { readCards, readColumns } from "@/lib/kanban-model";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";

function DocVersionPreview({ bytes }: { bytes: Uint8Array }) {
  const { resolvedTheme } = useTheme();
  const previewDoc = React.useMemo(() => {
    const d = new Y.Doc();
    if (bytes.byteLength > 0 && !(bytes.byteLength === 2 && bytes[0] === 0 && bytes[1] === 0)) {
      Y.applyUpdate(d, bytes);
    }
    return d;
  }, [bytes]);

  React.useEffect(() => () => previewDoc.destroy(), [previewDoc]);

  const fragment = React.useMemo(() => previewDoc.getXmlFragment("document-store"), [previewDoc]);
  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        fragment,
        user: { name: "Preview", color: "#64748b" },
      },
    }),
    [previewDoc, fragment],
  );

  return (
    <div className="max-h-72 overflow-y-auto rounded-md border bg-muted/20 py-2">
      <BlockNoteView
        editor={editor}
        editable={false}
        theme={resolvedTheme === "dark" ? "dark" : "light"}
      />
    </div>
  );
}

function BoardVersionPreview({ bytes }: { bytes: Uint8Array }) {
  const snapshot = React.useMemo(() => {
    const d = new Y.Doc();
    try {
      if (bytes.byteLength > 0 && !(bytes.byteLength === 2 && bytes[0] === 0 && bytes[1] === 0)) {
        Y.applyUpdate(d, bytes);
      }
      return { columns: readColumns(d), cards: readCards(d) };
    } finally {
      d.destroy();
    }
  }, [bytes]);

  return (
    <div className="flex max-h-72 gap-2 overflow-auto rounded-md border bg-muted/20 p-3">
      {snapshot.columns.length === 0 ? (
        <p className="text-xs text-muted-foreground">Empty board snapshot.</p>
      ) : (
        snapshot.columns.map((col) => (
          <div
            key={col.id}
            className="w-44 shrink-0 space-y-1.5 rounded-md border bg-background p-2"
          >
            <p className="truncate text-xs font-semibold">{col.title}</p>
            {snapshot.cards
              .filter((c) => c.columnId === col.id)
              .map((c) => (
                <div key={c.id} className="rounded-sm border bg-muted/30 px-2 py-1 text-[11px]">
                  {c.title}
                </div>
              ))}
          </div>
        ))
      )}
    </div>
  );
}

export function VersionsPanel({
  open,
  onOpenChange,
  docId,
  docType,
  ydoc,
  editable,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  docId: string;
  docType: DocumentType;
  ydoc: Y.Doc | null;
  editable: boolean;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [selected, setSelected] = React.useState<DocVersionMeta | null>(null);
  const [confirmOpen, setConfirmOpen] = React.useState(false);

  const versionsQuery = useQuery({
    queryKey: ["document", docId, "versions"],
    queryFn: async () => (await api.versions.list(docId)).versions,
    enabled: open && Boolean(docId),
  });

  const detailQuery = useQuery({
    queryKey: ["document", docId, "version", selected?.id],
    queryFn: () => api.versions.get(docId, selected!.id),
    enabled: open && Boolean(selected?.id),
  });

  const previewBytes = React.useMemo(() => {
    if (!detailQuery.data?.data) return null;
    try {
      return base64ToUint8(detailQuery.data.data);
    } catch {
      return null;
    }
  }, [detailQuery.data?.data]);

  async function handleSaveVersion(e: React.FormEvent) {
    e.preventDefault();
    if (!ydoc || !name.trim()) return;
    setSaving(true);
    try {
      const encoded = uint8ToBase64(Y.encodeStateAsUpdate(ydoc));
      await api.versions.create(docId, { name: name.trim(), data: encoded });
      setName("");
      await queryClient.invalidateQueries({ queryKey: ["document", docId, "versions"] });
      toast.success("Version saved");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to save version");
    } finally {
      setSaving(false);
    }
  }

  function handleRestore() {
    if (!ydoc || !previewBytes || !selected) return;
    restoreYjsSnapshot(ydoc, previewBytes, docType);
    setConfirmOpen(false);
    onOpenChange(false);
    toast.success(`Restored "${selected.name}"`);
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="flex w-full flex-col gap-4 overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle className="flex items-center gap-2">
              <History className="size-4" />
              Version history
            </SheetTitle>
            <SheetDescription>
              Auto-saved every 30 minutes of activity, or save a named snapshot anytime.
            </SheetDescription>
          </SheetHeader>

          {editable ? (
            <form onSubmit={handleSaveVersion} className="flex gap-2">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Version name (e.g. Before launch)…"
                maxLength={120}
                className="h-8 text-xs"
                required
              />
              <Button type="submit" size="sm" disabled={saving || !ydoc}>
                {saving ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Save className="size-3.5" />
                )}
                Save
              </Button>
            </form>
          ) : null}

          <div className="space-y-1.5">
            {versionsQuery.isLoading ? (
              <>
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </>
            ) : (versionsQuery.data?.length ?? 0) === 0 ? (
              <p className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground">
                No versions saved yet.
              </p>
            ) : (
              (versionsQuery.data ?? []).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setSelected(v)}
                  className={`flex w-full flex-col items-start gap-0.5 rounded-md border px-3 py-2 text-left text-xs transition-colors hover:bg-muted/50 ${
                    selected?.id === v.id ? "border-primary bg-muted/60" : ""
                  }`}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="truncate font-medium">{v.name}</span>
                    {!v.created_by_name ? (
                      <Badge variant="outline" className="text-[10px]">
                        Auto
                      </Badge>
                    ) : null}
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {new Date(v.created_at).toLocaleString()}
                    {v.created_by_name ? ` • ${v.created_by_name}` : ""}
                  </span>
                </button>
              ))
            )}
          </div>

          {selected ? (
            <div className="space-y-2 border-t pt-4">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium">Preview: {selected.name}</p>
                {editable && previewBytes ? (
                  <Button size="xs" onClick={() => setConfirmOpen(true)}>
                    <RotateCcw className="size-3" />
                    Restore
                  </Button>
                ) : null}
              </div>
              {detailQuery.isLoading ? (
                <Skeleton className="h-40 w-full" />
              ) : previewBytes ? (
                docType === "board" ? (
                  <BoardVersionPreview bytes={previewBytes} />
                ) : (
                  <DocVersionPreview bytes={previewBytes} />
                )
              ) : (
                <p className="text-xs text-muted-foreground">Unable to preview snapshot.</p>
              )}
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Restore version?</AlertDialogTitle>
            <AlertDialogDescription>
              This replaces the current content with &ldquo;{selected?.name}&rdquo; in a single
              transaction. Connected collaborators will receive the update immediately.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleRestore}>Restore version</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
