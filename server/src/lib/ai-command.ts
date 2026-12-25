import {
  assessCommandRisk,
  maxRiskLevel,
  type CommandRiskLevel,
} from "./command-risk";

const DEFAULT_API_BASE_URL = "https://api.openai.com/v1";
const MAX_REDIRECTS = 2;

export type AiMode = "command" | "diagnose" | "runbook";

export interface AiTerminalContext {
  cwd?: string | null;
  osInfo?: string | null;
  username?: string | null;
  dockerAvailable?: boolean | null;
  recentOutput?: string | null;
  lastError?: string | null;
}

export interface AiConversationTurn {
  role: "user" | "assistant";
  content: string;
}

export interface AiRunbookStep {
  title: string;
  command: string;
  explanation: string;
  riskLevel: CommandRiskLevel;
  riskReasons: string[];
  warnings: string[];
}

export interface AiStructuredResult {
  command: string;
  explanation: string;
  riskLevel: CommandRiskLevel;
  riskReasons: string[];
  warnings: string[];
  diagnosis?: string;
  steps?: AiRunbookStep[];
}

export interface AiGenerateInput {
  prompt: string;
  history?: string[];
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  allowLocalhostHttp?: boolean;
}

export interface AiStructuredGenerateInput extends AiGenerateInput {
  context?: AiTerminalContext;
  conversation?: AiConversationTurn[];
  locale?: string;
  mode?: AiMode;
}

export interface ValidateBaseUrlOptions {
  allowLocalhostHttp?: boolean;
}

export class AiCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiCommandError";
  }
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1";
}

function parseIpv4Parts(hostname: string): number[] | null {
  // Reject obfuscated numeric forms (single decimal integer, hex 0x..., octal leading zeros)
  if (/^\d+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
    return [127, 0, 0, 1]; // treat as blocked numeric IP
  }

  const parts = hostname.split(".");
  if (parts.length !== 4) {
    // Reject shortened numeric IPv4 like 127.1 or 10.0.1
    if (parts.length >= 2 && parts.every((part) => /^(?:0x[0-9a-f]+|\d+)$/i.test(part))) {
      return [127, 0, 0, 1];
    }
    return null;
  }

  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      if (/^(?:0x[0-9a-f]+|0[0-7]+)$/i.test(part)) {
        return [127, 0, 0, 1];
      }
      return null;
    }
    // Reject octal-like leading zeros (e.g., 0127)
    if (part.length > 1 && part.startsWith("0")) {
      return [127, 0, 0, 1];
    }
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return null;
    }
    nums.push(n);
  }
  return nums;
}

function isBlockedIpv4(parts: number[], allowLoopback: boolean): boolean {
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT & Alibaba metadata 100.100.100.200
  if (a === 127) return !allowLoopback; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 Link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isBlockedIpv6(rawHost: string, allowLoopback: boolean): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];

  if (host === "::" || host === "0:0:0:0:0:0:0:0") return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return !allowLoopback;

  // IPv4-mapped IPv6 ::ffff:a.b.c.d or ::ffff:xxxx:xxxx
  const v4MappedDotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4MappedDotted) {
    const parts = parseIpv4Parts(v4MappedDotted[1]);
    return parts ? isBlockedIpv4(parts, allowLoopback) : true;
  }
  const v4MappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (v4MappedHex) {
    const hi = parseInt(v4MappedHex[1], 16);
    const lo = parseInt(v4MappedHex[2], 16);
    const parts = [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
    return isBlockedIpv4(parts, allowLoopback);
  }

  // Extract first hextet
  const firstSegment = host.split(":")[0];
  if (firstSegment) {
    const firstVal = parseInt(firstSegment, 16);
    if (!Number.isNaN(firstVal)) {
      // fc00::/7 (ULA: fc00 - fdff)
      if ((firstVal & 0xfe00) === 0xfc00) return true;
      // fe80::/10 (Link-local: fe80 - febf)
      if ((firstVal & 0xffc0) === 0xfe80) return true;
      // fec0::/10 (Site-local deprecated)
      if ((firstVal & 0xffc0) === 0xfec0) return true;
      // ff00::/8 (Multicast)
      if ((firstVal & 0xff00) === 0xff00) return true;
    }
  }

  // Cloud metadata IPv6
  if (host.startsWith("fd00:")) return true;

  return false;
}

