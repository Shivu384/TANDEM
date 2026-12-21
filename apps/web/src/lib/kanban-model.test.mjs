import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { generateKeyBetween } from "fractional-indexing";

const BOARD_LOCAL_ORIGIN = "tandem-board-local";

function compareLex(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareByPosition(a, b) {
  const c = compareLex(a.position, b.position);
  return c !== 0 ? c : compareLex(a.id, b.id);
}

function readCards(doc) {
  const cards = [];
  doc.getMap("cards").forEach((raw, key) => {
    cards.push({
      id: raw.get("id") ?? key,
      columnId: raw.get("columnId"),
      position: raw.get("position"),
      title: raw.get("title"),
    });
  });
  return cards.sort(compareByPosition);
}

function moveCard(doc, cardId, targetColumnId, targetIndex) {
  const card = doc.getMap("cards").get(cardId);
  const siblings = readCards(doc).filter((c) => c.columnId === targetColumnId && c.id !== cardId);
  const clamped = Math.max(0, Math.min(targetIndex, siblings.length));
  const prev = clamped > 0 ? siblings[clamped - 1].position : null;
  const next = clamped < siblings.length ? siblings[clamped].position : null;
  const pos =
    prev !== null && next !== null && prev >= next
      ? generateKeyBetween(prev, null)
      : generateKeyBetween(prev, next);
  doc.transact(() => {
    card.set("columnId", targetColumnId);
    card.set("position", pos);
  }, BOARD_LOCAL_ORIGIN);
}

function syncDocs(a, b) {
  const uA = Y.encodeStateAsUpdate(a);
  const uB = Y.encodeStateAsUpdate(b);
  Y.applyUpdate(a, uB);
  Y.applyUpdate(b, uA);
}

test("concurrent moves of the same card produce zero duplicates and deterministic order", () => {
  const docA = new Y.Doc();
  const docB = new Y.Doc();

  docA.transact(() => {
    const cards = docA.getMap("cards");
    const c1 = new Y.Map();
    c1.set("id", "c1");
    c1.set("columnId", "todo");
    c1.set("position", generateKeyBetween(null, null));
    c1.set("title", "Shared card");
    cards.set("c1", c1);

    const c2 = new Y.Map();
    c2.set("id", "c2");
    c2.set("columnId", "in-progress");
    c2.set("position", generateKeyBetween(null, null));
    c2.set("title", "Anchor");
    cards.set("c2", c2);
  }, BOARD_LOCAL_ORIGIN);

  syncDocs(docA, docB);

  // User A moves c1 to "done" at index 0; User B concurrently moves c1 to "in-progress" at index 0.
  moveCard(docA, "c1", "done", 0);
  moveCard(docB, "c1", "in-progress", 0);

  syncDocs(docA, docB);

  const cardsA = readCards(docA);
  const cardsB = readCards(docB);

  // No duplicates: exact same 2 cards on both replicas.
  assert.equal(cardsA.length, 2);
  assert.equal(cardsB.length, 2);
  assert.equal(new Set(cardsA.map((c) => c.id)).size, 2);
  assert.deepEqual(cardsA, cardsB);
});

test("fractional indexing preserves exact insertion order across repeated moves", () => {
  const doc = new Y.Doc();
  doc.transact(() => {
    const cards = doc.getMap("cards");
    let prev = null;
    for (const id of ["a", "b", "c", "d"]) {
      const pos = generateKeyBetween(prev, null);
      prev = pos;
      const m = new Y.Map();
      m.set("id", id);
      m.set("columnId", "col1");
      m.set("position", pos);
      m.set("title", id);
      cards.set(id, m);
    }
  }, BOARD_LOCAL_ORIGIN);

  // Move "d" to index 1 (between "a" and "b").
  moveCard(doc, "d", "col1", 1);
  assert.deepEqual(
    readCards(doc).map((c) => c.id),
    ["a", "d", "b", "c"],
  );

  // Move "a" to end.
  moveCard(doc, "a", "col1", 3);
  assert.deepEqual(
    readCards(doc).map((c) => c.id),
    ["d", "b", "c", "a"],
  );
});

test("per-user UndoManager only undoes local changes", () => {
  const docA = new Y.Doc();
  const docB = new Y.Doc();
  const undoA = new Y.UndoManager([docA.getMap("cards")], {
    trackedOrigins: new Set([BOARD_LOCAL_ORIGIN]),
    captureTimeout: 0,
  });

  docA.transact(() => {
    const m = new Y.Map();
    m.set("id", "cA");
    m.set("columnId", "todo");
    m.set("position", "a0");
    m.set("title", "From A");
    docA.getMap("cards").set("cA", m);
  }, BOARD_LOCAL_ORIGIN);

  docB.transact(() => {
    const m = new Y.Map();
    m.set("id", "cB");
    m.set("columnId", "todo");
    m.set("position", "a1");
    m.set("title", "From B");
    docB.getMap("cards").set("cB", m);
  }, BOARD_LOCAL_ORIGIN);

  syncDocs(docA, docB);
  assert.equal(readCards(docA).length, 2);

  undoA.undo();
  assert.deepEqual(
    readCards(docA).map((c) => c.id),
    ["cB"],
  );
});
