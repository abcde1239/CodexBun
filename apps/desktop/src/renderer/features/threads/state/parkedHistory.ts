import type { ChatState } from "./chatState";

// Estimate the large retained strings, not the JS heap. Count UTF-16 units conservatively;
// never serialize a transcript, decode an image, or walk history during a streaming delta.
export function parkedHistoryBytes(turns: ChatState["turns"]) {
  let units = 0;
  for (const turn of turns) {
    units += turn.prompt.length;
    for (const image of turn.imageAttachments ?? []) units += image.url?.length ?? 0;
    for (const follow of turn.followUps ?? []) {
      units += follow.prompt.length;
      for (const image of follow.imageAttachments ?? []) units += image.url?.length ?? 0;
    }
    for (const receipt of turn.answeredQuestions ?? []) {
      for (const { question, answer } of receipt.questions) {
        units += question.length;
        if (typeof answer === "string") units += answer.length;
        else for (const choice of answer ?? []) units += choice.length;
      }
    }
    for (const item of turn.items) {
      switch (item.kind) {
        case "reply":
          units += item.text.length;
          break;
        case "toolDetail":
          units += item.text.length;
          for (const { step } of item.steps ?? []) units += step.length;
          break;
        case "command":
          units += item.command.length + item.output.length;
          break;
        case "mcpToolCall":
          units +=
            (item.detail?.arguments?.length ?? 0) +
            (item.detail?.result?.length ?? 0) +
            (item.detail?.error?.length ?? 0);
          break;
        case "fileChange":
          for (const change of item.changes) units += change.diff.length;
          break;
        case "generatedArtifact":
          units += item.artifact.base64.length;
          break;
      }
    }
  }
  return units * 2;
}
