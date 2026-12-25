import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import { ContextMenu, type ContextMenuItem } from "@/components/ContextMenu";
import { HostKeyDialog, type HostKeyPrompt } from "@/components/HostKeyDialog";
import { MobileTerminalKeybar } from "@/components/MobileTerminalKeybar";
import { TerminalAiPalette } from "@/components/TerminalAiPalette";
import { TerminalGhostSuggestion } from "@/components/TerminalGhostSuggestion";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { parseTerminalWidgetConfig } from "@/lib/terminal-widget-config";
import { useTheme, resolveTerminalXtermTheme } from "@/theme";
import {
  buildXtermTheme,
  resolveTerminalAppearance,
  type XtermTerminalTheme,
} from "@/theme/terminal-theme";
import {
  isSessionAlive,
  MAX_SESSION_RECONNECT_ATTEMPTS,
  type ServerSession,
} from "@/lib/sessions";
import {
  dispatchSessionStatusMessage,
  registerSessionStatusTransport,
} from "@/lib/session-status-bridge";
import {
  registerTerminalRunner,
  registerTerminalStager,
  runTerminalCommand,
  stageTerminalCommand,
} from "@/lib/terminal-bridge";
import {
  clearTerminalSessionContext,
  registerTerminalBufferReader,
  setTerminalSessionMeta,
} from "@/lib/terminal-context-bridge";
import {
  clearTerminalCwd,
  setTerminalCwd,
  updateTerminalCwdFromCommand,
  updateTerminalCwdFromOutput,
} from "@/lib/terminal-cwd-bridge";
import {
  applyInputToDraft,
  buildCompletionPayload,
  findTerminalSuggestions,
  pushTerminalHistory,
} from "@/lib/terminal-suggestions";
import { useViewport } from "@/lib/use-viewport";
import { cn } from "@/lib/utils";
import type { SessionCloseReason, TerminalWidgetProps } from "./types";
import "@xterm/xterm/css/xterm.css";

const TERMINAL_ERROR_PATTERN =
  /(command not found|Permission denied|Traceback|ERROR:|fatal:|exit status)/i;

const SEARCH_DECORATIONS: NonNullable<ISearchOptions["decorations"]> = {
  matchBackground: "#3b82f6",
  matchBorder: "#60a5fa",
  matchOverviewRuler: "#3b82f6",
  activeMatchBackground: "#f59e0b",
  activeMatchBorder: "#fbbf24",
  activeMatchColorOverviewRuler: "#f59e0b",
};

function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(/\r/g, "");
}

function readTerminalLines(terminal: Terminal, maxLines?: number): string {
  const buffer = terminal.buffer.active;
  const total = buffer.length;
  const start =
    maxLines !== undefined ? Math.max(0, total - maxLines) : 0;
  const lines: string[] = [];
  for (let i = start; i < total; i += 1) {
    const line = buffer.getLine(i);
    if (!line) continue;
    lines.push(line.translateToString(true));
  }
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.join("\n");
}

function toControlSequence(char: string): string | null {
  if (char.length !== 1) return null;
  const upper = char.toUpperCase();
  const code = upper.charCodeAt(0);
  if (code >= 64 && code <= 95) {
    return String.fromCharCode(code & 0x1f);
  }
  return null;
}

function decodeWsPayload(data: string | Blob | ArrayBuffer): string | Promise<string> {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(data);
  }
  if (data instanceof Blob) {
    return data.text();
  }
  return String(data);
}

function resolveSessionError(
  code: string | undefined,
  message: string | undefined,
  t: (key: string) => string,
): string {
  switch (code) {
    case "ssh_password_rejected":
      return t("session.passwordIncorrect");
    case "ssh_publickey_rejected":
      return t("session.publicKeyAuthFailed");
    case "ssh_auth_failed":
      return t("session.authFailed");
    default:
      return message ?? t("session.connectFailed");
  }
}

function isAuthFailureCode(code: string | undefined): boolean {
  return (
    code === "ssh_password_rejected" ||
    code === "ssh_publickey_rejected" ||
    code === "ssh_auth_failed"
  );
}

function parseControlMessage(
  data: string,
  t: (key: string) => string,
): {
  kind: "ignore" | "error" | "ready";
  message?: string;
  authFailed?: boolean;
} | null {
  if (!data.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(data) as {
      type?: string;
      code?: string;
      message?: string;
    };
    if (parsed.type === "error") {
      return {
        kind: "error",
        message: resolveSessionError(parsed.code, parsed.message, t),
        authFailed: isAuthFailureCode(parsed.code),
      };
    }
    if (
      parsed.type === "status" &&
      (parsed.message?.includes("Shell 已就绪") ||
        parsed.message?.includes("Shell ready") ||
        parsed.message?.includes("认证成功") ||
        parsed.message?.includes("authenticated"))
    ) {
      return { kind: "ready" };
    }
    return { kind: "ignore" };
  } catch {
    return null;
  }
}

interface PaneController {
  sendRaw: (data: string) => void;
  focus: () => void;
  fit: () => void;
  paste: () => void;
  openSearch: () => void;
}