const BLOCKED_HOSTNAMES = new Set([
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);

export function validateApiBaseUrl(
  url: string,
  options?: ValidateBaseUrlOptions,
): string {
  const normalized = normalizeBaseUrl(url);
  if (!normalized) {
    throw new AiCommandError("API base URL is required");
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new AiCommandError("Invalid API base URL");
  }

  if (parsed.username || parsed.password) {
    throw new AiCommandError("API base URL must not contain embedded credentials");
  }

  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) {
    throw new AiCommandError("Invalid API base URL");
  }

  const cleanHost = rawHost.replace(/^\[|\]$/g, "");
  const allowLocal = Boolean(options?.allowLocalhostHttp);
  const isLoopback = isLoopbackHostname(cleanHost);

  if (parsed.protocol === "http:") {
    if (!(allowLocal && isLoopback)) {
      throw new AiCommandError("API base URL must use https://");
    }
  } else if (parsed.protocol !== "https:") {
    throw new AiCommandError("API base URL must use https://");
  }

  if (BLOCKED_HOSTNAMES.has(cleanHost)) {
    throw new AiCommandError("API base URL host is not allowed");
  }

  if (
    cleanHost.endsWith(".internal") ||
    cleanHost.endsWith(".local") ||
    cleanHost.endsWith(".localhost")
  ) {
    throw new AiCommandError("Private or internal API base URL hosts are not allowed");
  }

  if (cleanHost === "localhost" && !allowLocal) {
    throw new AiCommandError("Localhost API base URL is not allowed");
  }

  if (cleanHost.includes(":")) {
    if (isBlockedIpv6(cleanHost, allowLocal && cleanHost === "::1")) {
      throw new AiCommandError("Private, link-local, or loopback IPv6 API base URL is not allowed");
    }
  } else {
    const ipv4 = parseIpv4Parts(cleanHost);
    if (ipv4 && isBlockedIpv4(ipv4, allowLocal && cleanHost === "127.0.0.1")) {
      throw new AiCommandError("Private, link-local, metadata, or loopback IP API base URL is not allowed");
    }
  }

  return `${parsed.protocol}//${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, "")}`;
}

async function safeFetchUpstream(
  url: string,
  init: RequestInit,
  allowLocalhostHttp?: boolean,
): Promise<Response> {
  let currentUrl = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    validateApiBaseUrl(currentUrl, { allowLocalhostHttp });
    const response = await fetch(currentUrl, {
      ...init,
      redirect: "manual",
    });

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get("location")
    ) {
      const location = response.headers.get("location")!;
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return response;
  }

  throw new AiCommandError("Too many redirects from AI API endpoint");
}

function sanitizeContextText(text: string | null | undefined, maxChars: number): string | null {
  if (!text || typeof text !== "string") return null;
  let cleaned = text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
      "[REDACTED PRIVATE KEY]",
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [REDACTED]")
    .replace(
      /(\b[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|API_KEY|APIKEY|TOKEN|PRIVATE_KEY|ACCESS_KEY)\b\s*[:=]\s*)(?:'[^']*'|"[^"]*"|[^\s,;'"`]+)/gi,
      "$1[REDACTED]",
    )
    .trim();
  if (!cleaned) return null;
  if (cleaned.length > maxChars) {
    cleaned = cleaned.slice(-maxChars);
  }
  return cleaned;
}

function buildLegacySystemPrompt(history: string[]): string {
  const lines = [
    "You are a shell command generator for Linux/Unix terminals.",
    "Your ONLY job is to output executable shell command text.",
    "",
    "Strict output rules:",
    "- Output raw shell commands only. No prose, markdown, code fences, or quotes.",
    "- Do NOT explain, apologize, or add labels like 'Command:' or 'Run:'.",
    "- Do NOT start with '$', '>', or '# ' unless it is a shebang or comment line.",
    "- Prefer one line; chain with && for a few steps.",
    "- For multi-line shell scripts (shebang, if/for/while/function), output the script body only.",
    "- Prefer safe read-only commands when the request is ambiguous.",
  ];

  if (history.length > 0) {
    lines.push("", "Recent commands on this server for context:");
    for (const item of history.slice(0, 10)) {
      lines.push(`- ${item}`);
    }
  }

  return lines.join("\n");
}

