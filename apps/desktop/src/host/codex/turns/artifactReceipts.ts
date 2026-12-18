import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createAnsweredQuestionReceipts } from "./answeredQuestionReceipts.ts";
import { createComputerApprovalReceipts } from "./computerApprovalReceipts.ts";
import type { ArtifactReceipts, GeneratedArtifact } from "./generatedArtifact.ts";

function ownerKey(workspace: string, { event }: GeneratedArtifact) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "image-generation-v1",
        workspace,
        event.threadId,
        event.turnId,
        event.itemId,
      ]),
    )
    .digest("hex");
}

// Only the host chooses the database pathname. Store digests, not Windows paths or image bytes.
// For images, the revalidated inline history bytes are the durable snapshot; the receipt authenticates the match.
export function createArtifactReceipts(path: string): ArtifactReceipts {
  function use(operation: (db: DatabaseSync) => boolean, write = false) {
    let db: DatabaseSync | undefined;
    try {
      if (write) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      db = new DatabaseSync(path, { readOnly: !write });
      if (write)
        db.exec(
          "CREATE TABLE IF NOT EXISTS receipts (owner TEXT PRIMARY KEY, digest TEXT NOT NULL)",
        );
      return operation(db);
    } catch {
      // An unavailable receipt store does not block chat or evidence an artifact.
      return false;
    } finally {
      db?.close();
    }
  }
  function matches(db: DatabaseSync, owner: string, digest: string) {
    return db.prepare("SELECT digest FROM receipts WHERE owner = ?").get(owner)?.digest === digest;
  }
  return {
    answeredQuestions: createAnsweredQuestionReceipts(path),
    computerApprovals: createComputerApprovalReceipts(path),
    remember(workspace, artifact) {
      return use((db) => {
        const owner = ownerKey(workspace, artifact);
        db.prepare(`
          INSERT OR IGNORE INTO receipts (owner, digest)
          SELECT ?, ? WHERE (SELECT count(*) FROM receipts) < 10000
        `).run(owner, artifact.digest);
        return matches(db, owner, artifact.digest);
      }, true);
    },
    matches(workspace, artifact) {
      return use((db) => matches(db, ownerKey(workspace, artifact), artifact.digest));
    },
  };
}
