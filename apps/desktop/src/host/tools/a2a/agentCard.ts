const MAX_CARD_LENGTH = 64 * 1024;
const MAX_INTERFACES = 16;
const MAX_SKILLS = 128;
const MAX_SECURITY_ENTRIES = 32;
const MAX_LABEL_LENGTH = 128;
const MAX_URL_LENGTH = 2048;

type Protocol = "1.0" | "0.3";
type InvalidReason =
  | "invalid-json"
  | "card-too-large"
  | "invalid-card"
  | "invalid-interfaces"
  | "invalid-endpoint";
type Failure =
  | { status: "invalid"; reason: InvalidReason }
  | { status: "unsupported"; reason: "no-compatible-interface" };

type Options = {
  /** Independently established source of the card, never a URL taken from its contents. */
  trustedSourceUrl?: string;
  allowLoopbackHttp?: boolean;
};

export type AgentCardInspection =
  | Failure
  | {
      status: "compatible" | "approval-required";
      name: string;
      protocol: Protocol;
      endpoint: string;
      tenant?: string;
      origin: "same" | "cross" | "unknown";
      streaming: boolean;
      authenticationDeclared: boolean;
      skillCount: number;
      skillNames?: string[];
      acceptedOutputModes?: string[];
    };

type Selection = { protocol: Protocol; url: URL; tenant?: string };

const invalid = (reason: InvalidReason): Failure => ({ status: "invalid", reason });
const unsupported = (): Failure => ({ status: "unsupported", reason: "no-compatible-interface" });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedArray(value: unknown, limit: number): value is unknown[] {
  return Array.isArray(value) && value.length <= limit;
}

function isLabelToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_LABEL_LENGTH &&
    !/[\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  );
}

// Labels are routing hints, never commands or permission claims. Do not persist
// arbitrary descriptions, examples, endpoints or per-skill security declarations.
export function skillLabels(values: unknown): string[] {
  if (!isBoundedArray(values, MAX_SKILLS)) return [];
  const names = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || value.length > 64 || /[\p{Cc}\p{Cf}\p{Cs}]|:\/\//u.test(value))
      continue;
    const name = value.trim();
    if (!name || names.has(name)) continue;
    if (Buffer.byteLength(JSON.stringify([...names, name])) > 256) break;
    names.add(name);
    if (names.size === 6) break;
  }
  return [...names];
}

function parseEndpoint(value: unknown, allowLoopbackHttp: boolean): URL | undefined {
  if (
    typeof value !== "string" ||
    value.length > MAX_URL_LENGTH ||
    /[?#\\\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value) ||
    /%(?![0-9a-f]{2})/i.test(value)
  ) {
    return;
  }
  // Reject forms that the URL parser would silently repair or erase (including empty userinfo).
  const authority = /^https?:\/\/([^/]+)/i.exec(value)?.[1];
  if (!authority || authority.includes("@") || authority.endsWith(":")) return;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (url.href.length > MAX_URL_LENGTH) return;
  if (url.protocol === "https:") return url;
  if (!allowLoopbackHttp) return;

  const host = authority.replace(/:\d+$/, "").toLowerCase();
  // Require a literal spelling, not an alias or an address normalized from shorthand.
  if (
    host === url.hostname &&
    (host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host))
  ) {
    return url;
  }
}

function selectInterface(
  card: Record<string, unknown>,
  allowLoopbackHttp: boolean,
): Selection | Failure {
  const modern = Object.hasOwn(card, "supportedInterfaces");
  const protocol = modern ? "1.0" : "0.3";
  let interfaces: unknown[];
  if (modern) {
    if (
      !isBoundedArray(card.supportedInterfaces, MAX_INTERFACES) ||
      !card.supportedInterfaces.length
    ) {
      return invalid("invalid-interfaces");
    }
    interfaces = card.supportedInterfaces;
  } else {
    if (card.protocolVersion !== "0.3" && card.protocolVersion !== "0.3.0") {
      return unsupported();
    }
    const additional = card.additionalInterfaces;
    if (additional !== undefined && !isBoundedArray(additional, MAX_INTERFACES)) {
      return invalid("invalid-interfaces");
    }
    // The 0.3 schema defaults an omitted preferredTransport to JSONRPC. Never
    // apply the default to a malformed declaration or an unversioned card.
    const preferred = card.preferredTransport;
    interfaces = additional ?? [];
    if (preferred !== undefined || card.url !== undefined) {
      interfaces = [
        { transport: preferred === undefined ? "JSONRPC" : preferred, url: card.url },
        ...interfaces,
      ];
    }
  }

  let selected: Selection | undefined;
  for (const entry of interfaces) {
    if (!isRecord(entry)) return invalid("invalid-interfaces");
    const binding = modern ? entry.protocolBinding : entry.transport;
    const version = modern ? entry.protocolVersion : protocol;
    const tenant = modern && entry.tenant !== "" ? entry.tenant : undefined;
    if (
      !isLabelToken(binding) ||
      !isLabelToken(version) ||
      (tenant !== undefined && !isLabelToken(tenant))
    ) {
      return invalid("invalid-interfaces");
    }
    const url = parseEndpoint(entry.url, allowLoopbackHttp);
    if (!url) return invalid("invalid-endpoint");
    if (!selected && binding === "JSONRPC" && version === protocol) {
      selected = { protocol, url, ...(tenant === undefined ? {} : { tenant }) };
    }
  }
  // Validate the entire list, but do not reorder it based on origin or metadata.
  return selected ?? unsupported();
}