function buildStructuredSystemPrompt(input: {
  mode: AiMode;
  locale?: string;
  history: string[];
  context?: AiTerminalContext;
}): string {
  const isZh = (input.locale ?? "").toLowerCase().startsWith("zh");
  const langInstruction = isZh
    ? "Write all human-readable fields (explanation, warnings, diagnosis, steps[].title, steps[].explanation) in concise Simplified Chinese."
    : "Write all human-readable fields (explanation, warnings, diagnosis, steps[].title, steps[].explanation) in concise English.";

  const lines: string[] = [
    "You are TernSSH Copilot, an expert Linux/Unix & DevOps terminal assistant.",
    langInstruction,
    "",
    "You MUST respond with a single valid JSON object (no markdown fences, no extra text outside the JSON).",
  ];

  if (input.mode === "diagnose") {
    lines.push(
      "Mode: ERROR DIAGNOSIS. Analyze the terminal error/output context and the user's question.",
      "JSON schema:",
      "{",
      '  "diagnosis": "Concise root-cause analysis (1-3 sentences)",',
      '  "command": "Executable shell command to inspect or fix the issue (no leading $)",',
      '  "explanation": "One-sentence summary of what the command does",',
      '  "riskLevel": "readonly" | "mutate" | "destructive",',
      '  "warnings": ["Optional side-effect or prerequisite warning"],',
      '  "steps": [',
      '    { "title": "Step title", "command": "...", "explanation": "...", "riskLevel": "readonly|mutate|destructive", "warnings": [] }',
      "  ]",
      "}",
      "Include `steps` only if fixing or verifying requires multiple distinct steps; otherwise omit or use an empty array.",
    );
  } else if (input.mode === "runbook") {
    lines.push(
      "Mode: RUNBOOK. Break the operational task into clear, ordered, executable steps.",
      "JSON schema:",
      "{",
      '  "command": "The first or primary shell command (no leading $)",',
      '  "explanation": "Overall summary of this runbook",',
      '  "riskLevel": "readonly" | "mutate" | "destructive",',
      '  "warnings": ["Overall cautions or rollback notes"],',
      '  "steps": [',
      '    { "title": "Step 1 title", "command": "executable command", "explanation": "Why and what it does", "riskLevel": "readonly|mutate|destructive", "warnings": [] }',
      "  ]",
      "}",
      "Provide 2 to 6 focused, safe, executable steps in `steps`.",
    );
  } else {
    lines.push(
      "Mode: COMMAND GENERATION. Produce the safest, most accurate shell command for the user's request.",
      "JSON schema:",
      "{",
      '  "command": "Raw executable shell command (no markdown fences, no leading $)",',
      '  "explanation": "One concise sentence explaining what the command does",',
      '  "riskLevel": "readonly" | "mutate" | "destructive",',
      '  "warnings": ["Optional side-effect warning, empty array if none"]',
      "}",
    );
  }

  lines.push(
    "",
    "Safety & command rules:",
    "- Prefer safe read-only inspection commands when the request is ambiguous.",
    "- Classify riskLevel honestly: `readonly` for pure inspection, `mutate` for state/config/service changes, `destructive` for irreversible deletion/formatting/firewall flush/reboot/remote pipe-to-shell.",
    "- Prefer single-line commands chained with && when simple. For multi-line shell scripts, output the raw script body in `command`.",
  );

  const ctxLines: string[] = [];
  if (input.context?.cwd) ctxLines.push(`- Working directory (cwd): ${input.context.cwd}`);
  if (input.context?.osInfo) ctxLines.push(`- OS / Environment: ${input.context.osInfo}`);
  if (input.context?.username) ctxLines.push(`- Current user: ${input.context.username}`);
  if (typeof input.context?.dockerAvailable === "boolean") {
    ctxLines.push(`- Docker available: ${input.context.dockerAvailable ? "yes" : "no"}`);
  }
  if (input.history.length > 0) {
    ctxLines.push(
      `- Recent shell history:\n${input.history
        .slice(0, 10)
        .map((cmd) => `  - ${cmd}`)
        .join("\n")}`,
    );
  }
  const safeError = sanitizeContextText(input.context?.lastError, 1500);
  if (safeError) {
    ctxLines.push(`- Detected recent error:\n\`\`\`\n${safeError}\n\`\`\``);
  }
  const safeOutput = sanitizeContextText(input.context?.recentOutput, 3500);
  if (safeOutput) {
    ctxLines.push(`- Recent terminal output (sanitized):\n\`\`\`\n${safeOutput}\n\`\`\``);
  }

  if (ctxLines.length > 0) {
    lines.push("", "Live terminal context:", ...ctxLines);
  }

  return lines.join("\n");
}