interface SessionPaneProps {
  session: ServerSession;
  active: boolean;
  onStatusChange: (status: ServerSession["status"]) => void;
  onClosed: (reason?: SessionCloseReason) => void;
  onOpenAi: (mode: "command" | "diagnose", initialPrompt?: string) => void;
  onRegisterController: (
    sessionId: string,
    controller: PaneController | null,
  ) => void;
  ctrlActive: boolean;
  altActive: boolean;
  onConsumeCtrl: () => void;
  onConsumeAlt: () => void;
  t: (key: string, params?: Record<string, string | number>) => string;
  xtermTheme: XtermTerminalTheme;
  fontSize: number;
}

function SessionPane({
  session,
  active,
  onStatusChange,
  onClosed,
  onOpenAi,
  onRegisterController,
  ctrlActive,
  altActive,
  onConsumeCtrl,
  onConsumeAlt,
  t,
  xtermTheme,
  fontSize,
}: SessionPaneProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const [terminalInstance, setTerminalInstance] = useState<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const runCommandRef = useRef<(command: string) => boolean>(() => false);
  const stageCommandRef = useRef<(command: string) => boolean>(() => false);
  const onStatusChangeRef = useRef(onStatusChange);
  const onClosedRef = useRef(onClosed);
  const onOpenAiRef = useRef(onOpenAi);
  const ctrlActiveRef = useRef(ctrlActive);
  const altActiveRef = useRef(altActive);
  const onConsumeCtrlRef = useRef(onConsumeCtrl);
  const onConsumeAltRef = useRef(onConsumeAlt);

  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [partial, setPartial] = useState("");
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(0);
  const suggestionsRef = useRef<string[]>([]);
  const activeSuggestionIndexRef = useRef(0);
  const draftRef = useRef("");
  const clientTabHandledRef = useRef(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchResults, setSearchResults] = useState<{
    resultIndex: number;
    resultCount: number;
  }>({ resultIndex: -1, resultCount: 0 });

  const [detectedError, setDetectedError] = useState<string | null>(null);
  const [hostKeyPrompt, setHostKeyPrompt] = useState<HostKeyPrompt | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    open: boolean;
    x: number;
    y: number;
  }>({ open: false, x: 0, y: 0 });

  suggestionsRef.current = suggestions;
  activeSuggestionIndexRef.current = activeSuggestionIndex;
  onStatusChangeRef.current = onStatusChange;
  onClosedRef.current = onClosed;
  onOpenAiRef.current = onOpenAi;
  ctrlActiveRef.current = ctrlActive;
  altActiveRef.current = altActive;
  onConsumeCtrlRef.current = onConsumeCtrl;
  onConsumeAltRef.current = onConsumeAlt;

  const updateSuggestions = (nextPartial: string) => {
    const nextSuggestions = findTerminalSuggestions(
      session.serverId,
      nextPartial,
    );
    suggestionsRef.current = nextSuggestions;
    activeSuggestionIndexRef.current = 0;
    setPartial(nextPartial);
    setSuggestions(nextSuggestions);
    setActiveSuggestionIndex(0);
  };

  const applySuggestion = (suggestion: string) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const currentPartial = draftRef.current;
    const completion = buildCompletionPayload(currentPartial, suggestion);
    if (!completion) return;
    ws.send(completion.payload);
    draftRef.current = completion.nextDraft;
    updateSuggestions(draftRef.current);
  };

  const buildSearchOptions = useCallback(
    (incremental = false): ISearchOptions => ({
      caseSensitive: searchCaseSensitive,
      regex: searchRegex,
      incremental,
      decorations: SEARCH_DECORATIONS,
    }),
    [searchCaseSensitive, searchRegex],
  );

  const openSearchBar = useCallback(() => {
    setSearchOpen(true);
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, []);

  const closeSearchBar = useCallback(() => {
    setSearchOpen(false);
    searchAddonRef.current?.clearDecorations();
    setSearchResults({ resultIndex: -1, resultCount: 0 });
    terminalRef.current?.focus();
  }, []);

  const handleFindNext = useCallback(() => {
    if (!searchTerm) {
      searchAddonRef.current?.clearDecorations();
      return;
    }
    searchAddonRef.current?.findNext(searchTerm, buildSearchOptions(false));
  }, [searchTerm, buildSearchOptions]);

  const handleFindPrevious = useCallback(() => {
    if (!searchTerm) {
      searchAddonRef.current?.clearDecorations();
      return;
    }
    searchAddonRef.current?.findPrevious(searchTerm, buildSearchOptions(false));
  }, [searchTerm, buildSearchOptions]);

  useEffect(() => {
    if (!searchOpen) return;
    const addon = searchAddonRef.current;
    if (!addon) return;
    if (!searchTerm) {
      addon.clearDecorations();
      setSearchResults({ resultIndex: -1, resultCount: 0 });
      return;
    }
    addon.findNext(searchTerm, buildSearchOptions(true));
  }, [searchOpen, searchTerm, buildSearchOptions]);

  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const pasteNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pasteNoticeTimerRef.current !== null) {
        window.clearTimeout(pasteNoticeTimerRef.current);
      }
    };
  }, []);

  const showPasteFallbackNotice = useCallback(() => {
    setPasteNotice(t("terminal.pasteFailed"));
    terminalRef.current?.focus();
    if (pasteNoticeTimerRef.current !== null) {
      window.clearTimeout(pasteNoticeTimerRef.current);
    }
    pasteNoticeTimerRef.current = window.setTimeout(() => {
      setPasteNotice(null);
      pasteNoticeTimerRef.current = null;
    }, 3500);
  }, [t]);

  const pasteFromClipboard = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (!navigator.clipboard?.readText) {
      showPasteFallbackNotice();
      return;
    }
    void navigator.clipboard
      .readText()
      .then((text) => {
        if (!text) return;
        const currentWs = wsRef.current;
        if (currentWs && currentWs.readyState === WebSocket.OPEN) {
          currentWs.send(text);
          terminalRef.current?.focus();
        }
      })
      .catch(() => {
        showPasteFallbackNotice();
      });
  }, [showPasteFallbackNotice]);

  const copySelection = useCallback(() => {
    const term = terminalRef.current;
    if (!term || !term.hasSelection()) return;
    const selected = term.getSelection();
    if (!selected) return;
    void navigator.clipboard?.writeText(selected).catch(() => {});
  }, []);

  const exportTerminalLog = useCallback(() => {
    const term = terminalRef.current;
    if (!term) return;
    const content = readTerminalLines(term);
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `terminal-${session.sessionId.slice(0, 8)}.txt`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }, [session.sessionId]);

  const fitAndResize = useCallback(() => {
    const fitAddon = fitAddonRef.current;
    const terminal = terminalRef.current;
    const ws = wsRef.current;
    if (!fitAddon || !terminal) return;
    try {
      fitAddon.fit();
    } catch {
      return;
    }
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "resize",
          cols: terminal.cols,
          rows: terminal.rows,
        }),
      );
    }
  }, []);

  useEffect(() => {
    const unregisterRunner = registerTerminalRunner(
      session.sessionId,
      (command) => runCommandRef.current(command),
    );
    const unregisterStager = registerTerminalStager(
      session.sessionId,
      (command) => stageCommandRef.current(command),
    );
    return () => {
      unregisterRunner();
      unregisterStager();
    };
  }, [session.sessionId]);

  useEffect(() => {
    onRegisterController(session.sessionId, {
      sendRaw: (data: string) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(data);
        }
        terminalRef.current?.focus();
      },
      focus: () => {
        terminalRef.current?.focus();
      },
      fit: fitAndResize,
      paste: pasteFromClipboard,
      openSearch: openSearchBar,
    });
    return () => {
      onRegisterController(session.sessionId, null);
    };
  }, [
    session.sessionId,
    onRegisterController,
    fitAndResize,
    pasteFromClipboard,
    openSearchBar,
  ]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const terminal = new Terminal({
      allowProposedApi: true,
      allowTransparency: true,
      cursorBlink: true,
      convertEol: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
      fontSize,
      // Lift truecolor / low-contrast paste echo on transparent backgrounds.
      minimumContrastRatio: 4.5,
      theme: xtermTheme,
    });
    const fitAddon = new FitAddon();
    const searchAddon = new SearchAddon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      window.open(uri, "_blank", "noopener,noreferrer");
    });

    terminal.loadAddon(fitAddon);
    terminal.loadAddon(searchAddon);
    terminal.loadAddon(webLinksAddon);
    terminal.open(container);

    const searchResultDisposable = searchAddon.onDidChangeResults((event) => {
      setSearchResults({
        resultIndex: event.resultIndex,
        resultCount: event.resultCount,
      });
    });

    terminalRef.current = terminal;
    fitAddonRef.current = fitAddon;
    searchAddonRef.current = searchAddon;
    setTerminalInstance(terminal);

    const unregisterBufferReader = registerTerminalBufferReader(
      session.sessionId,
      () => readTerminalLines(terminal, 80),
    );

    let rafId: number | null = null;
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (rafId !== null) window.cancelAnimationFrame(rafId);
            rafId = window.requestAnimationFrame(() => {
              rafId = null;
              fitAndResize();
            });
          })
        : null;
    resizeObserver?.observe(container);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      unregisterBufferReader();
      clearTerminalSessionContext(session.sessionId);
      searchResultDisposable.dispose();
      terminal.dispose();
      terminalRef.current = null;
      fitAddonRef.current = null;
      searchAddonRef.current = null;
      setTerminalInstance(null);
    };
  }, [session.sessionId, fitAndResize]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    terminal.options.theme = xtermTheme;
  }, [xtermTheme]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;

    terminal.options.fontSize = fontSize;
    fitAndResize();
  }, [fontSize, fitAndResize]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal) return;

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}${session.wsUrl}`);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;
    onStatusChangeRef.current("connecting");
    terminal.reset();
    draftRef.current = "";
    setDetectedError(null);
    setHostKeyPrompt(null);

    const reconnectAttempt = session.reconnectAttempt;
    if (reconnectAttempt && reconnectAttempt > 0) {
      terminal.writeln(
        t("session.reconnecting", {
          current: reconnectAttempt,
          max: MAX_SESSION_RECONNECT_ATTEMPTS,
        }),
      );
    } else {
      terminal.writeln(t("session.connectingSsh"));
    }

    let disposed = false;
    let closeReason: SessionCloseReason | undefined;

    const sendResize = () => {
      const fitAddon = fitAddonRef.current;
      const term = terminalRef.current;
      if (!fitAddon || !term || ws.readyState !== WebSocket.OPEN) return;
      try {
        fitAddon.fit();
      } catch {
        return;
      }
      ws.send(
        JSON.stringify({
          type: "resize",
          cols: term.cols,
          rows: term.rows,
        }),
      );
    };

    runCommandRef.current = (command: string) => {
      const term = terminalRef.current;
      const currentWs = wsRef.current;
      if (!term || !currentWs || currentWs.readyState !== WebSocket.OPEN) {
        return false;
      }
      const normalized = command.replace(/\r\n/g, "\n").replace(/\n+$/, "");
      if (!normalized.trim()) return false;
      updateTerminalCwdFromCommand(
        session.sessionId,
        session.serverId,
        normalized.trim(),
      );
      if (!normalized.includes("\n")) {
        pushTerminalHistory(session.serverId, normalized.trim());
      }
      setDetectedError(null);
      setTerminalSessionMeta(session.sessionId, { lastError: null });
      currentWs.send(`${normalized}\n`);
      term.focus();
      return true;
    };

    stageCommandRef.current = (command: string) => {
      const term = terminalRef.current;
      const currentWs = wsRef.current;
      if (!term || !currentWs || currentWs.readyState !== WebSocket.OPEN) {
        return false;
      }
      const normalized = command.replace(/\r\n/g, "\n").replace(/[\r\n]+$/, "");
      if (!normalized) return false;
      currentWs.send(normalized);
      if (!normalized.includes("\n")) {
        draftRef.current = applyInputToDraft(draftRef.current, normalized);
        updateSuggestions(draftRef.current);
      }
      term.focus();
      return true;
    };

    ws.onopen = () => {
      sendResize();
    };

    const unregisterStatusTransport = registerSessionStatusTransport(
      session.sessionId,
      (payload) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(payload);
        }
      },
      () => ws.readyState === WebSocket.OPEN,
    );

    ws.onclose = () => {
      if (disposed) return;
      if (closeReason !== "auth_failed") {
        terminal.writeln(`\r\n${t("session.disconnected")}`);
      }
      onStatusChangeRef.current(closeReason === "auth_failed" ? "error" : "closed");
      onClosedRef.current(closeReason);
    };

    ws.onerror = () => {
      if (disposed || closeReason === "auth_failed") return;
      onStatusChangeRef.current("error");
      terminal.writeln(`\r\n${t("session.wsFailed")}`);
    };

    let ready = false;
    ws.onmessage = (event) => {
      void (async () => {
        const data = await decodeWsPayload(event.data);
        if (data.startsWith("{")) {
          try {
            const parsed = JSON.parse(data) as {
              type?: string;
              path?: string;
              host?: string;
              port?: number;
              keyType?: string;
              fingerprint?: string;
              expectedFingerprint?: string;
              receivedFingerprint?: string;
              metrics?: {
                osInfo?: string | null;
                dockerAvailable?: boolean;
              };
            };
            if (parsed.type === "cwd" && typeof parsed.path === "string") {
              setTerminalCwd(session.sessionId, parsed.path);
              return;
            }
            if (
              parsed.type === "host_key_challenge" &&
              typeof parsed.host === "string" &&
              typeof parsed.fingerprint === "string"
            ) {
              setHostKeyPrompt({
                mode: "challenge",
                host: parsed.host,
                port: typeof parsed.port === "number" ? parsed.port : 22,
                keyType: parsed.keyType ?? "ssh",
                fingerprint: parsed.fingerprint,
              });
              return;
            }
            if (
              parsed.type === "host_key_mismatch" &&
              typeof parsed.host === "string" &&
              typeof parsed.expectedFingerprint === "string" &&
              typeof parsed.receivedFingerprint === "string"
            ) {
              setHostKeyPrompt({
                mode: "mismatch",
                host: parsed.host,
                port: typeof parsed.port === "number" ? parsed.port : 22,
                keyType: parsed.keyType ?? "ssh",
                expectedFingerprint: parsed.expectedFingerprint,
                receivedFingerprint: parsed.receivedFingerprint,
              });
              closeReason = "auth_failed";
              onStatusChangeRef.current("error");
              return;
            }
            if (parsed.type === "metrics" && parsed.metrics) {
              setTerminalSessionMeta(session.sessionId, {
                osInfo: parsed.metrics.osInfo ?? null,
                dockerAvailable: parsed.metrics.dockerAvailable ?? null,
              });
            }
          } catch {
            // not JSON control
          }
          if (dispatchSessionStatusMessage(session.sessionId, data)) {
            return;
          }
        }
        const control = parseControlMessage(data, t);
        if (control) {
          if (control.kind === "error") {
            onStatusChangeRef.current("error");
            terminal.writeln(`\r\n${control.message ?? t("session.connectFailed")}`);
            if (control.authFailed) {
              closeReason = "auth_failed";
            }
            return;
          }
          if (control.kind === "ready" && !ready) {
            ready = true;
            onStatusChangeRef.current("open");
            terminal.reset();
            draftRef.current = "";
            setHostKeyPrompt(null);
            sendResize();
            return;
          }
          return;
        }
        updateTerminalCwdFromOutput(session.sessionId, data);
        terminal.write(data);

        if (ready) {
          const cleanChunk = stripAnsi(data);
          if (TERMINAL_ERROR_PATTERN.test(cleanChunk)) {
            const matchedLine =
              cleanChunk
                .split("\n")
                .map((line) => line.trim())
                .find((line) => TERMINAL_ERROR_PATTERN.test(line)) ??
              cleanChunk.trim().slice(0, 240);
            if (matchedLine) {
              setDetectedError(matchedLine);
              setTerminalSessionMeta(session.sessionId, {
                lastError: matchedLine,
              });
            }
          }
        }
      })();
    };

    const hasClientTabMatches = () =>
      findTerminalSuggestions(session.serverId, draftRef.current).length > 0;

    const onData = terminal.onData((input) => {
      if (ctrlActiveRef.current) {
        const ctrlSeq = toControlSequence(input);
        if (ctrlSeq) {
          onConsumeCtrlRef.current();
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(ctrlSeq);
          }
          return;
        }
      }

      if (altActiveRef.current && input.length > 0) {
        onConsumeAltRef.current();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(`\x1b${input}`);
        }
        return;
      }

      if (input === "\t") {
        if (clientTabHandledRef.current) {
          clientTabHandledRef.current = false;
          return;
        }
        if (hasClientTabMatches()) {
          return;
        }
      }

      if (input.includes("\r") || input === "\n") {
        const command = draftRef.current.trim();
        if (command) {
          pushTerminalHistory(session.serverId, command);
          updateTerminalCwdFromCommand(
            session.sessionId,
            session.serverId,
            command,
          );
        }
        draftRef.current = "";
        suggestionsRef.current = [];
        setSuggestions([]);
        setPartial("");
        setActiveSuggestionIndex(0);
        setDetectedError(null);
        setTerminalSessionMeta(session.sessionId, { lastError: null });
      } else {
        draftRef.current = applyInputToDraft(draftRef.current, input);
        updateSuggestions(draftRef.current);
      }

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(input);
      }
    });

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type === "keydown") {
        const isMod = event.metaKey || event.ctrlKey;
        if (isMod && !event.altKey && event.key.toLowerCase() === "f") {
          event.preventDefault();
          event.stopPropagation();
          openSearchBar();
          return false;
        }
        if (isMod && !event.altKey && event.key.toLowerCase() === "k") {
          event.preventDefault();
          event.stopPropagation();
          onOpenAiRef.current("command");
          return false;
        }
      }

      const wsCurrent = wsRef.current;
      const term = terminalRef.current;
      if (!term || !wsCurrent || wsCurrent.readyState !== WebSocket.OPEN) {
        return true;
      }

      const currentSuggestions = suggestionsRef.current;
      const suggestionIndex = activeSuggestionIndexRef.current;

      if (
        event.type === "keydown" &&
        currentSuggestions.length > 0 &&
        event.key === "ArrowUp" &&
        suggestionIndex > 0
      ) {
        event.preventDefault();
        setActiveSuggestionIndex((index) => Math.max(index - 1, 0));
        return false;
      }

      if (
        event.type === "keydown" &&
        currentSuggestions.length > 0 &&
        event.key === "ArrowDown" &&
        suggestionIndex > 0 &&
        suggestionIndex < currentSuggestions.length - 1
      ) {
        event.preventDefault();
        setActiveSuggestionIndex((index) =>
          Math.min(index + 1, currentSuggestions.length - 1),
        );
        return false;
      }

      if (
        event.type === "keydown" &&
        event.key === "Tab" &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      ) {
        const current = draftRef.current;
        const matches = findTerminalSuggestions(session.serverId, current);
        if (matches.length === 0) return true;

        event.preventDefault();
        clientTabHandledRef.current = true;
        const pick =
          matches[Math.min(activeSuggestionIndexRef.current, matches.length - 1)] ??
          matches[0] ??
          "";
        if (pick) applySuggestion(pick);
        return false;
      }

      return true;
    });

    return () => {
      disposed = true;
      onData.dispose();
      terminal.attachCustomKeyEventHandler(() => true);
      unregisterStatusTransport();
      ws.close();
      wsRef.current = null;
      runCommandRef.current = () => false;
      stageCommandRef.current = () => false;
      clearTerminalCwd(session.sessionId);
    };
  }, [session.serverId, session.sessionId, session.wsUrl, t, openSearchBar]);

  useEffect(() => {
    if (!active) return;
    fitAndResize();
  }, [active, fitAndResize]);

  const handleHostKeyRespond = useCallback((accept: boolean) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "host_key_response", accept }));
    }
  }, []);

  const contextMenuItems = useMemo<ContextMenuItem[]>(() => {
    const hasSelection = terminalRef.current?.hasSelection() ?? false;
    return [
      {
        id: "copy",
        label: t("terminal.copySelection"),
        disabled: !hasSelection,
        onSelect: copySelection,
      },
      {
        id: "paste",
        label: t("terminal.paste"),
        disabled: !isSessionAlive(session.status),
        onSelect: pasteFromClipboard,
      },
      {
        id: "search",
        label: t("terminal.searchMenu"),
        onSelect: openSearchBar,
      },
      {
        id: "ask-ai",
        label: t("terminal.askAiMenu"),
        onSelect: () => onOpenAi("command"),
      },
      {
        id: "clear",
        label: t("terminal.clearScreen"),
        onSelect: () => {
          terminalRef.current?.clear();
        },
      },
      {
        id: "export",
        label: t("terminal.exportLog"),
        onSelect: exportTerminalLog,
      },
    ];
  }, [
    t,
    session.status,
    copySelection,
    pasteFromClipboard,
    openSearchBar,
    onOpenAi,
    exportTerminalLog,
    contextMenu.open,
  ]);

  return (
    <div
      ref={hostRef}
      className={cn(
        "terminal-widget-host absolute inset-0 overflow-hidden p-1",
        !active && "invisible pointer-events-none",
      )}
      onContextMenu={(event) => {
        if (!active) return;
        event.preventDefault();
        setContextMenu({
          open: true,
          x: event.clientX,
          y: event.clientY,
        });
      }}
    >
      <div ref={containerRef} className="h-full w-full" />

      {active && searchOpen && (
        <div className="glass-popover widget-no-drag absolute top-2 right-2 z-30 flex max-w-[calc(100%-1rem)] items-center gap-1 rounded-2xl px-2 py-1.5">
          <Search className="ml-1 h-3.5 w-3.5 shrink-0 text-[var(--color-muted-foreground)]" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                closeSearchBar();
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (event.shiftKey) {
                  handleFindPrevious();
                } else {
                  handleFindNext();
                }
              }
            }}
            placeholder={t("terminal.searchPlaceholder")}
            className="w-32 bg-transparent text-xs text-[var(--color-foreground)] placeholder:text-[var(--color-muted-foreground)]/70 outline-none sm:w-44"
          />
          {searchTerm && (
            <span className="shrink-0 px-1 text-[11px] tabular-nums text-[var(--color-muted-foreground)]">
              {searchResults.resultCount > 0
                ? `${searchResults.resultIndex + 1}/${searchResults.resultCount}`
                : "0/0"}
            </span>
          )}
          <button
            type="button"
            aria-pressed={searchCaseSensitive}
            title={t("terminal.searchCaseSensitive")}
            className={cn(
              "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[11px] font-semibold transition-colors",
              searchCaseSensitive
                ? "bg-[var(--color-primary)]/20 text-[var(--color-primary)]"
                : "text-[var(--color-muted-foreground)] hover:bg-[var(--glass-pill-hover-bg)] hover:text-[var(--color-foreground)]",
            )}
            onClick={() => setSearchCaseSensitive((v) => !v)}
          >
            Aa
          </button>
          <button
            type="button"
            aria-pressed={searchRegex}
            title={t("terminal.searchRegex")}
            className={cn(
              "inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full font-mono text-[11px] font-semibold transition-colors",
              searchRegex
                ? "bg-[var(--color-primary)]/20 text-[var(--color-primary)]"
                : "text-[var(--color-muted-foreground)] hover:bg-[var(--glass-pill-hover-bg)] hover:text-[var(--color-foreground)]",
            )}
            onClick={() => setSearchRegex((v) => !v)}
          >
            .*
          </button>
          <button
            type="button"
            title={t("terminal.searchPrevious")}
            className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--color-muted-foreground)] hover:bg-[var(--glass-pill-hover-bg)] hover:text-[var(--color-foreground)]"
            onClick={handleFindPrevious}
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={t("terminal.searchNext")}
            className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--color-muted-foreground)] hover:bg-[var(--glass-pill-hover-bg)] hover:text-[var(--color-foreground)]"
            onClick={handleFindNext}
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title={t("common.close")}
            className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--color-muted-foreground)] hover:bg-[var(--glass-pill-hover-bg)] hover:text-[var(--color-foreground)]"
            onClick={closeSearchBar}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {active && detectedError && (
        <div className="glass-popover widget-no-drag absolute right-2.5 bottom-2.5 z-20 flex items-center gap-1 rounded-full border-[var(--color-primary)]/40 py-1 pr-1.5 pl-3 text-xs shadow-lg">
          <button
            type="button"
            className="flex cursor-pointer items-center gap-1.5 font-medium text-[var(--color-foreground)] transition-colors hover:text-[var(--color-primary)]"
            onClick={() => {
              const snippet = detectedError;
              setDetectedError(null);
              onOpenAi("diagnose", snippet);
            }}
          >
            <Sparkles className="h-3.5 w-3.5 text-[var(--color-primary)]" />
            <span>{t("terminal.aiDiagnoseError")}</span>
          </button>
          <button
            type="button"
            aria-label={t("common.close")}
            className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--color-muted-foreground)] hover:bg-[var(--glass-pill-hover-bg)] hover:text-[var(--color-foreground)]"
            onClick={() => setDetectedError(null)}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {active && pasteNotice && (
        <div
          role="status"
          aria-live="polite"
          className="widget-no-drag glass-popover absolute bottom-2 left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-2 rounded-full border-amber-500/40 bg-amber-500/14 px-3 py-1.5 text-[11px] font-medium text-amber-900 dark:border-amber-400/40 dark:bg-amber-500/20 dark:text-amber-200"
        >
          <span className="min-w-0 leading-snug">{pasteNotice}</span>
          <button
            type="button"
            aria-label={t("common.close")}
            className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10"
            onClick={() => setPasteNotice(null)}
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {active && partial.length > 0 && suggestions.length > 0 && (
        <TerminalGhostSuggestion
          activeIndex={activeSuggestionIndex}
          hostRef={hostRef}
          partial={partial}
          suggestions={suggestions}
          terminal={terminalInstance}
        />
      )}

      <ContextMenu
        open={contextMenu.open}
        x={contextMenu.x}
        y={contextMenu.y}
        items={contextMenuItems}
        onClose={() => setContextMenu((prev) => ({ ...prev, open: false }))}
      />

      <HostKeyDialog
        prompt={hostKeyPrompt}
        onRespond={handleHostKeyRespond}
        onClose={() => setHostKeyPrompt(null)}
      />
    </div>
  );
}

function sessionTabStatusClass(status: ServerSession["status"]): string {
  if (status === "open") return "bg-[var(--color-primary)]";
  if (status === "connecting") return "bg-[var(--color-muted-foreground)] animate-pulse";
  if (status === "error") return "bg-[var(--color-destructive)]";
  return "bg-[var(--color-muted-foreground)]/40";
}

export function TerminalWidget({
  serverSessions,
  allSessions,
  activeServerId,
  activeSessionId,
  configJson,
  onSelectSession,
  onAddTerminal,
  onCloseTerminal,
  onSessionStatusChange,
  onSessionClosed,
  onStatusChange,
}: TerminalWidgetProps) {
  const { t } = useI18n();
  const { isMobile } = useViewport();
  const { resolvedTheme } = useTheme();
  const terminalConfig = useMemo(
    () => parseTerminalWidgetConfig(configJson),
    [configJson],
  );
  const terminalTheme = terminalConfig.theme;
  const fontSize = terminalConfig.fontSize;
  const resolvedTerminalColors = useMemo(
    () => resolveTerminalXtermTheme(terminalTheme, resolvedTheme),
    [terminalTheme, resolvedTheme],
  );
  const xtermTheme = useMemo(
    () =>
      buildXtermTheme(
        resolvedTerminalColors,
        resolveTerminalAppearance(
          terminalTheme,
          resolvedTheme,
          resolvedTerminalColors,
        ),
      ),
    [resolvedTerminalColors, resolvedTheme, terminalTheme],
  );
  const activeSession = serverSessions.find(
    (session) => session.sessionId === activeSessionId,
  );

  const controllersRef = useRef(new Map<string, PaneController>());
  const [ctrlActive, setCtrlActive] = useState(false);
  const [altActive, setAltActive] = useState(false);
  const [aiPaletteOpen, setAiPaletteOpen] = useState(false);
  const [aiPaletteMode, setAiPaletteMode] = useState<"command" | "diagnose">(
    "command",
  );
  const [aiPalettePrompt, setAiPalettePrompt] = useState<string | undefined>(
    undefined,
  );

  const registerController = useCallback(
    (sessionId: string, controller: PaneController | null) => {
      if (controller) {
        controllersRef.current.set(sessionId, controller);
      } else {
        controllersRef.current.delete(sessionId);
      }
    },
    [],
  );

  const handleOpenAi = useCallback(
    (mode: "command" | "diagnose" = "command", initialPrompt?: string) => {
      setAiPaletteMode(mode);
      setAiPalettePrompt(initialPrompt);
      setAiPaletteOpen(true);
    },
    [],
  );

  useEffect(() => {
    onStatusChange?.(activeSession?.status ?? "idle");
  }, [activeSession?.status, onStatusChange]);

  useEffect(() => {
    setCtrlActive(false);
    setAltActive(false);
  }, [activeSessionId]);

  useEffect(() => {
    if (
      !isMobile ||
      !activeSessionId ||
      typeof window === "undefined" ||
      !window.visualViewport
    ) {
      return;
    }

    const vv = window.visualViewport;
    const handleViewportResize = () => {
      window.requestAnimationFrame(() => {
        controllersRef.current.get(activeSessionId)?.fit();
      });
    };

    vv.addEventListener("resize", handleViewportResize);
    return () => {
      vv.removeEventListener("resize", handleViewportResize);
    };
  }, [isMobile, activeSessionId]);

  const handleWidgetKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const isMod = event.metaKey || event.ctrlKey;
    if (!isMod || event.altKey || !activeSessionId) return;
    const key = event.key.toLowerCase();
    if (key === "f") {
      event.preventDefault();
      controllersRef.current.get(activeSessionId)?.openSearch();
    } else if (key === "k") {
      event.preventDefault();
      handleOpenAi("command");
    }
  };

  return (
    <div
      className="relative flex h-full min-h-0 flex-col p-2 sm:p-3"
      onKeyDown={handleWidgetKeyDown}
    >
      {!activeServerId && (
        <p className="mb-2 text-sm text-[var(--color-muted-foreground)]">
          {t("terminal.emptyHint")}
        </p>
      )}

      {activeServerId && (
        <div className="mb-2 flex min-h-8 items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-0.5 py-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {serverSessions.map((session, index) => {
              const isActive = session.sessionId === activeSessionId;
              return (
                <div
                  key={session.sessionId}
                  className={cn(
                    "flex h-7 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs transition-colors",
                    isActive
                      ? "border-[var(--color-primary)]/50 bg-[var(--color-primary)]/14 text-[var(--color-foreground)] shadow-[inset_0_1px_0_rgb(255_255_255/0.35)]"
                      : "glass-pill text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]",
                  )}
                >
                  <button
                    type="button"
                    className="flex min-w-0 cursor-pointer items-center gap-1.5"
                    onClick={() => onSelectSession(session.sessionId)}
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        sessionTabStatusClass(session.status),
                      )}
                    />
                    <span className="truncate">
                      {t("terminal.tab", { index: index + 1 })}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--color-muted-foreground)] hover:bg-[var(--glass-pill-hover-bg)] hover:text-[var(--color-foreground)]"
                    title={t("terminal.closeTab")}
                    onClick={() => onCloseTerminal(session.sessionId)}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
            <Button
              className="h-7 w-7 shrink-0 p-0"
              size="icon-sm"
              title={t("terminal.newTab")}
              variant="secondary"
              onClick={onAddTerminal}
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>
          {activeSession && (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                className="h-7 w-7 shrink-0 p-0"
                size="icon-sm"
                title={t("terminal.searchMenu")}
                variant="ghost"
                onClick={() =>
                  controllersRef.current.get(activeSession.sessionId)?.openSearch()
                }
              >
                <Search className="h-3.5 w-3.5" />
              </Button>
              <Button
                className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                size="sm"
                title={t("terminal.askAiMenu")}
                variant="secondary"
                onClick={() => handleOpenAi("command")}
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--color-primary)]" />
                <span className="hidden sm:inline">AI</span>
              </Button>
            </div>
          )}
        </div>
      )}

      {activeServerId && serverSessions.length > 0 && (
        <p className="mb-2 hidden text-[11px] text-[var(--color-muted-foreground)] sm:block">
          {t("terminal.suggestHint")}
        </p>
      )}

      {activeServerId && serverSessions.length === 0 && (
        <p className="mb-2 text-sm text-[var(--color-muted-foreground)]">
          {t("terminal.noTabsHint")}
        </p>
      )}

      <div className="relative min-h-0 flex-1">
        {allSessions.map((session) => (
          <SessionPane
            key={session.sessionId}
            active={
              session.serverId === activeServerId &&
              session.sessionId === activeSessionId
            }
            xtermTheme={xtermTheme}
            fontSize={fontSize}
            session={session}
            t={t}
            ctrlActive={ctrlActive}
            altActive={altActive}
            onConsumeCtrl={() => setCtrlActive(false)}
            onConsumeAlt={() => setAltActive(false)}
            onOpenAi={handleOpenAi}
            onRegisterController={registerController}
            onClosed={(reason) => onSessionClosed(session.sessionId, reason)}
            onStatusChange={(status) =>
              onSessionStatusChange(session.sessionId, status)
            }
          />
        ))}
      </div>

      {isMobile && activeSession && (
        <MobileTerminalKeybar
          disabled={!isSessionAlive(activeSession.status)}
          ctrlActive={ctrlActive}
          altActive={altActive}
          onToggleCtrl={() => setCtrlActive((v) => !v)}
          onToggleAlt={() => setAltActive((v) => !v)}
          onSendInput={(data) =>
            controllersRef.current.get(activeSession.sessionId)?.sendRaw(data)
          }
          onPaste={() =>
            controllersRef.current.get(activeSession.sessionId)?.paste()
          }
          onOpenAi={() => handleOpenAi("command")}
        />
      )}

      <TerminalAiPalette
        open={aiPaletteOpen}
        onOpenChange={setAiPaletteOpen}
        sessionId={activeSession?.sessionId ?? null}
        serverId={activeServerId}
        initialMode={aiPaletteMode}
        initialPrompt={aiPalettePrompt}
        onStageCommand={(cmd) =>
          activeSession ? stageTerminalCommand(activeSession.sessionId, cmd) : false
        }
        onRunCommand={(cmd) =>
          activeSession ? runTerminalCommand(activeSession.sessionId, cmd) : false
        }
      />
    </div>
  );
}
