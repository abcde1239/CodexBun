const capabilities = [
  "discover-apps",
  "discover-titles",
  "read",
  "screenshot",
  "page",
  "navigate",
  "launch",
  "focus",
  "draft",
  "submit",
] as const;

export type ComputerApprovalCapability = (typeof capabilities)[number];
export type ComputerApprovalScope = "once" | "task" | "session" | "chat";
export type ComputerApprovalRequest = {
  version: 1;
  target: string;
  recipient?: string;
  purpose?: string;
  capabilities: ComputerApprovalCapability[];
  scopes: ComputerApprovalScope[];
  expiresAt?: number;
};
export type ComputerApprovalAnswer = {
  version: 1;
  scope: ComputerApprovalScope;
};

export type ComputerApprovalReceipt = {
  version: 1;
  target: string;
  recipient?: string;
  capabilities: ComputerApprovalCapability[];
  decision: "approved" | "declined";
  scope?: ComputerApprovalScope;
};

export const legacyComputerApprovalWireVersion = 2;
export const computerApprovalWireVersion = 3;
export type ComputerApprovalWireVersion =
  | typeof legacyComputerApprovalWireVersion
  | typeof computerApprovalWireVersion;

export function parseComputerApprovalWireVersion(
  value: unknown,
): ComputerApprovalWireVersion | undefined {
  if (value === computerApprovalWireVersion || value === String(computerApprovalWireVersion))
    return computerApprovalWireVersion;
  if (
    value === legacyComputerApprovalWireVersion ||
    value === String(legacyComputerApprovalWireVersion)
  )
    return legacyComputerApprovalWireVersion;
}

export function projectComputerApproval(
  request: ComputerApprovalRequest,
  version: ComputerApprovalWireVersion,
) {
  if (version === computerApprovalWireVersion || !request.scopes.includes("session"))
    return request;
  return { ...request, scopes: request.scopes.filter((scope) => scope !== "session") };
}

export function isWireComputerApprovalAnswer(
  value: unknown,
  version: ComputerApprovalWireVersion | undefined,
): value is ComputerApprovalAnswer {
  return (
    version !== undefined &&
    isComputerApprovalAnswer(value) &&
    (value.scope !== "session" || version === computerApprovalWireVersion)
  );
}
export const computerApprovalVersionHeader = "x-codexbun-computer-approval-version";
export const computerApprovalSessionVersionHeader = "x-codexbun-computer-approval-session-version";
// Older relays continue to forward the original v2 request. Only peers that
// understand the optional marker expose the v3 scope.
export const computerApprovalRequestHeaders = {
  [computerApprovalVersionHeader]: String(legacyComputerApprovalWireVersion),
  [computerApprovalSessionVersionHeader]: String(computerApprovalWireVersion),
};
export function computerApprovalVersionFromHeaders(headers: Headers) {
  return preferredComputerApprovalVersion(
    headers.get(computerApprovalVersionHeader),
    headers.get(computerApprovalSessionVersionHeader),
  );
}

export function preferredComputerApprovalVersion(base: unknown, session: unknown) {
  const version = parseComputerApprovalWireVersion(base);
  return version === legacyComputerApprovalWireVersion &&
    parseComputerApprovalWireVersion(session) === computerApprovalWireVersion
    ? computerApprovalWireVersion
    : version;
}

const scopes = ["once", "task", "session", "chat"] as const;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown, min = 0): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min;
const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" &&
  value.length <= limit &&
  Boolean(value.trim()) &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
export function isComputerApprovalAnswer(value: unknown): value is ComputerApprovalAnswer {
  return (
    record(value) &&
    Object.keys(value).every((key) => key === "version" || key === "scope") &&
    value.version === 1 &&
    scopes.some((scope) => scope === value.scope)
  );
}

export function isComputerApprovalRequest(value: unknown): value is ComputerApprovalRequest {
  if (
    !record(value) ||
    !Object.keys(value).every((key) =>
      ["version", "target", "recipient", "purpose", "capabilities", "scopes", "expiresAt"].includes(
        key,
      ),
    ) ||
    value.version !== 1 ||
    !text(value.target, 512) ||
    (value.recipient !== undefined && !text(value.recipient, 512)) ||
    (value.purpose !== undefined && !text(value.purpose, 1024)) ||
    (value.expiresAt !== undefined && !count(value.expiresAt, 1)) ||
    !Array.isArray(value.capabilities) ||
    !value.capabilities.length ||
    new Set(value.capabilities).size !== value.capabilities.length ||
    !value.capabilities.every((kind) => capabilities.some((capability) => capability === kind)) ||
    !Array.isArray(value.scopes) ||
    !value.scopes.includes("once") ||
    new Set(value.scopes).size !== value.scopes.length ||
    !value.scopes.every((item) => scopes.some((scope) => scope === item))
  )
    return false;
  return true;
}

export function matchesComputerApproval(
  request: ComputerApprovalRequest,
  answer: unknown,
): answer is ComputerApprovalAnswer {
  return (
    isComputerApprovalAnswer(answer) &&
    request.scopes.includes(answer.scope) &&
    (request.expiresAt === undefined || Date.now() < request.expiresAt)
  );
}

export function isComputerApprovalReceipt(value: unknown): value is ComputerApprovalReceipt {
  return (
    record(value) &&
    Object.keys(value).every((key) =>
      ["version", "target", "recipient", "capabilities", "decision", "scope"].includes(key),
    ) &&
    value.version === 1 &&
    text(value.target, 512) &&
    (value.recipient === undefined || text(value.recipient, 512)) &&
    Array.isArray(value.capabilities) &&
    value.capabilities.length > 0 &&
    value.capabilities.length <= 10 &&
    value.capabilities.every((item) => capabilities.some((capability) => capability === item)) &&
    ((value.decision === "approved" && scopes.some((scope) => scope === value.scope)) ||
      (value.decision === "declined" && value.scope === undefined))
  );
}
