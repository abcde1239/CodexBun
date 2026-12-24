import {
  checkMatchesCommand,
  isMobileProjectCheck,
  isMobileCheckRowId,
  mobileCheckChangeLimit,
  type MobileProjectCheck,
} from "./checks.ts";
import {
  computerApprovalWireVersion,
  isComputerApprovalReceipt,
  type ComputerApprovalWireVersion,
  type ComputerApprovalReceipt,
  type ComputerApprovalRequest,
} from "./computerApproval";

export type ChatEntry = { id: string; name: string };
export type MobileCreateResult = { project?: ChatEntry; thread?: ChatEntry };
// Only these failures are known to precede a committed creation.
export class MobileCreationError extends Error {
  readonly reason: "invalid-name" | "project-exists" | "not-started";
  constructor(reason: MobileCreationError["reason"]) {
    super(reason);
    this.reason = reason;
  }
  get status() {
    return { "invalid-name": 422, "project-exists": 409, "not-started": 503 }[this.reason];
  }
  static fromResponse(response: Response) {
    const value = response.headers.get("x-codexbun-create-error");
    if (value === "invalid-name" || value === "project-exists" || value === "not-started")
      return new MobileCreationError(value);
  }
}
export const activityStates = [
  "approval",
  "question",
  "running",
  "completed",
  "failed",
  "unknown",
] as const;
// Display-only observations. No peer, task or authorization handles cross this boundary.
const collaboratorStates = [
  "running",
  "completed",
  "failed",
  "interrupted",
  "unknown",
  "waiting-input",
  "waiting-auth",
] as const;
export type MobileCollaborator = {
  source?: "native" | "a2a";
  name: string;
  state: (typeof collaboratorStates)[number];
  task?: string;
  answer?: string;
  partial?: true;
  historical?: true;
  cancelRequested?: true;
  effects?: { files: number; tools: number; coverage: "complete" | "partial" };
};
const collaboratorFields = new Set([
  "source",
  "name",
  "state",
  "task",
  "answer",
  "partial",
  "historical",
  "cancelRequested",
  "effects",
]);
function validEffects(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    Object.keys(row).length === 3 &&
    (row.coverage === "complete" || row.coverage === "partial") &&
    [row.files, row.tools].every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
  );
}
export function isMobileCollaborators(value: unknown): value is MobileCollaborator[] {
  return (
    Array.isArray(value) &&
    value.length <= 24 &&
    value.every(
      (row) =>
        row &&
        typeof row === "object" &&
        Object.keys(row).every((key) => collaboratorFields.has(key)) &&
        typeof row.name === "string" &&
        row.name.trim().length > 0 &&
        row.name.length <= 120 &&
        collaboratorStates.includes(row.state) &&
        (row.source === undefined || row.source === "native" || row.source === "a2a") &&
        (row.effects === undefined || validEffects(row.effects)) &&
        (row.task === undefined || (typeof row.task === "string" && row.task.length <= 512)) &&
        (row.answer === undefined ||
          (typeof row.answer === "string" && row.answer.length <= 2048)) &&
        [row.partial, row.historical, row.cancelRequested].every(
          (flag) => flag === undefined || flag === true,
        ),
    )
  );
}
export type ChatActivity = ChatEntry & { status: (typeof activityStates)[number]; at: number };
export type ProjectEntry = ChatEntry & { activities?: ChatActivity[] };
export type ChatProject = ProjectEntry & { threads: ChatEntry[] };
export type MobileFileSearchResult = { paths: string[] };

export function isFileSearchQuery(value: unknown): value is string {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return false;
  const length = value.trim().length;
  return length >= 1 && length <= 96;
}

export type MobileFileLink = { href: string; ticket: string; image?: true };
export type MobileFilePreview = { relativePath: string; line?: number; endLine?: number } & (
  | { text: string; document?: true }
  | { imageUrl: string }
);
export type ResourceBrowseRequest = { handle: string; skill?: string };
export type ResourceBrowseResult =
  | { kind: "skill"; name: string; markdown: string }
  | {
      kind: "plugin";
      name: string;
      description: string;
      longDescription?: string;
      examplePrompts?: string[];
      skills: { id: string; name: string; description: string }[];
    };

