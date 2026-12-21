import * as Y from "yjs";
import { generateKeyBetween } from "fractional-indexing";

export const BOARD_LOCAL_ORIGIN = "tandem-board-local";

export interface KanbanColumn {
  id: string;
  title: string;
  position: string;
  createdAt: string;
}

export interface KanbanCard {
  id: string;
  columnId: string;
  position: string;
  title: string;
  labels: string[];
  assigneeId: string | null;
  dueDate: string | null;
  createdAt: string;
}

export function compareLex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Deterministic comparator using fractional index position first, then id as tie-breaker.
 * Never uses localeCompare so ordering is identical across all browsers and locales.
 */
export function compareByPosition(
  a: { position: string; id: string },
  b: { position: string; id: string },
): number {
  const cmp = compareLex(a.position, b.position);
  if (cmp !== 0) return cmp;
  return compareLex(a.id, b.id);
}

export function getColumnsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>("columns");
}

export function getCardsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>("cards");
}

export function getOrCreateCardDescription(doc: Y.Doc, cardId: string): Y.XmlFragment {
  const descriptions = doc.getMap<Y.XmlFragment>("cardDescriptions");
  let fragment = descriptions.get(cardId);
  if (!fragment) {
    fragment = new Y.XmlFragment();
    doc.transact(() => {
      if (!descriptions.get(cardId)) {
        descriptions.set(cardId, fragment!);
      } else {
        fragment = descriptions.get(cardId)!;
      }
    }, BOARD_LOCAL_ORIGIN);
  }
  return fragment;
}

export function readColumns(doc: Y.Doc): KanbanColumn[] {
  const map = getColumnsMap(doc);
  const cols: KanbanColumn[] = [];
  map.forEach((raw, key) => {
    if (!(raw instanceof Y.Map)) return;
    const id = typeof raw.get("id") === "string" ? (raw.get("id") as string) : key;
    const title = typeof raw.get("title") === "string" ? (raw.get("title") as string) : "Untitled";
    const position =
      typeof raw.get("position") === "string" ? (raw.get("position") as string) : "a0";
    const createdAt =
      typeof raw.get("createdAt") === "string"
        ? (raw.get("createdAt") as string)
        : new Date(0).toISOString();
    cols.push({ id, title, position, createdAt });
  });
  return cols.sort(compareByPosition);
}

export function readCards(doc: Y.Doc): KanbanCard[] {
  const map = getCardsMap(doc);
  const cards: KanbanCard[] = [];
  map.forEach((raw, key) => {
    if (!(raw instanceof Y.Map)) return;
    const id = typeof raw.get("id") === "string" ? (raw.get("id") as string) : key;
    const columnId = typeof raw.get("columnId") === "string" ? (raw.get("columnId") as string) : "";
    if (!columnId) return;
    const position =
      typeof raw.get("position") === "string" ? (raw.get("position") as string) : "a0";
    const title = typeof raw.get("title") === "string" ? (raw.get("title") as string) : "Untitled";
    const rawLabels = raw.get("labels");
    const labels = Array.isArray(rawLabels)
      ? rawLabels.filter((l): l is string => typeof l === "string")
      : [];
    const assigneeId =
      typeof raw.get("assigneeId") === "string" ? (raw.get("assigneeId") as string) : null;
    const dueDate = typeof raw.get("dueDate") === "string" ? (raw.get("dueDate") as string) : null;
    const createdAt =
      typeof raw.get("createdAt") === "string"
        ? (raw.get("createdAt") as string)
        : new Date(0).toISOString();
    cards.push({ id, columnId, position, title, labels, assigneeId, dueDate, createdAt });
  });
  return cards.sort(compareByPosition);
}

export function computePositionBetween(prevPos: string | null, nextPos: string | null): string {
  // Handle the rare case where concurrent inserts created identical keys.
  if (prevPos !== null && nextPos !== null && prevPos >= nextPos) {
    return generateKeyBetween(prevPos, null);
  }
  return generateKeyBetween(prevPos, nextPos);
}

export function createColumn(doc: Y.Doc, title: string, id = crypto.randomUUID()): KanbanColumn {
  const existing = readColumns(doc);
  const lastPos = existing.length > 0 ? existing[existing.length - 1].position : null;
  const position = computePositionBetween(lastPos, null);
  const createdAt = new Date().toISOString();

  doc.transact(() => {
    const col = new Y.Map<unknown>();
    col.set("id", id);
    col.set("title", title.trim() || "Untitled");
    col.set("position", position);
    col.set("createdAt", createdAt);
    getColumnsMap(doc).set(id, col);
  }, BOARD_LOCAL_ORIGIN);

  return { id, title: title.trim() || "Untitled", position, createdAt };
}

export function renameColumn(doc: Y.Doc, columnId: string, title: string): void {
  const col = getColumnsMap(doc).get(columnId);
  if (!col) return;
  doc.transact(() => {
    col.set("title", title.trim() || "Untitled");
  }, BOARD_LOCAL_ORIGIN);
}

