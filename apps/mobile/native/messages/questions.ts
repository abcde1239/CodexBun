import { selectMessages } from "@codexbun/presentation/locale";

export const questionsMessages = selectMessages({
  "zh-CN": {
    answerPlaceholder: "填写回答",
    previousQuestion: "上一题",
    viewNextQuestion: "查看下一题",
    submitting: "正在提交…",
    submit: "提交",
    nextQuestion: "下一题",
    other: "其他",
    addCustomOption: "添加自定义选项",
    skipped: "已跳过",
    undoSkip: "取消跳过",
    skipQuestion: "跳过此题",
    readFailed: "暂时无法核对待答问题，恢复连接后可重试。",
    submitted: "答案已提交。",
    stillPending: "问题仍待回答，请确认答案后重试。",
    noLongerPending: "此问题已不再等待回答。",
    checkingAnswer: "正在核对回答状态…",
    answerAfterReconnect: "连接已断开，恢复后可以回答。",
    customAnswer: (label: string) => `自定义回答：${label}`,
    remainingGroups: (count: number) => `另有 ${count} 组问题待答`,
    questionProgress: (position: number, total: number, question: string) =>
      `第 ${position} 题，共 ${total} 题。${question}`,
    planHeader: (header: string) => `计划 · ${header}`,
  },
});
