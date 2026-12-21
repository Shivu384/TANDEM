"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { useCreateBlockNote } from "@blocknote/react";
import { withCollaboration } from "@blocknote/core/yjs";
import { BlockNoteView } from "@blocknote/shadcn";
import "@blocknote/shadcn/style.css";
import type * as Y from "yjs";
import type { WebsocketProvider } from "y-websocket";
import { Download, Eye, Redo2, Undo2 } from "lucide-react";
import type { Role } from "@/lib/types";
import { downloadTextFile, sanitizeFilename } from "@/lib/export-utils";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export interface CollaborativeDocEditorProps {
  doc: Y.Doc;
  provider: WebsocketProvider;
  user: { id: string; name: string; color: string };
  editable: boolean;
  role: Role;
  docTitle?: string;
  onLocalChange: () => void;
}

export function CollaborativeDocEditor({
  doc,
  provider,
  user,
  editable,
  role,
  docTitle = "document",
  onLocalChange,
}: CollaborativeDocEditorProps) {
  const { resolvedTheme } = useTheme();

  const fragment = React.useMemo(() => doc.getXmlFragment("document-store"), [doc]);

  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        provider,
        fragment,
        user: {
          id: user.id,
          name: user.name,
          color: user.color,
        },
        showCursorLabels: "always",
      },
    }),
    [doc, provider, fragment, user.id, user.name, user.color],
  );

  // Use BlockNote's built-in Yjs UndoManager (scoped to local clientID via yUndo).
  const handleUndo = React.useCallback(() => {
    editor.undo();
  }, [editor]);

  const handleRedo = React.useCallback(() => {
    editor.redo();
  }, [editor]);

  const handleExportMarkdown = React.useCallback(async () => {
    const md = await editor.blocksToMarkdownLossy(editor.document);
    downloadTextFile(
      sanitizeFilename(docTitle, "md"),
      `# ${docTitle}\n\n${md}`,
      "text/markdown;charset=utf-8",
    );
  }, [editor, docTitle]);

  return (
    <div className="flex flex-col gap-3">
      {!editable ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/50 px-3.5 py-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <Eye className="size-3.5 shrink-0" />
            <span>
              You have <strong className="font-medium capitalize text-foreground">{role}</strong>{" "}
              access. This document is read-only.
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void handleExportMarkdown()}
          >
            <Download className="size-3" />
            Markdown
          </Button>
        </div>
      ) : (
        <div className="flex items-center justify-end gap-1">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            onClick={() => void handleExportMarkdown()}
          >
            <Download className="size-3.5" />
            Export .md
          </Button>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Undo (Ctrl/Cmd+Z)"
                  onClick={handleUndo}
                >
                  <Undo2 className="size-3.5" />
                </Button>
              }
            />
            <TooltipContent>Undo your changes (Ctrl/Cmd+Z)</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Redo (Ctrl/Cmd+Shift+Z)"
                  onClick={handleRedo}
                >
                  <Redo2 className="size-3.5" />
                </Button>
              }
            />
            <TooltipContent>Redo your changes (Ctrl/Cmd+Shift+Z)</TooltipContent>
          </Tooltip>
        </div>
      )}

      <div className="min-h-80 rounded-lg border bg-background py-4">
        <BlockNoteView
          editor={editor}
          editable={editable}
          theme={resolvedTheme === "dark" ? "dark" : "light"}
          onChange={() => {
            if (editable) onLocalChange();
          }}
        />
      </div>
    </div>
  );
}
