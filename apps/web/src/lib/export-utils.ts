import type { KanbanCard, KanbanColumn } from "@/lib/kanban-model";
import type { WorkspaceMember } from "@/lib/types";

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function boardToCSV(
  columns: KanbanColumn[],
  cards: KanbanCard[],
  members: WorkspaceMember[],
): string {
  const colNames = new Map(columns.map((c) => [c.id, c.title]));
  const memberNames = new Map(members.map((m) => [m.user_id, m.name]));

  const header = ["Column", "Title", "Labels", "Assignee", "Due Date", "Created At"];
  const rows: string[] = [header.join(",")];

  for (const col of columns) {
    const colCards = cards.filter((c) => c.columnId === col.id);
    for (const card of colCards) {
      rows.push(
        [
          csvCell(colNames.get(card.columnId) ?? ""),
          csvCell(card.title),
          csvCell(card.labels.join("; ")),
          csvCell(card.assigneeId ? (memberNames.get(card.assigneeId) ?? card.assigneeId) : ""),
          csvCell(card.dueDate ?? ""),
          csvCell(card.createdAt),
        ].join(","),
      );
    }
  }
  return `${rows.join("\n")}\n`;
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function sanitizeFilename(raw: string, ext: string): string {
  const base = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "tandem-export"}.${ext}`;
}
