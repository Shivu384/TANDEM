import * as Y from "yjs";
import type { PoolClient } from "pg";

export interface CompactionResult {
  compacted: boolean;
  docId: string;
  updatesMerged: number;
  autoVersionCreated: boolean;
  skippedLocked?: boolean;
}

const AUTO_VERSION_INTERVAL_MS = 30 * 60 * 1000;

/**
 * Extracts readable text recursively from a Y.XmlFragment / Y.XmlElement / Y.XmlText node.
 */
function extractXmlText(node: unknown, parts: string[]): void {
  if (node instanceof Y.XmlText) {
    const str = node.toString().trim();
    if (str) parts.push(str);
    return;
  }
  if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
    for (let i = 0; i < node.length; i++) {
      extractXmlText(node.get(i), parts);
    }
  }
}

/**
 * Loads merged Yjs state into a temporary Y.Doc and extracts plain text for Postgres FTS.
 * Supports both BlockNote documents ("document-store" XmlFragment) and Kanban boards
 * ("columns", "cards", and nested "cardDescriptions" XmlFragments).
 */
export function extractPlainTextFromYjs(mergedState: Uint8Array, docType: string): string {
  const doc = new Y.Doc();
  try {
    if (
      mergedState.byteLength > 0 &&
      !(mergedState.byteLength === 2 && mergedState[0] === 0 && mergedState[1] === 0)
    ) {
      Y.applyUpdate(doc, mergedState);
    }
    const parts: string[] = [];

    if (docType === "board") {
      const cols = doc.getMap("columns");
      cols.forEach((raw) => {
        if (raw instanceof Y.Map) {
          const title = raw.get("title");
          if (typeof title === "string" && title.trim()) parts.push(title.trim());
        }
      });

      const cards = doc.getMap("cards");
      cards.forEach((raw) => {
        if (raw instanceof Y.Map) {
          const title = raw.get("title");
          if (typeof title === "string" && title.trim()) parts.push(title.trim());
          const labels = raw.get("labels");
          if (Array.isArray(labels)) {
            for (const l of labels) {
              if (typeof l === "string" && l.trim()) parts.push(l.trim());
            }
          }
        }
      });

      const descs = doc.getMap("cardDescriptions");
      descs.forEach((frag) => {
        extractXmlText(frag, parts);
      });
    } else {
      const fragment = doc.getXmlFragment("document-store");
      extractXmlText(fragment, parts);
    }

    return parts.join(" ").replace(/\s+/g, " ").trim();
  } finally {
    doc.destroy();
  }
}

/**
 * Merges a snapshot (optional) and pending updates using Y.mergeUpdates.
 */
export function mergeSnapshotAndUpdates(
  snapshot: Uint8Array | null,
  updates: Uint8Array[],
): Uint8Array {
  const inputs: Uint8Array[] = [];
  if (snapshot && snapshot.byteLength > 0) {
    inputs.push(snapshot);
  }
  for (const u of updates) {
    if (u.byteLength > 0) {
      inputs.push(u);
    }
  }
  if (inputs.length === 0) {
    return new Uint8Array([0, 0]);
  }
  if (inputs.length === 1) {
    return inputs[0];
  }
  return Y.mergeUpdates(inputs);
}

/**
 * Compacts a single document inside one Postgres transaction protected by a transaction-scoped
 * advisory lock so concurrent compactor instances never double-merge the same document.
 */