export function isResourceBrowseRequest(value: unknown): value is ResourceBrowseRequest {
  if (!value || typeof value !== "object") return false;
  const { handle, skill } = value as Partial<ResourceBrowseRequest>;
  return (
    Object.keys(value).every((key) => key === "handle" || key === "skill") &&
    typeof handle === "string" &&
    /^(?:[0-9a-f]{48}|[0-9a-f-]{36})$/.test(handle) &&
    (skill === undefined || (typeof skill === "string" && /^[0-9a-f]{64}$/.test(skill)))
  );
}

export type Line = {
  attachments?: MobileMessageAttachment[];
  resourceLabels?: ResourceLabel[];
  fileLinks?: MobileFileLink[];
  editKey?: string;
  truncated?: true;
  plan?: true;
  id?: string;
  role: "user" | "assistant";
  text: string;
};
export type CommandCard = {
  id: string;
  check?: MobileProjectCheck;
  final?: boolean;
  command: string;
  output: string;
  status: "inProgress" | "completed" | "failed" | "declined";
  exitCode: number | null;
};
export type MobileQuestionAnswerSummary = { question: string; answer: string };
export const mobileAnsweredQuestionMaxItems = 12;
// One aggregate UTF-16 ceiling for all prompts and answers in a disclosure row.
export const mobileAnsweredQuestionMaxText = 1200;
export const mobileAnsweredQuestionLabel = "已回答问题";

export type ActivityLine = {
  computerApprovalReceipt?: ComputerApprovalReceipt;
  // Optional enrichment of a completed tool activity; old clients render only its label.
  answeredQuestion?: MobileQuestionAnswerSummary[];
  id?: string;
  role: "activity";
  kind: "file" | "tool" | "collab";
  checkChanges?: string[];
  toolType?: "imageView";
  imagePreview?: MobileFileLink;
  text: string;
  status: "inProgress" | "completed" | "failed" | "declined" | "interrupted" | "unknown";
};
// The final reply ID anchors a completed turn without exposing engine IDs.
export type TimelineLine = (
  | Line
  | ActivityLine
  | ({ role: "command"; text: string } & CommandCard)
) & {
  work?: { answer: string; durationMs: number; fold?: true };
};
export function validWork(row: TimelineLine) {
  const w = row.work;
  if (w === undefined) return true;
  if (
    !w ||
    typeof w.answer !== "string" ||
    !/^[a-f0-9]{24}$/.test(w.answer) ||
    !Number.isSafeInteger(w.durationMs) ||
    w.durationMs < 0
  )
    return false;
  if (w.fold === undefined) return row.role === "assistant" && row.id === w.answer;
  if (w.fold !== true || row.id === w.answer || !row.id) return false;
  if (row.role === "assistant")
    return !row.plan && !row.attachments?.length && !row.fileLinks?.length;
  if (row.role === "activity")
    return (
      row.status === "completed" &&
      !row.toolType &&
      !row.answeredQuestion &&
      !row.computerApprovalReceipt
    );
  return (
    row.role === "command" &&
    row.status === "completed" &&
    (row.exitCode === null || row.exitCode === 0)
  );
}

