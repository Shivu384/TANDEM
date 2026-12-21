const COLLAB_PALETTE = [
  "#2563eb", // blue
  "#7c3aed", // violet
  "#db2777", // pink
  "#dc2626", // red
  "#ea580c", // orange
  "#059669", // emerald
  "#0891b2", // cyan
  "#4f46e5", // indigo
  "#ca8a04", // amber
  "#0d9488", // teal
];

/**
 * Computes a deterministic cursor/avatar color for a given user ID.
 */
export function getUserColor(userId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < userId.length; i++) {
    hash ^= userId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = (hash >>> 0) % COLLAB_PALETTE.length;
  return COLLAB_PALETTE[index];
}
