import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import { extractPlainTextFromYjs, mergeSnapshotAndUpdates } from "../dist/compact.js";

test("compaction preserves exact Yjs document state before and after merge", () => {
  const source = new Y.Doc();
  const frag = source.getXmlFragment("document-store");
  const updates = [];
  source.on("update", (u) => updates.push(u));

  const para = new Y.XmlElement("paragraph");
  const txt = new Y.XmlText();
  txt.insert(0, "Hello ");
  para.insert(0, [txt]);
  frag.insert(0, [para]);

  txt.insert(6, "collaborative world!");

  const beforeState = source.getXmlFragment("document-store").toString();

  // Split into snapshot (first update) + remaining pending updates
  const merged = mergeSnapshotAndUpdates(updates[0], updates.slice(1));

  const restored = new Y.Doc();
  Y.applyUpdate(restored, merged);
  const afterState = restored.getXmlFragment("document-store").toString();

  assert.equal(afterState, beforeState);

  const plain = extractPlainTextFromYjs(merged, "doc");
  assert.match(plain, /Hello collaborative world!/);
});

test("text extraction reads board columns, cards, labels, and descriptions", () => {
  const board = new Y.Doc();
  board.transact(() => {
    const col = new Y.Map();
    col.set("title", "In Progress");
    board.getMap("columns").set("col-1", col);

    const card = new Y.Map();
    card.set("title", "Implement Redis fanout");
    card.set("labels", ["backend", "scaling"]);
    board.getMap("cards").set("card-1", card);

    const desc = new Y.XmlFragment();
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, "Ensure no sticky sessions required");
    p.insert(0, [t]);
    desc.insert(0, [p]);
    board.getMap("cardDescriptions").set("card-1", desc);
  });

  const merged = Y.encodeStateAsUpdate(board);
  const text = extractPlainTextFromYjs(merged, "board");

  assert.match(text, /In Progress/);
  assert.match(text, /Implement Redis fanout/);
  assert.match(text, /backend/);
  assert.match(text, /scaling/);
  assert.match(text, /Ensure no sticky sessions required/);
});
