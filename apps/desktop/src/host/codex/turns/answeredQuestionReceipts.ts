import { isQuestionAnswer } from "@codexbun/mobile-protocol/chats";
import type { AnsweredQuestion } from "@shared/conversation/conversation.ts";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type AnsweredQuestionReceipts = {
  remember(workspace: string, threadId: string, turnId: string, answer: AnsweredQuestion): void;
  read(
    workspace: string,
    threadId: string,
    turnIds: ReadonlySet<string>,
  ): Map<string, AnsweredQuestion[]>;
};

const maxEntries = 512;
const maxPending = 32;
// Five clarify prompts can each contain a full custom response, plus their chosen labels.
const maxEntryBytes = 320 * 1024;
const maxHistoryBytes = 512 * 1024;
const maxAnswersPerTurn = 16;

function scopeKey(workspace: string, threadId: string) {
  return createHash("sha256")
    .update(JSON.stringify([workspace, threadId]))
    .digest("hex");
}

function boundedText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max && Boolean(value.trim());
}

function readQuestions(json: string): AnsweredQuestion["questions"] | undefined {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value) || !value.length || value.length > 12) return;
  const questions: AnsweredQuestion["questions"] = [];
  for (const entry of value) {
    if (!entry || !boundedText(entry.question, 4096) || !isQuestionAnswer(entry.answer)) return;
    questions.push({ question: entry.question, answer: entry.answer });
  }
  return questions;
}

// These are receipts for answers submitted by this app, not a second copy of Core history.
// Use the existing host-selected receipt file; never resolve or open a Core rollout path.
export function createAnsweredQuestionReceipts(path: string): AnsweredQuestionReceipts {
  const pending = new Map<string, { scope: string; turn: string; item: string; summary: string }>();

  function flush() {
    let db: DatabaseSync | undefined;
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      db = new DatabaseSync(path);
      db.exec(`
        PRAGMA busy_timeout = 0;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS answered_questions (
          scope TEXT NOT NULL, turn TEXT NOT NULL, item TEXT NOT NULL, summary TEXT NOT NULL,
          UNIQUE (scope, turn, item)
        );
      `);
      const insert = db.prepare("INSERT OR IGNORE INTO answered_questions VALUES (?, ?, ?, ?)");
      for (const { scope, turn, item, summary } of pending.values())
        insert.run(scope, turn, item, summary);
      db.prepare(`
        DELETE FROM answered_questions WHERE rowid IN (
          SELECT rowid FROM answered_questions ORDER BY rowid DESC LIMIT -1 OFFSET ?
        )
      `).run(maxEntries);
      db.exec("COMMIT");
    } catch {
      // A locked or unavailable receipt store does not affect a reply already sent to Core.
    } finally {
      pending.clear();
      db?.close();
    }
  }

  return {
    remember(workspace, threadId, turnId, { itemId, questions }) {
      if (pending.size >= maxPending || !boundedText(turnId, 256) || !boundedText(itemId, 256))
        return;
      const scope = scopeKey(workspace, threadId);
      const key = JSON.stringify([scope, turnId, itemId]);
      if (pending.has(key)) return;
      const summary = JSON.stringify(questions);
      if (Buffer.byteLength(summary) > maxEntryBytes) return;
      if (!pending.size) setImmediate(flush);
      pending.set(key, { scope, turn: turnId, item: itemId, summary });
    },
    read(workspace, threadId, turnIds) {
      const scope = scopeKey(workspace, threadId);
      const answers = new Map<string, AnsweredQuestion[]>();
      let remaining = maxHistoryBytes;
      function add(turn: unknown, item: unknown, summary: unknown, staged = false) {
        if (
          typeof turn !== "string" ||
          !turnIds.has(turn) ||
          !boundedText(item, 256) ||
          typeof summary !== "string"
        )
          return;
        const entries = answers.get(turn) ?? [];
        if (entries.some(({ itemId }) => itemId === item)) return;
        if (!staged && entries.length >= maxAnswersPerTurn) return;
        if (summary.length > maxEntryBytes) return;
        const size = Buffer.byteLength(summary);
        if (size > Math.min(remaining, maxEntryBytes)) return;
        try {
          const questions = readQuestions(summary);
          if (!questions) return;
          const entry = { itemId: item, questions };
          if (staged) {
            if (entries.length >= maxAnswersPerTurn) entries.shift();
            entries.push(entry);
          } else entries.unshift(entry);
          answers.set(turn, entries);
          remaining -= size;
        } catch {
          // Skip invalid receipts without hiding other saved answers.
        }
      }
      let db: DatabaseSync | undefined;
      try {
        db = new DatabaseSync(path, { readOnly: true });
        db.exec("PRAGMA busy_timeout = 0");
        const rows = db.prepare(`
          SELECT turn, item, summary FROM answered_questions
          WHERE scope = ? AND length(CAST(summary AS BLOB)) <= ?
          ORDER BY rowid DESC LIMIT ?
        `);
        for (const { turn, item, summary } of rows.iterate(scope, maxEntryBytes, maxEntries)) {
          add(turn, item, summary);
          if (remaining <= 0) break;
        }
      } catch {
        // Older receipt files need no migration on read; they have no answered-question table.
      } finally {
        db?.close();
      }
      for (const row of pending.values())
        if (row.scope === scope) add(row.turn, row.item, row.summary, true);
      return answers;
    },
  };
}