export function projectComputerApprovalTimeline(
  lines: TimelineLine[],
  version: ComputerApprovalWireVersion | undefined,
): TimelineLine[] {
  if (
    version === computerApprovalWireVersion ||
    !lines.some(
      (line) => line.role === "activity" && line.computerApprovalReceipt?.scope === "session",
    )
  )
    return lines;
  return lines.map((line) => {
    if (line.role !== "activity" || line.computerApprovalReceipt?.scope !== "session") return line;
    // Older clients can render the accurate activity text, but reject an unknown typed scope.
    const { computerApprovalReceipt: _receipt, ...activity } = line;
    return activity;
  });
}
export type MobileModel = {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort?: string | null;
};
export type ResourceKind = "skills" | "apps" | "plugins";
// Presentation provenance describes catalog discovery, not selection, installation or authorization.
export type ResourcePresentationSource = "discovered";
export type ResourcePresentation = {
  source?: ResourcePresentationSource;
  icon?: string;
  displayName?: string;
  shortDescription?: string;
};
export type ResourceLabel = {
  browseHandle?: string;
  kind: ResourceKind;
  name: string;
  presentation?: ResourcePresentation;
  start?: number;
};
export type ResourceReference = Omit<ResourceLabel, "start"> & { handle: string };
export type ResourceCatalog = {
  references: ResourceReference[];
  partial: boolean;
  inlineReferences?: true;
};
export const permissionModes = [
  "read-only",
  "request-approval",
  "auto-review",
  "full-access",
] as const;
export type PermissionMode = (typeof permissionModes)[number];
export const isPermissionMode = (value: unknown): value is PermissionMode =>
  permissionModes.some((mode) => mode === value);

export type ThreadTimeline = {
  permissionMode?: PermissionMode;
  before?: string;
  lines: TimelineLine[];
  model?: { model: string; effort?: string };
};
export type ChatOptions = {
  computerUse?: true;
  attachments?: MobileChatAttachment[];
  editKey?: string;
  resourceHandles?: string[];
  resourceOffsets?: number[];
  permissionMode?: PermissionMode;
  followSessionPermission?: true;
  model?: string;
  effort?: string;
};
export type ChatCatalog = {
  models: MobileModel[];
  allowFull: boolean;
  otherModes?: boolean;
  attachments?: true;
  attachmentChunks?: true;
};

export type MobileChatAttachment = { name: string; mimeType: string; base64: string };
// Host preparation evidence, not proof of model access or permission to preview.
export type MobileAttachmentPreparation =
  | { kind: "body" | "reference" | "unavailable" }
  | {
      kind: "excerpt";
      range: { kind: "pdf" | "docx" | "pptx"; page: number } | { kind: "xlsx"; sheet: number };
    };
export type MobileMessageAttachment = Pick<MobileChatAttachment, "name" | "mimeType"> & {
  bytes?: number;
  preview?: MobileFileLink;
  preparation?: MobileAttachmentPreparation;
};

export const attachmentChunkChars = 192 * 1024;
export const mobileChatAttachmentMaxCount = 20;
export const mobileMessageAttachmentMaxCount = 40;
export const mobileChatAttachmentMaxFileBytes = 8 * 1024 * 1024;
export const mobileChatAttachmentMaxFilesBytes = 16 * 1024 * 1024;
export const mobileChatAttachmentMaxImageBytes = 1024 * 1024;
export const mobileChatAttachmentMaxImages = 20;
export const mobileChatPromptLimit = 32_768;
// JSON may escape each UTF-16 code unit as six ASCII bytes.
export const mobileChatTextRequestMaxBytes = 6 * mobileChatPromptLimit + 32_768;
export const mobileChatRequestMaxBytes =
  4 *
    Math.ceil(
      (mobileChatAttachmentMaxFilesBytes +
        mobileChatAttachmentMaxImageBytes * mobileChatAttachmentMaxImages) /
        3,
    ) +
  mobileChatTextRequestMaxBytes;

export function isMobileChatImageMimeType(
  mimeType: string,
): mimeType is "image/jpeg" | "image/png" {
  return mimeType === "image/png" || mimeType === "image/jpeg";
}

function isMobileAttachmentMetadata(value: unknown): value is MobileMessageAttachment {
  if (!value || typeof value !== "object") return false;
  const { name, mimeType } = value as Partial<MobileMessageAttachment>;
  return (
    typeof name === "string" &&
    name.length <= 160 &&
    name === name.trim() &&
    !!name.length &&
    !/[\\/:*?"<>|\p{Cc}\p{Cf}]|\.$/u.test(name) &&
    typeof mimeType === "string" &&
    mimeType.length <= 120 &&
    /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mimeType)
  );
}