export async function compactDocument(
  client: PoolClient,
  docId: string,
): Promise<CompactionResult> {
  await client.query("BEGIN");
  try {
    // Non-blocking per-doc advisory lock held until COMMIT/ROLLBACK.
    const lockRes = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtext($1::text)) AS locked",
      [docId],
    );
    if (!lockRes.rows[0]?.locked) {
      await client.query("ROLLBACK");
      return {
        compacted: false,
        docId,
        updatesMerged: 0,
        autoVersionCreated: false,
        skippedLocked: true,
      };
    }

    const docRes = await client.query<{ type: string; title: string }>(
      "SELECT type, title FROM documents WHERE id = $1",
      [docId],
    );
    if (docRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return { compacted: false, docId, updatesMerged: 0, autoVersionCreated: false };
    }
    const { type: docType, title } = docRes.rows[0];

    const snapRes = await client.query<{ data: Buffer; last_update_id: string }>(
      "SELECT data, last_update_id::text FROM doc_snapshots WHERE doc_id = $1 FOR UPDATE",
      [docId],
    );
    const snapshotData = snapRes.rows[0]?.data ? new Uint8Array(snapRes.rows[0].data) : null;
    const lastUpdateId = snapRes.rows[0]?.last_update_id ?? "0";

    const updRes = await client.query<{ id: string; data: Buffer }>(
      "SELECT id::text, data FROM doc_updates WHERE doc_id = $1 AND id > $2::bigint ORDER BY id ASC",
      [docId, lastUpdateId],
    );
    if (updRes.rows.length === 0) {
      await client.query("ROLLBACK");
      return { compacted: false, docId, updatesMerged: 0, autoVersionCreated: false };
    }

    const pendingUpdates = updRes.rows.map((r) => new Uint8Array(r.data));
    const maxUpdateId = updRes.rows[updRes.rows.length - 1].id;
    const merged = mergeSnapshotAndUpdates(snapshotData, pendingUpdates);
    const plainText = extractPlainTextFromYjs(merged, docType);

    await client.query(
      `INSERT INTO doc_snapshots (doc_id, data, last_update_id, updated_at)
       VALUES ($1, $2, $3::bigint, now())
       ON CONFLICT (doc_id) DO UPDATE
       SET data = EXCLUDED.data,
           last_update_id = EXCLUDED.last_update_id,
           updated_at = now()`,
      [docId, Buffer.from(merged), maxUpdateId],
    );

    await client.query("DELETE FROM doc_updates WHERE doc_id = $1 AND id <= $2::bigint", [
      docId,
      maxUpdateId,
    ]);

    // Weight title ('A') higher than extracted plain text ('B') for full-text ranking.
    await client.query(
      `UPDATE documents
       SET search_plain_text = $2,
           search_text = setweight(to_tsvector('english', $3::text), 'A')
                       || setweight(to_tsvector('english', $2::text), 'B')
       WHERE id = $1`,
      [docId, plainText, title],
    );

    // Automatic version every 30 min of activity.
    const latestVer = await client.query<{ created_at: Date }>(
      "SELECT created_at FROM doc_versions WHERE doc_id = $1 ORDER BY created_at DESC LIMIT 1",
      [docId],
    );
    let autoVersionCreated = false;
    const lastVerTime = latestVer.rows[0]?.created_at?.getTime() ?? 0;
    if (Date.now() - lastVerTime >= AUTO_VERSION_INTERVAL_MS) {
      const label = `Auto-saved (${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC)`;
      await client.query(
        `INSERT INTO doc_versions (doc_id, name, data, created_by)
         VALUES ($1, $2, $3, NULL)`,
        [docId, label, Buffer.from(merged)],
      );
      autoVersionCreated = true;
    }

    await client.query("COMMIT");
    return {
      compacted: true,
      docId,
      updatesMerged: updRes.rows.length,
      autoVersionCreated,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

/**
 * Finds documents with > maxPending pending updates OR with pending updates older than ageMs.
 */
export async function findDocumentsToCompact(
  client: PoolClient,
  maxPending: number,
  ageMs: number,
): Promise<string[]> {
  const cutoff = new Date(Date.now() - ageMs);
  const res = await client.query<{ doc_id: string }>(
    `SELECT u.doc_id
     FROM doc_updates u
     LEFT JOIN doc_snapshots s ON s.doc_id = u.doc_id
     WHERE u.id > COALESCE(s.last_update_id, 0)
     GROUP BY u.doc_id
     HAVING count(*) > $1 OR min(u.created_at) <= $2
     ORDER BY min(u.created_at) ASC
     LIMIT 100`,
    [maxPending, cutoff],
  );
  return res.rows.map((r) => r.doc_id);
}
