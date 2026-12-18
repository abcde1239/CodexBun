import { commitInstructions } from "../../preferences/gitCommitInstructions";
import { GitWritingInstructionsSetting } from "./GitWritingInstructionsSetting";

export function GitCommitInstructionsSetting() {
  return (
    <GitWritingInstructionsSetting
      preference={commitInstructions}
      subject="提交说明"
      placeholder="例如：使用中文，标题以 feat 或 fix 开头。"
      description="从暂存区在聊天中起草提交说明时使用。"
    />
  );
}