function isMobileAttachmentPreparation(value: unknown): value is MobileAttachmentPreparation {
  if (!value || typeof value !== "object" || !("kind" in value)) return false;
  if (value.kind === "body" || value.kind === "reference" || value.kind === "unavailable")
    return Object.keys(value).length === 1;
  if (value.kind !== "excerpt" || !("range" in value) || Object.keys(value).length !== 2)
    return false;
  const range = value.range;
  if (!range || typeof range !== "object" || !("kind" in range) || Object.keys(range).length !== 2)
    return false;
  const index =
    range.kind === "xlsx" && "sheet" in range
      ? range.sheet
      : (range.kind === "pdf" || range.kind === "docx" || range.kind === "pptx") && "page" in range
        ? range.page
        : undefined;
  return typeof index === "number" && Number.isSafeInteger(index) && index > 0;
}

export function isMobileMessageAttachment(value: unknown): value is MobileMessageAttachment {
  return (
    isMobileAttachmentMetadata(value) &&
    (value.bytes === undefined ||
      (Number.isSafeInteger(value.bytes) &&
        (value.bytes > 0 || (value.bytes === 0 && !value.mimeType.startsWith("image/"))))) &&
    (value.preview === undefined || isMobileFileLink(value.preview)) &&
    (value.preparation === undefined || isMobileAttachmentPreparation(value.preparation))
  );
}

export function isMobileChatAttachments(value: unknown): value is MobileChatAttachment[] {
  if (!Array.isArray(value) || !value.length || value.length > mobileChatAttachmentMaxCount)
    return false;
  let imageCount = 0;
  let fileBytes = 0;
  return value.every((entry: unknown) => {
    if (
      !isMobileAttachmentMetadata(entry) ||
      !("base64" in entry) ||
      Object.keys(entry).length !== 3 ||
      typeof entry.base64 !== "string"
    )
      return false;
    const { base64, mimeType } = entry;
    if (base64.length === 0) return !mimeType.startsWith("image/");
    const image = isMobileChatImageMimeType(mimeType);
    const limit = image ? mobileChatAttachmentMaxImageBytes : mobileChatAttachmentMaxFileBytes;
    if (base64.length % 4 || base64.length > 4 * Math.ceil(limit / 3)) return false;
    const bytes =
      (base64.length / 4) * 3 - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
    if (bytes > limit || !/^[a-zA-Z0-9+/]+={0,2}$/.test(base64)) return false;
    return image
      ? ++imageCount <= mobileChatAttachmentMaxImages
      : (fileBytes += bytes) <= mobileChatAttachmentMaxFilesBytes;
  });
}

export function isChatOptions(v: unknown): v is ChatOptions {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some(
      (k) =>
        ![
          "computerUse",
          "attachments",
          "editKey",
          "permissionMode",
          "followSessionPermission",
          "model",
          "effort",
          "resourceHandles",
          "resourceOffsets",
        ].includes(k),
    )
  )
    return false;
  const o = v as ChatOptions;
  return (
    (o.computerUse === undefined ||
      (o.computerUse === true && !o.editKey && !o.resourceHandles?.length)) &&
    (o.attachments === undefined || (!o.editKey && isMobileChatAttachments(o.attachments))) &&
    (o.editKey === undefined ||
      (typeof o.editKey === "string" && /^[0-9a-f-]{36}$/.test(o.editKey))) &&
    (o.resourceHandles === undefined ||
      (Array.isArray(o.resourceHandles) &&
        o.resourceHandles.length <= 8 &&
        new Set(o.resourceHandles).size === o.resourceHandles.length &&
        o.resourceHandles.every((h) => typeof h === "string" && /^[a-f0-9]{48}$/.test(h)))) &&
    (o.resourceOffsets === undefined ||
      (Array.isArray(o.resourceOffsets) &&
        !!o.resourceHandles?.length &&
        o.resourceOffsets.length === o.resourceHandles.length &&
        o.resourceOffsets.every(
          (n) => Number.isInteger(n) && n >= 0 && n <= mobileChatPromptLimit,
        ))) &&
    (o.permissionMode === undefined || isPermissionMode(o.permissionMode)) &&
    (o.followSessionPermission === undefined ||
      (o.followSessionPermission === true && isPermissionMode(o.permissionMode))) &&
    [o.model, o.effort].every(
      (x) => x === undefined || (typeof x === "string" && x.length > 0 && x.length <= 160),
    ) &&
    (!o.effort || !!o.model)
  );
}
export type TurnControl = { id: string; mode: NonNullable<ChatOptions["permissionMode"]> } & (
  | { action: "interrupt" }
  | { action: "steer"; text: string }
);
export function isTurnControl(value: unknown): value is TurnControl {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<TurnControl>;
  return (
    isOp(v.id) &&
    isPermissionMode(v.mode) &&
    ((v.action === "interrupt" && Object.keys(v).length === 3) ||
      (v.action === "steer" && isPrompt(v.text) && Object.keys(v).length === 4))
  );
}
// The relay attaches this only when validating a message POST before forwarding it.
export const sendRejectionHeader = "x-codexbun-send-rejection";
export const sendNotDispatched = "not-dispatched";

