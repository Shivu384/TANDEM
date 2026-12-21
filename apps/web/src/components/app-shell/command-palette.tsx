"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { FilePlus2, FileText, KanbanSquare, Moon, Search, Sun } from "lucide-react";
import { toast } from "sonner";
import { api, ApiError } from "@/lib/api";
import { queryKeys, useDocumentTree } from "@/lib/queries";
import type { DocumentType } from "@/lib/types";
import { flattenTree } from "@/components/app-shell/doc-utils";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";

/**
 * Safely renders Postgres ts_headline snippets containing <mark>...</mark> without dangerouslySetInnerHTML.
 */
function HighlightedSnippet({ text }: { text: string }) {
  const parts = text.split(/(<mark>.*?<\/mark>)/g);
  return (
    <span className="line-clamp-1 text-xs text-muted-foreground">
      {parts.map((part, idx) => {
        if (part.startsWith("<mark>") && part.endsWith("</mark>")) {
          return (
            <mark
              key={idx}
              className="rounded-xs bg-amber-200/70 px-0.5 text-foreground dark:bg-amber-500/30"
            >
              {part.slice(6, -7)}
            </mark>
          );
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
      })}
    </span>
  );
}

export function CommandPalette({
  workspaceId,
  editable,
  open,
  onOpenChange,
}: {
  workspaceId: string;
  editable: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { resolvedTheme, setTheme } = useTheme();
  const tree = useDocumentTree(workspaceId);

  const [query, setQuery] = React.useState("");
  const [debounced, setDebounced] = React.useState("");

  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 180);
    return () => clearTimeout(t);
  }, [query]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  const searchQuery = useQuery({
    queryKey: ["workspace", workspaceId, "search", debounced],
    queryFn: async () => (await api.search.workspace(workspaceId, debounced)).results,
    enabled: open && debounced.length > 0,
  });

  const recentDocs = React.useMemo(() => {
    return flattenTree(tree.data ?? [])
      .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())
      .slice(0, 6);
  }, [tree.data]);

  async function handleCreate(type: DocumentType) {
    onOpenChange(false);
    try {
      const { document } = await api.documents.create(workspaceId, {
        type,
        title: type === "board" ? "Untitled board" : "Untitled",
        icon: type === "board" ? "📋" : "📄",
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.documents(workspaceId) });
      toast.success(type === "board" ? "Board created" : "Document created");
      router.push(`/w/${workspaceId}/d/${document.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Failed to create page");
    }
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <Command shouldFilter={false}>
        <CommandInput
          placeholder="Search docs & boards, or run an action…"
          value={query}
          onValueChange={setQuery}
        />
        <CommandList>
          <CommandEmpty>
            {searchQuery.isFetching ? "Searching…" : "No matching pages found."}
          </CommandEmpty>

          {debounced.length > 0 && (searchQuery.data?.length ?? 0) > 0 ? (
            <CommandGroup heading="Search results">
              {(searchQuery.data ?? []).map((hit) => (
                <CommandItem
                  key={hit.id}
                  value={hit.id}
                  onSelect={() => {
                    onOpenChange(false);
                    setQuery("");
                    router.push(`/w/${workspaceId}/d/${hit.id}`);
                  }}
                >
                  {hit.icon ? (
                    <span className="text-sm">{hit.icon}</span>
                  ) : hit.type === "board" ? (
                    <KanbanSquare className="size-4 text-muted-foreground" />
                  ) : (
                    <FileText className="size-4 text-muted-foreground" />
                  )}
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{hit.title}</span>
                    {hit.snippet ? <HighlightedSnippet text={hit.snippet} /> : null}
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}

          {debounced.length === 0 && recentDocs.length > 0 ? (
            <CommandGroup heading="Recent">
              {recentDocs.map((doc) => (
                <CommandItem
                  key={doc.id}
                  value={doc.id}
                  onSelect={() => {
                    onOpenChange(false);
                    router.push(`/w/${workspaceId}/d/${doc.id}`);
                  }}
                >
                  {doc.icon ? (
                    <span className="text-sm">{doc.icon}</span>
                  ) : doc.type === "board" ? (
                    <KanbanSquare className="size-4 text-muted-foreground" />
                  ) : (
                    <FileText className="size-4 text-muted-foreground" />
                  )}
                  <span className="truncate">{doc.title}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          ) : null}

          <CommandSeparator />

          <CommandGroup heading="Actions">
            {editable ? (
              <>
                <CommandItem value="new-doc" onSelect={() => void handleCreate("doc")}>
                  <FilePlus2 className="size-4" />
                  <span>New doc</span>
                </CommandItem>
                <CommandItem value="new-board" onSelect={() => void handleCreate("board")}>
                  <KanbanSquare className="size-4" />
                  <span>New board</span>
                </CommandItem>
              </>
            ) : null}
            <CommandItem
              value="toggle-theme"
              onSelect={() => {
                setTheme(resolvedTheme === "dark" ? "light" : "dark");
                onOpenChange(false);
              }}
            >
              {resolvedTheme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
              <span>Toggle theme ({resolvedTheme === "dark" ? "Light" : "Dark"})</span>
            </CommandItem>
            <CommandItem
              value="focus-search"
              onSelect={() => {
                setQuery("");
              }}
            >
              <Search className="size-4" />
              <span>Clear search</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
