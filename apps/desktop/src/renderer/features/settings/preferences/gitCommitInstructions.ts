import { gitWritingInstructions } from "./gitWritingInstructions";

export const commitInstructionsLimit = 2000;
export const commitInstructions = gitWritingInstructions(
  "codexBun.git.commitMessageInstructions",
  commitInstructionsLimit,
);
export const {
  read: readCommitInstructions,
  save: saveCommitInstructions,
  useValue: useCommitInstructions,
} = commitInstructions;