export type Progress = {
  pendingQuestions?: number;
  controlMode?: NonNullable<ChatOptions["permissionMode"]>;
  failureReason?: "permission-changed";
  /** The desktop rejected the submission before starting a turn. */
  submissionRejected?: true;
  /** An exact engine turn was observed for this submission. */
  turnAccepted?: true;
  timeline?: TimelineLine[];
  commands?: CommandCard[];
  status: "pending" | "completed" | "interrupted" | "unknown" | "failed";
  reply: string;
};
export function projectComputerApprovalProgress(
  progress: Progress,
  version: ComputerApprovalWireVersion | undefined,
): Progress {
  if (!progress.timeline) return progress;
  const timeline = projectComputerApprovalTimeline(progress.timeline, version);
  return timeline === progress.timeline ? progress : { ...progress, timeline };
}
export const isOp = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(v);
export const isPrompt = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= mobileChatPromptLimit;

export function isChatSubmission(text: unknown, options?: ChatOptions): text is string {
  if (!isPrompt(text) && !(text === "" && options?.attachments?.length)) return false;
  const offsets = options?.resourceOffsets;
  if (offsets === undefined) return true;
  // A non-BMP code point starting just before the offset would be split by the mention.
  return (
    Array.isArray(offsets) &&
    Array.from(offsets).every(
      (offset) =>
        Number.isInteger(offset) &&
        offset >= 0 &&
        offset <= text.length &&
        (text.codePointAt(offset - 1) ?? 0) <= 0xffff,
    )
  );
}

export function isProgress(v: unknown): v is Progress {
  if (!v || typeof v !== "object" || !("status" in v) || !("reply" in v)) return false;
  return (
    (!("pendingQuestions" in v) ||
      (v.status === "pending" &&
        typeof v.pendingQuestions === "number" &&
        Number.isSafeInteger(v.pendingQuestions) &&
        v.pendingQuestions >= 0 &&
        v.pendingQuestions <= 4)) &&
    (!("controlMode" in v) || (v.status === "pending" && isPermissionMode(v.controlMode))) &&
    (!("failureReason" in v) ||
      (v.status === "failed" && v.failureReason === "permission-changed")) &&
    (!("submissionRejected" in v) || (v.status === "failed" && v.submissionRejected === true)) &&
    (!("turnAccepted" in v) ||
      (v.turnAccepted === true && !("submissionRejected" in v) && !("failureReason" in v))) &&
    typeof v.status === "string" &&
    ["pending", "completed", "interrupted", "unknown", "failed"].includes(v.status) &&
    typeof v.reply === "string" &&
    v.reply.length <= 8000 &&
    (!("timeline" in v) ||
      (Array.isArray(v.timeline) && v.timeline.length <= 24 && v.timeline.every(isLiveLine))) &&
    (!("commands" in v) ||
      (Array.isArray(v.commands) && v.commands.length <= 6 && v.commands.every(isCommand)))
  );
}