const PROSE_LINE_PATTERN =
  /^(here(?:'s| is)|this (?:command|will)|you (?:can|should|need)|to (?:do|view|check|find)|please note|note that|sorry|i (?:cannot|can't|am unable)|the following|as follows|output:|answer:)/i;

const COMMAND_LINE_PATTERN =
  /^(?:sudo\s+)?(?:[A-Za-z_./~][A-Za-z0-9_./~-]*|[A-Za-z_][A-Za-z0-9_]*=)/;

const SHELL_OPERATOR_PATTERN = /[|;&><$`()[\]\\]|&&|\|\||\$\(/;

function sanitizeCommandLine(line: string): string {
  let current = line.trim();
  current = current.replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, "");
  current = current.replace(/^\$\s+/, "");
  current = current.replace(/^(?:here(?:'s| is)|run(?: this)?|try(?: this)?|use|command):\s*/i, "");
  return current.trim();
}

export function extractCommandContent(text: string): string {
  let trimmed = text.trim();
  if (!trimmed) return "";

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { command?: unknown };
      if (typeof parsed.command === "string" && parsed.command.trim()) {
        return normalizeCommandBlock(parsed.command);
      }
    } catch {
      // Not JSON — continue with plain-text extraction.
    }
  }

  const codeBlock = trimmed.match(/```(?:[a-zA-Z0-9_-]+)?\s*\n?([\s\S]*?)```/);
  if (codeBlock) {
    trimmed = codeBlock[1].trim();
  } else if (/^`[^`\n]+`$/.test(trimmed)) {
    trimmed = trimmed.slice(1, -1).trim();
  }

  return normalizeCommandBlock(trimmed);
}

function normalizeCommandBlock(text: string): string {
  return text
    .split("\n")
    .map((line) => sanitizeCommandLine(line))
    .filter((line) => line.length > 0)
    .join("\n")
    .trim();
}

export function looksLikeShellCommand(text: string): boolean {
  if (
    (text.includes('script="/tmp/ternssh-$$.sh"') ||
      text.includes("script=$(mktemp /tmp/ternssh-XXXXXX.sh)")) &&
    text.includes('cat > "$script" <<') &&
    text.includes('chmod +x "$script"')
  ) {
    return true;
  }

  const lines = text
    .split("\n")
    .map((line) => sanitizeCommandLine(line))
    .filter((line) => line.length > 0);

  if (lines.length === 0) return false;

  let commandLikeLines = 0;

  for (const line of lines) {
    if (line.startsWith("#!")) {
      commandLikeLines += 1;
      continue;
    }
    if (line.startsWith("#")) {
      continue;
    }

    if (PROSE_LINE_PATTERN.test(line)) {
      return false;
    }

    const wordCount = line.split(/\s+/).length;
    const hasOperator = SHELL_OPERATOR_PATTERN.test(line);
    const hasCommandPrefix = COMMAND_LINE_PATTERN.test(line);

    if (!hasCommandPrefix && !hasOperator) {
      return false;
    }

    if (wordCount > 16 && !hasOperator && !line.includes("/") && !line.includes("=")) {
      return false;
    }

    commandLikeLines += 1;
  }

  return commandLikeLines > 0;
}

