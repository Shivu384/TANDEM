import * as Y from "yjs";
import type { DocumentType } from "@/lib/types";

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Replaces the live document or board state with the snapshot bytes inside ONE Yjs transaction,
 * so collaborators receive normal incremental sync updates instead of a diverged document.
 */
export function restoreYjsSnapshot(
  targetDoc: Y.Doc,
  snapshotBytes: Uint8Array,
  docType: DocumentType,
): void {
  const snapDoc = new Y.Doc();
  try {
    if (
      snapshotBytes.byteLength > 0 &&
      !(snapshotBytes.byteLength === 2 && snapshotBytes[0] === 0 && snapshotBytes[1] === 0)
    ) {
      Y.applyUpdate(snapDoc, snapshotBytes);
    }

    targetDoc.transact(() => {
      if (docType === "board") {
        const targetCols = targetDoc.getMap<Y.Map<unknown>>("columns");
        const targetCards = targetDoc.getMap<Y.Map<unknown>>("cards");
        const targetDescs = targetDoc.getMap<Y.XmlFragment>("cardDescriptions");

        for (const k of [...targetCols.keys()]) targetCols.delete(k);
        for (const k of [...targetCards.keys()]) targetCards.delete(k);
        for (const k of [...targetDescs.keys()]) targetDescs.delete(k);

        snapDoc.getMap("columns").forEach((src, k) => {
          if (src instanceof Y.Map) {
            const copy = new Y.Map<unknown>();
            src.forEach((v, field) => copy.set(field, v));
            targetCols.set(k, copy);
          }
        });
        snapDoc.getMap("cards").forEach((src, k) => {
          if (src instanceof Y.Map) {
            const copy = new Y.Map<unknown>();
            src.forEach((v, field) => copy.set(field, v));
            targetCards.set(k, copy);
          }
        });
        snapDoc.getMap("cardDescriptions").forEach((src, k) => {
          if (src instanceof Y.XmlFragment) {
            const copy = new Y.XmlFragment();
            const cloned: Array<Y.XmlElement | Y.XmlText> = [];
            for (let i = 0; i < src.length; i++) {
              const child = src.get(i);
              if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
                cloned.push(child.clone() as Y.XmlElement | Y.XmlText);
              }
            }
            if (cloned.length > 0) copy.insert(0, cloned);
            targetDescs.set(k, copy);
          }
        });
      } else {
        const targetFrag = targetDoc.getXmlFragment("document-store");
        if (targetFrag.length > 0) {
          targetFrag.delete(0, targetFrag.length);
        }
        const srcFrag = snapDoc.getXmlFragment("document-store");
        const cloned: Array<Y.XmlElement | Y.XmlText> = [];
        for (let i = 0; i < srcFrag.length; i++) {
          const child = srcFrag.get(i);
          if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
            cloned.push(child.clone() as Y.XmlElement | Y.XmlText);
          }
        }
        if (cloned.length > 0) {
          targetFrag.insert(0, cloned);
        }
      }
    }, "tandem-version-restore");
  } finally {
    snapDoc.destroy();
  }
}