function isCommand(c: Partial<CommandCard> | null): boolean {
  return Boolean(
    c &&
    typeof c.id === "string" &&
    c.id.length <= 64 &&
    (c.check === undefined ||
      (isMobileProjectCheck(c.check, c.id) && checkMatchesCommand(c.check, c))) &&
    (c.final === undefined || typeof c.final === "boolean") &&
    typeof c.command === "string" &&
    c.command.length <= 500 &&
    typeof c.output === "string" &&
    c.output.length <= 1500 &&
    ["inProgress", "completed", "failed", "declined"].includes(c.status ?? "") &&
    (c.exitCode === null || Number.isInteger(c.exitCode)),
  );
}
function isLiveLine(line: TimelineLine): boolean {
  if (!line || !validWork(line)) return false;
  if (line && typeof line === "object" && "answeredQuestion" in line)
    return isMobileAnsweredQuestionLine(line);
  if (
    line &&
    typeof line === "object" &&
    "computerApprovalReceipt" in line &&
    (line.role !== "activity" ||
      line.kind !== "tool" ||
      line.toolType !== undefined ||
      !isComputerApprovalReceipt(line.computerApprovalReceipt) ||
      line.status !==
        (line.computerApprovalReceipt.decision === "approved" ? "completed" : "declined"))
  )
    return false;
  if (!line || typeof line.id !== "string" || line.id.length > 64 || typeof line.text !== "string")
    return false;
  if (line.role === "assistant")
    return (
      line.text.length <= 8000 &&
      (line.attachments === undefined ||
        (Array.isArray(line.attachments) &&
          line.attachments.length <= mobileMessageAttachmentMaxCount &&
          line.attachments.every(isMobileMessageAttachment))) &&
      (line.fileLinks === undefined ||
        (Array.isArray(line.fileLinks) && line.fileLinks.every(isMobileFileLink))) &&
      (line.plan === undefined || line.plan === true) &&
      (line.truncated === undefined || line.truncated === true)
    );
  if (line.role === "command") return line.text.length <= 500 && isCommand(line);
  return (
    line.role === "activity" &&
    (line.kind === "file" || line.kind === "tool" || line.kind === "collab") &&
    (line.checkChanges === undefined ||
      (line.kind === "file" &&
        line.status === "completed" &&
        isMobileCheckRowId(line.id) &&
        Array.isArray(line.checkChanges) &&
        line.checkChanges.length > 0 &&
        line.checkChanges.length <= mobileCheckChangeLimit &&
        line.checkChanges.every(isMobileCheckRowId))) &&
    (line.toolType === undefined || (line.kind === "tool" && line.toolType === "imageView")) &&
    (line.imagePreview === undefined ||
      (line.toolType === "imageView" && isMobileFileLink(line.imagePreview))) &&
    line.text.length <= 200 &&
    ["inProgress", "completed", "failed", "declined", "interrupted", "unknown"].includes(
      line.status,
    )
  );
}
export function isMobileAnsweredQuestionLine(
  value: unknown,
): value is ActivityLine & { id: string; answeredQuestion: MobileQuestionAnswerSummary[] } {
  const row = questionRecord(value);
  if (
    !row ||
    !hasQuestionKeys(row, ["id", "role", "kind", "status", "text", "answeredQuestion"]) ||
    typeof row.id !== "string" ||
    row.id.length !== 24 ||
    !/^[a-f0-9]{24}$/.test(row.id) ||
    row.role !== "activity" ||
    row.kind !== "tool" ||
    row.status !== "completed" ||
    row.text !== mobileAnsweredQuestionLabel ||
    !Array.isArray(row.answeredQuestion) ||
    row.answeredQuestion.length === 0 ||
    row.answeredQuestion.length > mobileAnsweredQuestionMaxItems
  )
    return false;
  let remaining = mobileAnsweredQuestionMaxText;
  for (const value of row.answeredQuestion) {
    const entry = questionRecord(value);
    if (
      !entry ||
      !hasQuestionKeys(entry, ["question", "answer"]) ||
      !questionText(entry.question, remaining)
    )
      return false;
    remaining -= entry.question.length;
    if (!questionText(entry.answer, remaining)) return false;
    remaining -= entry.answer.length;
  }
  return true;
}