const SCRIPT_CONTROL_PATTERN =
  /^\s*(if|elif|else|for|while|until|case|function|select)\b|^\s*(then|do|fi|done|esac|else)\b|\bfunction\s+\w+/;

const ALREADY_WRAPPED_PATTERN =
  /\b(cat|tee)\s+[^\n]*<<|<\s*\(\s*cat|mktemp[^\n]*<<|bash\s+["']?\$script/;

function pickHeredocDelimiter(body: string): string {
  const candidates = [
    "TERNSSH_SCRIPT_EOF",
    "TS_SCRIPT_EOF",
    "EOF_TERNSSH_SCRIPT",
  ];
  for (const delimiter of candidates) {
    if (!body.split("\n").some((line) => line.trim() === delimiter)) {
      return delimiter;
    }
  }
  return `TERNSSH_${Date.now()}`;
}

export function looksLikeScript(text: string): boolean {
  const lines = text
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);

  if (lines.length <= 1) return false;
  if (ALREADY_WRAPPED_PATTERN.test(text)) return false;

  if (lines.some((line) => line.startsWith("#!"))) return true;

  const codeLines = lines.filter((line) => !line.trim().startsWith("#"));
  if (codeLines.length === 0) return false;

  const hasControlFlow = codeLines.some((line) =>
    SCRIPT_CONTROL_PATTERN.test(line),
  );
  if (hasControlFlow) return true;

  const hasFunctionBlock = codeLines.some((line) =>
    /^\s*\w+\s*\(\s*\)\s*\{/.test(line),
  );
  if (hasFunctionBlock) return true;

  return false;
}

export function wrapScriptAsFileCommand(script: string): string {
  const rawBody = script.replace(/\r\n/g, "\n").trimEnd();
  const lines = rawBody.split("\n");
  const firstLine = lines[0]?.trim() ?? "";

  const isNonShellShebang =
    firstLine.startsWith("#!") && !/\b(?:ba|z|da|k|a)?sh\b/.test(firstLine);
  const isPosixShShebang =
    firstLine.startsWith("#!") && /\b(?:da|a)?sh\b/.test(firstLine) && !/\bbash\b/.test(firstLine);

  let preparedBody = rawBody;
  if (!isNonShellShebang) {
    const hasSetGuard = lines.some((line) =>
      /^\s*set\s+-[a-zA-Z]*e/.test(line),
    );
    if (!hasSetGuard) {
      const guardLine = isPosixShShebang
        ? "set -eu"
        : 'if [ -n "${BASH_VERSION:-}" ]; then set -euo pipefail; else set -eu; fi';
      if (firstLine.startsWith("#!")) {
        preparedBody = [lines[0], guardLine, ...lines.slice(1)].join("\n");
      } else {
        preparedBody = ["#!/usr/bin/env bash", guardLine, rawBody].join("\n");
      }
    }
  }

  const delimiter = pickHeredocDelimiter(preparedBody);
  const execLine = isNonShellShebang
    ? '"$script"'
    : isPosixShShebang
      ? 'sh "$script"'
      : 'if command -v bash >/dev/null 2>&1; then bash "$script"; else sh "$script"; fi';

  return [
    "script=$(mktemp /tmp/ternssh-XXXXXX.sh)",
    'trap \'rm -f "$script"\' EXIT',
    `cat > "$script" << '${delimiter}'`,
    preparedBody,
    delimiter,
    'chmod +x "$script"',
    execLine,
  ].join("\n");
}

function finalizeCommand(command: string): string {
  if (looksLikeScript(command)) {
    return wrapScriptAsFileCommand(command);
  }
  return command;
}

function normalizeRiskLevel(value: unknown): CommandRiskLevel {
  if (value === "readonly" || value === "mutate" || value === "destructive") {
    return value;
  }
  return "readonly";
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8);
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;

  const fenced = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)```/i);
  if (fenced?.[1]) {
    trimmed = fenced[1].trim();
  }

  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try extracting balanced JSON slice below
    }
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }

  return null;
}

export function parseStructuredAiResponse(
  rawContent: string,
  mode: AiMode,
): AiStructuredResult {
  const parsed = tryParseJsonObject(rawContent);

  if (parsed) {
    const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];
    const steps: AiRunbookStep[] = [];

    for (const item of rawSteps) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const rawStepCmd =
        typeof obj.command === "string"
          ? normalizeCommandBlock(obj.command)
          : "";
      if (!rawStepCmd) continue;

      const stepAssessment = assessCommandRisk(rawStepCmd);
      const stepFinalCommand = finalizeCommand(rawStepCmd);
      const stepRisk = maxRiskLevel(
        normalizeRiskLevel(obj.riskLevel),
        stepAssessment.riskLevel,
      );

      steps.push({
        title:
          typeof obj.title === "string" && obj.title.trim()
            ? obj.title.trim()
            : `Step ${steps.length + 1}`,
        command: stepFinalCommand,
        explanation:
          typeof obj.explanation === "string" ? obj.explanation.trim() : "",
        riskLevel: stepRisk,
        riskReasons: stepAssessment.reasons,
        warnings: normalizeStringArray(obj.warnings),
      });
    }

    let rawCommand =
      typeof parsed.command === "string"
        ? normalizeCommandBlock(parsed.command)
        : "";

    if (!rawCommand && steps.length > 0) {
      rawCommand = steps[0].command;
    }

    const diagnosis =
      typeof parsed.diagnosis === "string" && parsed.diagnosis.trim()
        ? parsed.diagnosis.trim()
        : undefined;

    if (!rawCommand && !diagnosis) {
      throw new AiCommandError("Could not parse command from AI response");
    }

    const deterministic = assessCommandRisk(rawCommand);
    const finalCommand = rawCommand ? finalizeCommand(rawCommand) : "";

    let riskLevel = maxRiskLevel(
      normalizeRiskLevel(parsed.riskLevel),
      deterministic.riskLevel,
    );
    const reasonSet = new Set<string>(deterministic.reasons);
    for (const step of steps) {
      riskLevel = maxRiskLevel(riskLevel, step.riskLevel);
      for (const r of step.riskReasons) {
        reasonSet.add(r);
      }
    }

    const explanation =
      typeof parsed.explanation === "string" ? parsed.explanation.trim() : "";
    const warnings = normalizeStringArray(parsed.warnings);

    return {
      command: finalCommand,
      explanation,
      riskLevel,
      riskReasons: Array.from(reasonSet),
      warnings,
      ...(diagnosis ? { diagnosis } : {}),
      ...(steps.length > 0 ? { steps } : {}),
    };
  }

  // Fallback for models that returned raw shell command instead of JSON
  const extracted = extractCommandContent(rawContent);
  if (!extracted || (mode === "command" && !looksLikeShellCommand(extracted))) {
    throw new AiCommandError("AI response is not a valid shell command");
  }

  const deterministic = assessCommandRisk(extracted);
  const finalCommand = finalizeCommand(extracted);
  return {
    command: finalCommand,
    explanation: "",
    riskLevel: deterministic.riskLevel,
    riskReasons: deterministic.reasons,
    warnings: [],
  };
}

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

function buildMessages(
  systemPrompt: string,
  prompt: string,
  conversation?: AiConversationTurn[],
): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: systemPrompt }];
  if (Array.isArray(conversation) && conversation.length > 0) {
    for (const turn of conversation.slice(-6)) {
      if (
        (turn.role === "user" || turn.role === "assistant") &&
        typeof turn.content === "string" &&
        turn.content.trim()
      ) {
        messages.push({
          role: turn.role,
          content: turn.content.trim().slice(0, 2000),
        });
      }
    }
  }
  messages.push({ role: "user", content: prompt });
  return messages;
}

async function requestCompletion(
  baseUrl: string,
  apiKey: string,
  model: string,
  messages: ChatMessage[],
  allowLocalhostHttp?: boolean,
  extra?: { maxTokens?: number },
): Promise<string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const response = await safeFetchUpstream(
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        temperature: 0,
        ...(extra?.maxTokens ? { max_tokens: extra.maxTokens } : {}),
        messages,
      }),
    },
    allowLocalhostHttp,
  );

  const body = (await response.json().catch(() => null)) as
    | {
        error?: { message?: string };
        choices?: Array<{ message?: { content?: string } }>;
      }
    | null;

  if (!response.ok) {
    const message =
      body?.error?.message ??
      `Request failed (${response.status} ${response.statusText})`;
    throw new AiCommandError(message);
  }

  const content = body?.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new AiCommandError("Empty response from AI");
  }

  return content;
}

function parseCommandFromResponse(content: string): string {
  const extracted = extractCommandContent(content);
  if (!extracted) {
    throw new AiCommandError("Could not parse command from AI response");
  }

  const command = finalizeCommand(extracted);
  if (!looksLikeShellCommand(command)) {
    throw new AiCommandError("AI response is not a valid shell command");
  }
  return command;
}

export async function generateShellCommand(input: AiGenerateInput): Promise<string> {
  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new AiCommandError("Prompt is required");
  }

  const apiKey = input.apiKey.trim();
  const model = input.model.trim();
  const baseUrl = validateApiBaseUrl(input.apiBaseUrl || DEFAULT_API_BASE_URL, {
    allowLocalhostHttp: input.allowLocalhostHttp,
  });

  if (!apiKey) {
    throw new AiCommandError("API key is required");
  }
  if (!model) {
    throw new AiCommandError("Model is required");
  }

  const history = Array.isArray(input.history)
    ? input.history.filter((item): item is string => typeof item === "string")
    : [];

  const systemPrompt = buildLegacySystemPrompt(history);
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: prompt },
  ];

  let content = await requestCompletion(
    baseUrl,
    apiKey,
    model,
    messages,
    input.allowLocalhostHttp,
  );

  try {
    return parseCommandFromResponse(content);
  } catch (firstError) {
    if (!(firstError instanceof AiCommandError)) {
      throw firstError;
    }
    if (firstError.message === "Empty response from AI") {
      throw firstError;
    }
  }

  messages.push({ role: "assistant", content });
  messages.push({
    role: "user",
    content:
      "That was not valid executable shell command text. Reply with ONLY the raw shell command(s). No explanation.",
  });

  content = await requestCompletion(
    baseUrl,
    apiKey,
    model,
    messages,
    input.allowLocalhostHttp,
  );
  return parseCommandFromResponse(content);
}

export async function generateStructuredAiCommand(
  input: AiStructuredGenerateInput,
): Promise<AiStructuredResult> {
  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new AiCommandError("Prompt is required");
  }

  const apiKey = input.apiKey.trim();
  const model = input.model.trim();
  const mode: AiMode = input.mode ?? "command";
  const baseUrl = validateApiBaseUrl(input.apiBaseUrl || DEFAULT_API_BASE_URL, {
    allowLocalhostHttp: input.allowLocalhostHttp,
  });

  if (!apiKey) {
    throw new AiCommandError("API key is required");
  }
  if (!model) {
    throw new AiCommandError("Model is required");
  }

  const history = Array.isArray(input.history)
    ? input.history.filter((item): item is string => typeof item === "string")
    : [];

  const systemPrompt = buildStructuredSystemPrompt({
    mode,
    locale: input.locale,
    history,
    context: input.context,
  });

  const messages = buildMessages(systemPrompt, prompt, input.conversation);

  let content = await requestCompletion(
    baseUrl,
    apiKey,
    model,
    messages,
    input.allowLocalhostHttp,
  );

  try {
    return parseStructuredAiResponse(content, mode);
  } catch (firstError) {
    if (!(firstError instanceof AiCommandError)) {
      throw firstError;
    }
    if (firstError.message === "Empty response from AI") {
      throw firstError;
    }
  }

  messages.push({ role: "assistant", content });
  messages.push({
    role: "user",
    content:
      'Reply strictly with a single valid JSON object containing "command", "explanation", "riskLevel", and "warnings".',
  });

  content = await requestCompletion(
    baseUrl,
    apiKey,
    model,
    messages,
    input.allowLocalhostHttp,
  );
  return parseStructuredAiResponse(content, mode);
}

export async function streamStructuredAiCommand(
  input: AiStructuredGenerateInput,
  callbacks: {
    onDelta: (chunk: string) => void;
    signal?: AbortSignal;
  },
): Promise<AiStructuredResult> {
  const prompt = input.prompt.trim();
  if (!prompt) {
    throw new AiCommandError("Prompt is required");
  }

  const apiKey = input.apiKey.trim();
  const model = input.model.trim();
  const mode: AiMode = input.mode ?? "command";
  const baseUrl = validateApiBaseUrl(input.apiBaseUrl || DEFAULT_API_BASE_URL, {
    allowLocalhostHttp: input.allowLocalhostHttp,
  });

  if (!apiKey) {
    throw new AiCommandError("API key is required");
  }
  if (!model) {
    throw new AiCommandError("Model is required");
  }

  const history = Array.isArray(input.history)
    ? input.history.filter((item): item is string => typeof item === "string")
    : [];

  const systemPrompt = buildStructuredSystemPrompt({
    mode,
    locale: input.locale,
    history,
    context: input.context,
  });

  const messages = buildMessages(systemPrompt, prompt, input.conversation);

  const response = await safeFetchUpstream(
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream, application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0,
        stream: true,
        messages,
      }),
      signal: callbacks.signal,
    },
    input.allowLocalhostHttp,
  );

  if (!response.ok) {
    const errBody = (await response.json().catch(() => null)) as {
      error?: { message?: string };
    } | null;
    throw new AiCommandError(
      errBody?.error?.message ??
        `Request failed (${response.status} ${response.statusText})`,
    );
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  // Fallback if upstream returned non-streaming JSON despite stream: true
  if (contentType.includes("application/json") || !response.body) {
    const body = (await response.json().catch(() => null)) as {
      error?: { message?: string };
      choices?: Array<{ message?: { content?: string } }>;
    } | null;
    const text = body?.choices?.[0]?.message?.content?.trim();
    if (!text) {
      throw new AiCommandError(body?.error?.message ?? "Empty response from AI");
    }
    callbacks.onDelta(text);
    return parseStructuredAiResponse(text, mode);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = "";
  let accumulated = "";

  const processLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line || !line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;

    try {
      const chunk = JSON.parse(data) as {
        choices?: Array<{
          delta?: { content?: string | null };
          message?: { content?: string | null };
        }>;
      };
      const delta =
        chunk.choices?.[0]?.delta?.content ??
        chunk.choices?.[0]?.message?.content ??
        "";
      if (delta) {
        accumulated += delta;
        callbacks.onDelta(delta);
      }
    } catch {
      // Ignore malformed/keepalive SSE payload lines
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const lines = sseBuffer.split(/\r?\n/);
      sseBuffer = lines.pop() ?? "";
      for (const line of lines) {
        processLine(line);
      }
    }
    sseBuffer += decoder.decode();
    if (sseBuffer.trim()) {
      for (const line of sseBuffer.split(/\r?\n/)) {
        processLine(line);
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (!accumulated.trim()) {
    throw new AiCommandError("Empty response from AI");
  }

  return parseStructuredAiResponse(accumulated, mode);
}

export async function testAiConnection(input: {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  allowLocalhostHttp?: boolean;
}): Promise<{ ok: true; latencyMs: number; model: string }> {
  const baseUrl = validateApiBaseUrl(input.apiBaseUrl || DEFAULT_API_BASE_URL, {
    allowLocalhostHttp: input.allowLocalhostHttp,
  });
  const apiKey = input.apiKey.trim();
  const model = input.model.trim();

  if (!apiKey) {
    throw new AiCommandError("API key is required");
  }
  if (!model) {
    throw new AiCommandError("Model is required");
  }

  const startedAt = Date.now();
  await requestCompletion(
    baseUrl,
    apiKey,
    model,
    [{ role: "user", content: "Reply with OK." }],
    input.allowLocalhostHttp,
    { maxTokens: 8 },
  );

  return {
    ok: true,
    latencyMs: Math.max(1, Date.now() - startedAt),
    model,
  };
}