export function deleteColumn(doc: Y.Doc, columnId: string): void {
  doc.transact(() => {
    getColumnsMap(doc).delete(columnId);
    const cards = getCardsMap(doc);
    const toDelete: string[] = [];
    cards.forEach((card, id) => {
      if (card.get("columnId") === columnId) {
        toDelete.push(id);
      }
    });
    for (const id of toDelete) {
      cards.delete(id);
      doc.getMap("cardDescriptions").delete(id);
    }
  }, BOARD_LOCAL_ORIGIN);
}

export function moveColumn(doc: Y.Doc, columnId: string, targetIndex: number): void {
  const columns = readColumns(doc);
  const fromIdx = columns.findIndex((c) => c.id === columnId);
  if (fromIdx === -1) return;
  const without = columns.filter((c) => c.id !== columnId);
  const clamped = Math.max(0, Math.min(targetIndex, without.length));
  const prevPos = clamped > 0 ? without[clamped - 1].position : null;
  const nextPos = clamped < without.length ? without[clamped].position : null;
  const newPos = computePositionBetween(prevPos, nextPos);

  const col = getColumnsMap(doc).get(columnId);
  if (!col) return;
  doc.transact(() => {
    col.set("position", newPos);
  }, BOARD_LOCAL_ORIGIN);
}

export function createCard(
  doc: Y.Doc,
  columnId: string,
  title: string,
  id = crypto.randomUUID(),
): KanbanCard {
  const inCol = readCards(doc).filter((c) => c.columnId === columnId);
  const lastPos = inCol.length > 0 ? inCol[inCol.length - 1].position : null;
  const position = computePositionBetween(lastPos, null);
  const createdAt = new Date().toISOString();
  const cleanTitle = title.trim() || "Untitled card";

  doc.transact(() => {
    const card = new Y.Map<unknown>();
    card.set("id", id);
    card.set("columnId", columnId);
    card.set("position", position);
    card.set("title", cleanTitle);
    card.set("labels", []);
    card.set("assigneeId", null);
    card.set("dueDate", null);
    card.set("createdAt", createdAt);
    getCardsMap(doc).set(id, card);
  }, BOARD_LOCAL_ORIGIN);

  return {
    id,
    columnId,
    position,
    title: cleanTitle,
    labels: [],
    assigneeId: null,
    dueDate: null,
    createdAt,
  };
}

export function updateCard(
  doc: Y.Doc,
  cardId: string,
  patch: Partial<Pick<KanbanCard, "title" | "labels" | "assigneeId" | "dueDate">>,
): void {
  const card = getCardsMap(doc).get(cardId);
  if (!card) return;
  doc.transact(() => {
    if (patch.title !== undefined) card.set("title", patch.title.trim() || "Untitled card");
    if (patch.labels !== undefined) card.set("labels", patch.labels);
    if (patch.assigneeId !== undefined) card.set("assigneeId", patch.assigneeId);
    if (patch.dueDate !== undefined) card.set("dueDate", patch.dueDate);
  }, BOARD_LOCAL_ORIGIN);
}

export function deleteCard(doc: Y.Doc, cardId: string): void {
  doc.transact(() => {
    getCardsMap(doc).delete(cardId);
    doc.getMap("cardDescriptions").delete(cardId);
  }, BOARD_LOCAL_ORIGIN);
}

/**
 * Moves a card into targetColumnId at targetIndex using fractional indexing.
 * Never removes/re-inserts in a Y.Array, so concurrent moves never duplicate cards.
 */
export function moveCard(
  doc: Y.Doc,
  cardId: string,
  targetColumnId: string,
  targetIndex: number,
): void {
  const card = getCardsMap(doc).get(cardId);
  if (!card) return;

  const targetCards = readCards(doc).filter(
    (c) => c.columnId === targetColumnId && c.id !== cardId,
  );
  const clamped = Math.max(0, Math.min(targetIndex, targetCards.length));
  const prevPos = clamped > 0 ? targetCards[clamped - 1].position : null;
  const nextPos = clamped < targetCards.length ? targetCards[clamped].position : null;
  const newPos = computePositionBetween(prevPos, nextPos);

  doc.transact(() => {
    card.set("columnId", targetColumnId);
    card.set("position", newPos);
  }, BOARD_LOCAL_ORIGIN);
}

export function createBoardUndoManager(doc: Y.Doc): Y.UndoManager {
  return new Y.UndoManager([getColumnsMap(doc), getCardsMap(doc)], {
    trackedOrigins: new Set([BOARD_LOCAL_ORIGIN]),
    captureTimeout: 500,
  });
}

export function seedDefaultColumnsIfEmpty(doc: Y.Doc): void {
  if (getColumnsMap(doc).size > 0) return;
  doc.transact(() => {
    if (getColumnsMap(doc).size > 0) return;
    const defaults = ["To do", "In progress", "Done"];
    let prev: string | null = null;
    for (const title of defaults) {
      const id = crypto.randomUUID();
      const position = computePositionBetween(prev, null);
      prev = position;
      const col = new Y.Map<unknown>();
      col.set("id", id);
      col.set("title", title);
      col.set("position", position);
      col.set("createdAt", new Date().toISOString());
      getColumnsMap(doc).set(id, col);
    }
  }, BOARD_LOCAL_ORIGIN);
}