export function isMobileFileLink(value: unknown): value is MobileFileLink {
  if (!value || typeof value !== "object" || !("href" in value) || !("ticket" in value))
    return false;
  return (
    typeof value.href === "string" &&
    value.href.length > 0 &&
    value.href.length <= 2048 &&
    typeof value.ticket === "string" &&
    /^[a-f0-9-]{36}$/.test(value.ticket) &&
    (!("image" in value) || value.image === true)
  );
}

export type MobileApprovalDecision = "accept" | "decline" | "allowSimilar" | "acceptForSession";
export function isMobileApprovalDecision(value: unknown): value is MobileApprovalDecision {
  return (
    value === "accept" ||
    value === "decline" ||
    value === "allowSimilar" ||
    value === "acceptForSession"
  );
}
export type MobileApproval = {
  id: string;
  title: string;
  details: string;
  desktopOnly?: boolean;
  kind?: "command" | "file" | "plugin";
  fileOperations?: { add: number; update: number; move: number; delete: number };
  commandReview?: MobileCommandReview;
  allowSession?: boolean;
  computerApproval?: ComputerApprovalRequest;
  similarCommandPrefix?: string[];
};

export type MobileCommandReview = {
  command: string;
  cwd: string;
  reason: string | null;
};

export function isMobileCommandReview(value: unknown): value is MobileCommandReview {
  if (!value || typeof value !== "object") return false;
  const { command, cwd, reason } = value as Partial<MobileCommandReview>;
  return (
    visibleApprovalText(command, 480) &&
    visibleApprovalText(cwd, 240) &&
    (reason === null || visibleApprovalText(reason, 240))
  );
}

function visibleApprovalText(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value.length <= limit &&
    !!value.trim() &&
    !/[^\u0020-\u007e\p{L}\p{N}\p{M}\p{P}\p{S}]/u.test(value) &&
    !/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(value)
  );
}

export type QuestionAnswer = string | string[] | null;
export type QuestionAnswers = Record<string, QuestionAnswer>;
export type MobileQuestionSubmission = { id: string; answers: QuestionAnswers };

export type MobileQuestion = {
  id: string;
  mode: "default" | "plan";
  permissionMode?: ChatOptions["permissionMode"];
  questions: {
    id: string;
    header: string;
    question: string;
    options: { label: string; description: string }[];
    allowOther: boolean;
    placeholder?: string;
    multiSelect?: true;
    allowSkip?: true;
  }[];
};

// Keep the wire guards aligned with the desktop's projected, non-secret questions.
const maxQuestionItems = 12;
const maxQuestionKey = 128;
const maxQuestionText = 4096;

function questionRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype === Object.prototype || prototype === null) return value as Record<string, unknown>;
}

function hasQuestionKeys(
  value: Record<string, unknown>,
  required: string[],
  ...optional: string[]
) {
  return (
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => optional.includes(key) || required.includes(key))
  );
}

function questionText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && Boolean(value.trim());
}

export const questionPlaceholderMaxLength = 120;
export const questionPlaceholderVersion = "1";
export const questionAnswerVersion = "2";

export function isQuestionPlaceholder(value: unknown): value is string {
  return (
    typeof value === "string" &&
    !!value.trim() &&
    value.length <= questionPlaceholderMaxLength &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
  );
}

function isQuestionId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 36 &&
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
  );
}

