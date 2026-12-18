export type ProjectReviewSettings = {
  workspacePath: string;
  reviewEnabled: boolean;
  navigationEnabled: boolean;
};
export type ReviewSetting = "reviewEnabled" | "navigationEnabled";
export type ReviewSettingChange = {
  workspacePath: string;
  setting: ReviewSetting;
  enabled: boolean;
};

export function reviewSourceFile(path: string) {
  return /\.[cm]?[jt]sx?$/iu.test(path);
}

export type ReviewSymbolRequest = {
  workspacePath: string;
  path: string;
  line: number;
  column: number;
  lineText: string;
  action: "definition" | "references";
};
export type ReviewLocation = {
  path: string;
  line: number;
  column: number;
  startLine: number;
  context: string[];
};
export type ReviewSymbolResult = { locations: ReviewLocation[]; partial: boolean };
export type ProjectReviewRequests = {
  getProjectReviewSettings: { params: { workspacePath: string }; response: ProjectReviewSettings };
  setProjectReviewSetting: { params: ReviewSettingChange; response: ProjectReviewSettings };
  navigateReviewSymbol: { params: ReviewSymbolRequest; response: ReviewSymbolResult };
};
