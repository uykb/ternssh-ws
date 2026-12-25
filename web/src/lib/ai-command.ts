import { api } from "@/lib/api";
import type { TerminalContextSnapshot } from "@/lib/terminal-context-bridge";

export type CommandRiskLevel = "readonly" | "mutate" | "destructive";
export type AiMode = "command" | "diagnose" | "runbook";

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

export interface AiStructuredCommandResult {
  command: string;
  explanation: string;
  riskLevel: CommandRiskLevel;
  riskReasons: string[];
  warnings: string[];
  diagnosis?: string;
  steps?: AiRunbookStep[];
  profileId?: string | null;
  model?: string;
}

export interface GenerateCommandOptions {
  prompt: string;
  history?: string[];
  signal?: AbortSignal;
}

export interface StructuredAiCommandOptions {
  prompt: string;
  history?: string[];
  context?: Partial<TerminalContextSnapshot>;
  conversation?: AiConversationTurn[];
  locale?: string;
  profileId?: string | null;
  mode?: AiMode;
  signal?: AbortSignal;
}

export interface StreamAiCommandOptions extends StructuredAiCommandOptions {
  onDelta?: (chunk: string, accumulated: string) => void;
}

export class AiCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiCommandError";
  }
}

function normalizeStructuredError(message: string): AiCommandError {
  if (message.includes("not a valid shell command")) {
    return new AiCommandError("not-a-command");
  }
  return new AiCommandError(message || "Failed to generate command");
}

export async function generateShellCommand(
  options: GenerateCommandOptions,
): Promise<string> {
  const prompt = options.prompt.trim();
  if (!prompt) {
    throw new AiCommandError("Prompt is required");
  }

  try {
    const response = await api.generateAiCommand(
      {
        prompt,
        history: options.history,
      },
      { signal: options.signal },
    );
    return response.command;
  } catch (error) {
    if (error instanceof AiCommandError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : "";
    throw normalizeStructuredError(message);
  }
}

export async function generateStructuredAiCommand(
  options: StructuredAiCommandOptions,
): Promise<AiStructuredCommandResult> {
  const prompt = options.prompt.trim();
  if (!prompt) {
    throw new AiCommandError("Prompt is required");
  }

  const response = await fetch("/api/v1/ai/command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      history: options.history,
      context: options.context,
      conversation: options.conversation,
      locale: options.locale,
      profileId: options.profileId ?? undefined,
      mode: options.mode ?? "command",
    }),
    signal: options.signal,
  });

  const body = (await response.json().catch(() => null)) as
    | (AiStructuredCommandResult & { error?: string })
    | null;

  if (!response.ok || !body) {
    throw normalizeStructuredError(
      body?.error ?? `Request failed (${response.status})`,
    );
  }

  return body;
}

export async function streamAiCommand(
  options: StreamAiCommandOptions,
): Promise<AiStructuredCommandResult> {
  const prompt = options.prompt.trim();
  if (!prompt) {
    throw new AiCommandError("Prompt is required");
  }

  const response = await fetch("/api/v1/ai/command/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
    },
    body: JSON.stringify({
      prompt,
      history: options.history,
      context: options.context,
      conversation: options.conversation,
      locale: options.locale,
      profileId: options.profileId ?? undefined,
      mode: options.mode ?? "command",
    }),
    signal: options.signal,
  });

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();

  if (!response.ok) {
    const errBody = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw normalizeStructuredError(
      errBody?.error ?? `Request failed (${response.status})`,
    );
  }

  if (contentType.includes("application/json") || !response.body) {
    const body = (await response.json().catch(() => null)) as
      | (AiStructuredCommandResult & { error?: string })
      | null;
    if (!body) {
      throw new AiCommandError("Empty response from AI");
    }
    if (body.error) {
      throw normalizeStructuredError(body.error);
    }
    return body;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let accumulated = "";
  let finalResult: AiStructuredCommandResult | null = null;
  let streamError: string | null = null;

  const handleEventBlock = (block: string) => {
    let eventName = "message";
    const dataLines: string[] = [];

    for (const rawLine of block.split(/\r?\n/)) {
      if (rawLine.startsWith("event:")) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith("data:")) {
        dataLines.push(rawLine.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join("\n");

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }

    if (eventName === "delta") {
      const text = typeof parsed.text === "string" ? parsed.text : "";
      if (text) {
        accumulated += text;
        options.onDelta?.(text, accumulated);
      }
    } else if (eventName === "result") {
      finalResult = parsed as unknown as AiStructuredCommandResult;
    } else if (eventName === "error") {
      streamError =
        typeof parsed.message === "string"
          ? parsed.message
          : "Failed to generate command";
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        if (block.trim()) {
          handleEventBlock(block);
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const block of buffer.split(/\r?\n\r?\n/)) {
        if (block.trim()) {
          handleEventBlock(block);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (streamError) {
    throw normalizeStructuredError(streamError);
  }

  if (!finalResult) {
    throw new AiCommandError("AI stream ended without a valid result");
  }

  return finalResult;
}