export function isMobileQuestion(value: unknown): value is MobileQuestion {
  const batch = questionRecord(value);
  if (
    !batch ||
    !hasQuestionKeys(batch, ["id", "mode", "questions"], "permissionMode") ||
    (batch.permissionMode !== undefined && !isPermissionMode(batch.permissionMode)) ||
    !isQuestionId(batch.id) ||
    (batch.mode !== "default" && batch.mode !== "plan") ||
    !Array.isArray(batch.questions) ||
    !batch.questions.length ||
    batch.questions.length > maxQuestionItems
  )
    return false;

  const ids = new Set<string>();
  for (const entry of batch.questions) {
    const field = questionRecord(entry);
    if (
      !field ||
      !hasQuestionKeys(
        field,
        ["id", "header", "question", "options", "allowOther"],
        "placeholder",
        "multiSelect",
        "allowSkip",
      ) ||
      !questionText(field.id, maxQuestionKey) ||
      ids.has(field.id) ||
      !questionText(field.header, 256) ||
      !questionText(field.question, maxQuestionText) ||
      typeof field.allowOther !== "boolean" ||
      (Object.hasOwn(field, "allowSkip") && field.allowSkip !== true) ||
      (Object.hasOwn(field, "multiSelect") &&
        (field.multiSelect !== true || field.allowSkip !== true)) ||
      (field.allowSkip === true && batch.mode !== "default") ||
      (Object.hasOwn(field, "placeholder") &&
        (!field.allowOther || !isQuestionPlaceholder(field.placeholder))) ||
      !Array.isArray(field.options) ||
      field.options.length > maxQuestionItems ||
      (!field.options.length && (!field.allowOther || field.multiSelect === true))
    )
      return false;
    ids.add(field.id);
    const labels = new Set<string>();
    for (const entry of field.options) {
      const option = questionRecord(entry);
      if (
        !option ||
        !hasQuestionKeys(option, ["label", "description"]) ||
        !questionText(option.label, 256) ||
        labels.has(option.label) ||
        typeof option.description !== "string" ||
        option.description.length > maxQuestionText
      )
        return false;
      labels.add(option.label);
    }
  }
  return true;
}

export function isQuestionAnswer(value: unknown): value is QuestionAnswer {
  return (
    value === null ||
    questionText(value, maxQuestionText) ||
    (Array.isArray(value) &&
      value.length > 0 &&
      value.length <= maxQuestionItems &&
      Array.from(value).every((entry) => questionText(entry, maxQuestionText)) &&
      new Set(value.map((entry: string) => entry.trim())).size === value.length)
  );
}

export function projectMobileQuestion(
  row: MobileQuestion,
  version: unknown,
): MobileQuestion | undefined {
  if (version === questionAnswerVersion) return row;
  if (row.questions.some(({ multiSelect }) => multiSelect)) return;
  return {
    ...row,
    questions: row.questions.map(({ id, header, question, options, allowOther, placeholder }) => ({
      id,
      header,
      question,
      options,
      allowOther,
      ...(version === questionPlaceholderVersion && placeholder !== undefined && { placeholder }),
    })),
  };
}

export function matchesQuestionAnswers(
  questions: readonly MobileQuestion["questions"][number][],
  answers: Record<string, unknown>,
): answers is QuestionAnswers {
  return (
    Object.keys(answers).length === questions.length &&
    questions.every(({ id, options, allowOther, multiSelect, allowSkip }) => {
      if (!Object.hasOwn(answers, id)) return false;
      const value = answers[id];
      if (!isQuestionAnswer(value)) return false;
      if (value === null) return allowSkip === true;
      const offered = (answer: string) => options.some(({ label }) => label === answer);
      if (Array.isArray(value)) {
        if (!multiSelect) return false;
        const customCount = value.filter((answer) => !offered(answer)).length;
        return customCount <= (allowOther ? 1 : 0);
      }
      return !multiSelect && (allowOther || offered(value));
    })
  );
}

export function isMobileQuestionAnswer(value: unknown): value is MobileQuestionSubmission {
  const body = questionRecord(value);
  if (!body || !hasQuestionKeys(body, ["id", "answers"]) || !isQuestionId(body.id)) return false;
  const answers = questionRecord(body.answers);
  if (!answers) return false;
  const entries = Object.entries(answers);
  return (
    entries.length >= 1 &&
    entries.length <= maxQuestionItems &&
    entries.every(([key, answer]) => questionText(key, maxQuestionKey) && isQuestionAnswer(answer))
  );
}
