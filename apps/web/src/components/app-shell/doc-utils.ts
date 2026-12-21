import type { DocumentNode, Role } from "@/lib/types";

export const QUICK_EMOJIS = [
  "📄",
  "📝",
  "📋",
  "📌",
  "💡",
  "🚀",
  "🎯",
  "📚",
  "🗂️",
  "🛠️",
  "✨",
  "🔥",
  "📊",
  "🧪",
  "🧠",
  "🎨",
  "🔒",
  "⚡",
  "🌱",
  "📅",
  "💬",
  "🏁",
  "🧩",
  "🔍",
];

export function canEdit(role: Role | undefined): boolean {
  return role === "owner" || role === "editor";
}

export function isOwner(role: Role | undefined): boolean {
  return role === "owner";
}

export function flattenTree(nodes: DocumentNode[]): DocumentNode[] {
  const out: DocumentNode[] = [];
  const visit = (list: DocumentNode[]) => {
    for (const node of list) {
      out.push(node);
      if (node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return out;
}

export function findBreadcrumbPath(nodes: DocumentNode[], targetId: string): DocumentNode[] {
  for (const node of nodes) {
    if (node.id === targetId) return [node];
    const childPath = findBreadcrumbPath(node.children, targetId);
    if (childPath.length > 0) {
      return [node, ...childPath];
    }
  }
  return [];
}

export function collectSubtreeIds(nodes: DocumentNode[], rootId: string): Set<string> {
  const ids = new Set<string>();
  const walk = (node: DocumentNode) => {
    ids.add(node.id);
    for (const child of node.children) walk(child);
  };
  const search = (list: DocumentNode[]): boolean => {
    for (const node of list) {
      if (node.id === rootId) {
        walk(node);
        return true;
      }
      if (search(node.children)) return true;
    }
    return false;
  };
  search(nodes);
  return ids;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