function declaresSchemes(value: unknown): boolean | undefined {
  if (value === undefined) return false;
  if (!isRecord(value)) return;
  const count = Object.keys(value).length;
  if (count <= MAX_SECURITY_ENTRIES) return count > 0;
}

function declaresRequirement(value: unknown, protocol: Protocol): boolean | undefined {
  if (value === undefined) return false;
  if (!isBoundedArray(value, MAX_SECURITY_ENTRIES)) return;

  let declared = false;
  for (const requirement of value) {
    if (!isRecord(requirement)) return;
    const schemes = declaresSchemes(protocol === "1.0" ? requirement.schemes : requirement);
    if (schemes === undefined) return;
    declared ||= schemes;
  }
  return declared;
}

// Only negotiate representations the local reader can consume. Older cards
// may omit modes or use the bare "text" spelling instead of a MIME type.
function modes(value: unknown) {
  if (value === undefined) return [];
  if (!isBoundedArray(value, 64) || !value.every(isLabelToken)) return;
  return (value as string[]).map((mode) => mode.toLowerCase());
}
function supports(modes: string[], type: string) {
  return modes.includes(type) || modes.includes("*/*") || modes.includes(type.split("/")[0] + "/*");
}

/**
 * Inspect bounded JSON text offline, not the full Agent Card schema.
 * Compatibility does not grant permission or verify identity or authentication.
 *
 * @experimental A2A Agent Card inspection is offline only; it never contacts an agent.
 */
export function inspectAgentCard(json: string, options: Options = {}): AgentCardInspection {
  if (typeof json !== "string") return invalid("invalid-json");
  if (json.length > MAX_CARD_LENGTH) return invalid("card-too-large");

  let card: unknown;
  try {
    card = JSON.parse(json);
  } catch {
    return invalid("invalid-json");
  }
  if (!isRecord(card) || typeof card.name !== "string" || card.name.length > MAX_LABEL_LENGTH) {
    return invalid("invalid-card");
  }
  const name = card.name
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!name) return invalid("invalid-card");

  const allowLoopbackHttp = options.allowLoopbackHttp === true;
  const selection = selectInterface(card, allowLoopbackHttp);
  if ("status" in selection) return selection;
  const { protocol, url, tenant } = selection;

  const capabilities = card.capabilities;
  if (capabilities !== undefined && !isRecord(capabilities)) return invalid("invalid-card");
  const streaming = capabilities?.streaming;
  if (streaming !== undefined && typeof streaming !== "boolean") return invalid("invalid-card");
  const skills = card.skills === undefined ? [] : card.skills;
  if (!isBoundedArray(skills, MAX_SKILLS)) return invalid("invalid-card");

  const extensions = capabilities?.extensions ?? [];
  if (!isBoundedArray(extensions, 64)) return invalid("invalid-card");
  for (const extension of extensions) {
    if (
      !isRecord(extension) ||
      (extension.required !== undefined && typeof extension.required !== "boolean")
    )
      return invalid("invalid-card");
    if (extension.required) return unsupported();
  }
  const inputs = modes(card.defaultInputModes);
  const outputs = modes(card.defaultOutputModes);
  if (!inputs || !outputs) return invalid("invalid-card");
  if (inputs.length && !inputs.includes("text") && !supports(inputs, "text/plain"))
    return unsupported();
  const acceptedOutputModes = ["text/plain", "text/markdown", "application/json"].filter((type) =>
    supports(outputs, type),
  );
  if (outputs.includes("text")) acceptedOutputModes.push("text");
  if (outputs.length && !acceptedOutputModes.length) return unsupported();

  const securityKey = protocol === "1.0" ? "securityRequirements" : "security";
  const schemes = declaresSchemes(card.securitySchemes);
  const requirements = declaresRequirement(card[securityKey], protocol);
  if (schemes === undefined || requirements === undefined) return invalid("invalid-card");
  let authenticationDeclared = schemes || requirements;
  for (const skill of skills) {
    if (!isRecord(skill)) return invalid("invalid-card");
    const skillRequirements = declaresRequirement(skill[securityKey], protocol);
    if (skillRequirements === undefined) return invalid("invalid-card");
    authenticationDeclared ||= skillRequirements;
  }

  const source = parseEndpoint(options.trustedSourceUrl, allowLoopbackHttp);
  const skillNames =
    source?.origin === url.origin
      ? skillLabels(skills.map((skill) => (isRecord(skill) ? skill.name : undefined)))
      : [];
  const origin = !source ? "unknown" : source.origin === url.origin ? "same" : "cross";
  return {
    status: origin === "same" ? "compatible" : "approval-required",
    name,
    protocol,
    endpoint: url.href,
    ...(tenant === undefined ? {} : { tenant }),
    origin,
    streaming: streaming === true,
    authenticationDeclared,
    skillCount: skills.length,
    ...(acceptedOutputModes.length && { acceptedOutputModes }),
    ...(skillNames.length && { skillNames }),
  };
}
