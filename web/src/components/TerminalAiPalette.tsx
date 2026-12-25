import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  CornerDownLeft,
  FolderOpen,
  ListChecks,
  Loader2,
  Monitor,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Stethoscope,
  Terminal,
  X,
} from "lucide-react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassSelect } from "@/components/ui/glass-select";
import { GlassTabs } from "@/components/ui/glass-tabs";
import { Textarea } from "@/components/ui/textarea";
import { useI18n } from "@/i18n";
import {
  AiCommandError,
  streamAiCommand,
  type AiConversationTurn,
  type AiMode,
  type AiRunbookStep,
  type AiStructuredCommandResult,
  type CommandRiskLevel,
} from "@/lib/ai-command";
import {
  AI_SETTINGS_CHANGED_EVENT,
  getSelectedAiProfileId,
  listAiProfiles,
  setSelectedAiProfileId,
  type AiProfile,
} from "@/lib/ai-settings";
import {
  getTerminalContextSnapshot,
  type TerminalContextSnapshot,
} from "@/lib/terminal-context-bridge";
import { getTerminalHistory } from "@/lib/terminal-suggestions";
import { cn } from "@/lib/utils";

export interface TerminalAiPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string | null;
  serverId: string | null;
  initialMode?: "command" | "diagnose";
  initialPrompt?: string;
  onStageCommand: (command: string) => boolean;
  onRunCommand: (command: string) => boolean;
}

function tf(
  t: (key: string, params?: Record<string, string | number>) => string,
  key: string,
  fallback: string,
  params?: Record<string, string | number>,
): string {
  const translated = t(key, params);
  return translated === key ? fallback : translated;
}

function RiskBadge({
  riskLevel,
  t,
}: {
  riskLevel: CommandRiskLevel;
  t: (key: string, params?: Record<string, string | number>) => string;
}) {
  if (riskLevel === "destructive") {
    return (
      <Badge className="gap-1 border-red-500/45 bg-red-500/12 text-red-700 dark:border-red-400/45 dark:bg-red-500/20 dark:text-red-300">
        <ShieldAlert className="h-3 w-3" />
        {tf(t, "ai.riskDestructive", "Destructive")}
      </Badge>
    );
  }

  if (riskLevel === "mutate") {
    return (
      <Badge className="gap-1 border-amber-500/45 bg-amber-500/14 text-amber-800 dark:border-amber-400/45 dark:bg-amber-500/20 dark:text-amber-200">
        <AlertTriangle className="h-3 w-3" />
        {tf(t, "ai.riskMutate", "Mutate")}
      </Badge>
    );
  }

  return (
    <Badge className="gap-1 border-emerald-500/45 bg-emerald-500/14 text-emerald-800 dark:border-emerald-400/45 dark:bg-emerald-500/20 dark:text-emerald-300">
      <ShieldCheck className="h-3 w-3" />
      {tf(t, "ai.riskReadonly", "Read-only")}
    </Badge>
  );
}

interface QuickPromptPreset {
  id: string;
  labelKey: string;
  fallbackLabel: string;
  promptKey: string;
  fallbackPrompt: string;
  mode: AiMode;
}

const QUICK_PROMPTS: readonly QuickPromptPreset[] = [
  {
    id: "ports",
    labelKey: "ai.quickPortsLabel",
    fallbackLabel: "Check listening ports",
    promptKey: "ai.quickPortsPrompt",
    fallbackPrompt: "Show all listening TCP/UDP ports and the processes using them",
    mode: "command",
  },
  {
    id: "disk",
    labelKey: "ai.quickDiskLabel",
    fallbackLabel: "Largest disk files",
    promptKey: "ai.quickDiskPrompt",
    fallbackPrompt: "Find the 15 largest files or directories under the current path",
    mode: "command",
  },
  {
    id: "diagnose",
    labelKey: "ai.quickDiagnoseLabel",
    fallbackLabel: "Diagnose recent error",
    promptKey: "ai.quickDiagnosePrompt",
    fallbackPrompt: "Analyze the recent terminal error and suggest a safe fix",
    mode: "diagnose",
  },
  {
    id: "docker",
    labelKey: "ai.quickDockerPruneLabel",
    fallbackLabel: "Clean dangling Docker images",
    promptKey: "ai.quickDockerPrunePrompt",
    fallbackPrompt: "List and clean dangling Docker images safely",
    mode: "command",
  },
];

export function TerminalAiPalette({
  open,
  onOpenChange,
  sessionId,
  serverId,
  initialMode = "command",
  initialPrompt = "",
  onStageCommand,
  onRunCommand,
}: TerminalAiPaletteProps): ReactNode {
  const { t, locale } = useI18n();
  const [mode, setMode] = useState<AiMode>(initialMode);
  const [profiles, setProfiles] = useState<AiProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    () => getSelectedAiProfileId() ?? "",
  );

  const [snapshot, setSnapshot] = useState<TerminalContextSnapshot>(() =>
    getTerminalContextSnapshot(sessionId),
  );
  const [includeCwd, setIncludeCwd] = useState(true);
  const [includeOs, setIncludeOs] = useState(true);
  const [includeOutput, setIncludeOutput] = useState(initialMode === "diagnose");

  const [prompt, setPrompt] = useState(initialPrompt);
  const [conversation, setConversation] = useState<AiConversationTurn[]>([]);
  const [lastUserPrompt, setLastUserPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [streamPreview, setStreamPreview] = useState("");
  const [result, setResult] = useState<AiStructuredCommandResult | null>(null);
  const [editableCommand, setEditableCommand] = useState("");
  const [error, setError] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDestructiveMain, setConfirmDestructiveMain] = useState(false);
  const [confirmDestructiveStep, setConfirmDestructiveStep] = useState<number | null>(null);
  const [completedSteps, setCompletedSteps] = useState<Record<number, "staged" | "ran">>({});

  const abortRef = useRef<AbortController | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const loadProfiles = useCallback(() => {
    void listAiProfiles()
      .then((list) => {
        setProfiles(list);
        setSelectedProfileId((prev) => {
          if (prev && list.some((p) => p.id === prev)) return prev;
          const def = list.find((p) => p.isDefault) ?? list[0];
          return def?.id ?? "";
        });
      })
      .catch(() => {
        // Keep current state on transient errors
      });
  }, []);

  useEffect(() => {
    if (!open) return;
    loadProfiles();
    const sync = () => loadProfiles();
    window.addEventListener(AI_SETTINGS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(AI_SETTINGS_CHANGED_EVENT, sync);
  }, [open, loadProfiles]);

  // Refresh snapshot & reset transient state when opened
  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      setGenerating(false);
      return;
    }

    const nextSnapshot = getTerminalContextSnapshot(sessionId);
    setSnapshot(nextSnapshot);
    setMode(initialMode);
    setIncludeCwd(Boolean(nextSnapshot.cwd));
    setIncludeOs(Boolean(nextSnapshot.osInfo));
    setIncludeOutput(
      initialMode === "diagnose" || Boolean(nextSnapshot.lastError),
    );
    setError(null);
    setConfirmDestructiveMain(false);
    setConfirmDestructiveStep(null);

    if (initialPrompt) {
      setPrompt(initialPrompt);
    } else if (initialMode === "diagnose") {
      setPrompt(
        tf(
          t,
          "ai.quickDiagnosePrompt",
          "Analyze the recent terminal error and suggest a safe fix",
        ),
      );
    } else {
      setPrompt("");
    }

    const focusTimer = window.setTimeout(() => {
      const el = promptRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      const end = el.value.length;
      if (end > 0) {
        el.setSelectionRange(end, end);
      }
    }, 80);

    return () => window.clearTimeout(focusTimer);
  }, [open, sessionId, initialMode, initialPrompt, t]);

  const history = useMemo(
    () => (serverId ? getTerminalHistory(serverId) : []),
    [serverId, open, result],
  );

  const hasConfiguredProfile = profiles.some((p) => p.hasApiKey);

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
  }, []);

  const handleResetConversation = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
    setConversation([]);
    setLastUserPrompt("");
    setResult(null);
    setEditableCommand("");
    setStreamPreview("");
    setError(null);
    setConfirmDestructiveMain(false);
    setConfirmDestructiveStep(null);
    setCompletedSteps({});
    requestAnimationFrame(() => promptRef.current?.focus());
  }, []);

  const handleGenerate = useCallback(
    async (overridePrompt?: string, overrideMode?: AiMode) => {
      const targetPrompt = (overridePrompt ?? prompt).trim();
      const targetMode = overrideMode ?? mode;

      if (!targetPrompt) {
        setError(t("ai.promptRequired"));
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setGenerating(true);
      setError(null);
      setStreamPreview("");
      setConfirmDestructiveMain(false);
      setConfirmDestructiveStep(null);

      const liveSnapshot = getTerminalContextSnapshot(sessionId);
      setSnapshot(liveSnapshot);

      const contextPayload: Partial<TerminalContextSnapshot> = {};
      if (includeCwd && liveSnapshot.cwd) contextPayload.cwd = liveSnapshot.cwd;
      if (includeOs && liveSnapshot.osInfo) {
        contextPayload.osInfo = liveSnapshot.osInfo;
      }
      if (liveSnapshot.username) contextPayload.username = liveSnapshot.username;
      if (liveSnapshot.dockerAvailable !== null) {
        contextPayload.dockerAvailable = liveSnapshot.dockerAvailable;
      }
      if (includeOutput || targetMode === "diagnose") {
        if (liveSnapshot.recentOutput) {
          contextPayload.recentOutput = liveSnapshot.recentOutput;
        }
        if (liveSnapshot.lastError) {
          contextPayload.lastError = liveSnapshot.lastError;
        }
      }

      try {
        const nextResult = await streamAiCommand({
          prompt: targetPrompt,
          history,
          context: contextPayload,
          conversation,
          locale,
          profileId: selectedProfileId || undefined,
          mode: targetMode,
          signal: controller.signal,
          onDelta: (_chunk, accumulated) => {
            setStreamPreview(accumulated);
          },
        });

        setResult(nextResult);
        setEditableCommand(nextResult.command);
        setLastUserPrompt(targetPrompt);
        setCompletedSteps({});
        setConversation((prev) => [
          ...prev.slice(-4),
          { role: "user", content: targetPrompt },
          {
            role: "assistant",
            content: JSON.stringify({
              command: nextResult.command,
              explanation: nextResult.explanation,
              riskLevel: nextResult.riskLevel,
            }),
          },
        ]);
        setPrompt("");
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        setError(
          err instanceof AiCommandError
            ? err.message === "not-a-command"
              ? t("ai.notACommand")
              : err.message
            : err instanceof Error
              ? err.message
              : t("ai.generateFailed"),
        );
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setGenerating(false);
      }
    },
    [
      conversation,
      history,
      includeCwd,
      includeOs,
      includeOutput,
      locale,
      mode,
      prompt,
      selectedProfileId,
      sessionId,
      t,
    ],
  );

  const handleStage = useCallback(
    (cmd?: string, closeAfter = true) => {
      const target = (cmd ?? editableCommand).trim();
      if (!target) return;
      const ok = onStageCommand(target);
      if (!ok) {
        setError(t("ai.sendFailed"));
        return;
      }
      setError(null);
      if (closeAfter) {
        onOpenChange(false);
      }
    },
    [editableCommand, onOpenChange, onStageCommand, t],
  );

  const handleRun = useCallback(
    (
      cmd: string,
      riskLevel: CommandRiskLevel,
      stepIndex?: number,
      closeAfter = true,
    ) => {
      const target = cmd.trim();
      if (!target) return;

      if (riskLevel === "destructive") {
        if (stepIndex !== undefined) {
          if (confirmDestructiveStep !== stepIndex) {
            setConfirmDestructiveStep(stepIndex);
            return;
          }
          setConfirmDestructiveStep(null);
        } else {
          if (!confirmDestructiveMain) {
            setConfirmDestructiveMain(true);
            return;
          }
          setConfirmDestructiveMain(false);
        }
      }

      const ok = onRunCommand(target);
      if (!ok) {
        setError(t("ai.sendFailed"));
        return;
      }

      setError(null);
      if (stepIndex !== undefined) {
        setCompletedSteps((prev) => ({ ...prev, [stepIndex]: "ran" }));
      }
      if (closeAfter) {
        onOpenChange(false);
      }
    },
    [
      confirmDestructiveMain,
      confirmDestructiveStep,
      onOpenChange,
      onRunCommand,
      t,
    ],
  );

  const handleCopy = useCallback(
    async (text: string, id: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      try {
        await navigator.clipboard.writeText(trimmed);
        setCopiedId(id);
        window.setTimeout(() => {
          setCopiedId((prev) => (prev === id ? null : prev));
        }, 1200);
      } catch {
        setError(t("ai.copyFailed"));
      }
    },
    [t],
  );

  // Global palette keyboard shortcuts for fast Stage (Enter) & Run (Cmd/Ctrl+Enter)
  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && generating) {
        event.preventDefault();
        event.stopPropagation();
        handleStop();
        return;
      }

      const target = event.target as HTMLElement | null;
      const isPromptTextarea = target === promptRef.current;
      const isInputFocused =
        target?.tagName === "TEXTAREA" || target?.tagName === "INPUT";

      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        if (prompt.trim()) {
          event.preventDefault();
          void handleGenerate();
          return;
        }
        if (result && editableCommand.trim()) {
          event.preventDefault();
          if (result.riskLevel === "destructive") {
            setConfirmDestructiveMain(true);
            return;
          }
          handleRun(editableCommand, result.riskLevel, undefined, true);
        }
        return;
      }

      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        if (isPromptTextarea && prompt.trim()) {
          event.preventDefault();
          void handleGenerate();
          return;
        }
        if (
          result &&
          editableCommand.trim() &&
          !prompt.trim() &&
          (!isInputFocused || isPromptTextarea)
        ) {
          event.preventDefault();
          handleStage(editableCommand, true);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    editableCommand,
    generating,
    handleGenerate,
    handleRun,
    handleStage,
    handleStop,
    open,
    prompt,
    result,
  ]);

  const modeOptions = useMemo(
    () => [
      {
        value: "command" as const,
        label: tf(t, "ai.modeCommand", "Command"),
        icon: <Terminal className="h-3.5 w-3.5" />,
      },
      {
        value: "diagnose" as const,
        label: tf(t, "ai.modeDiagnose", "Diagnose"),
        icon: <Stethoscope className="h-3.5 w-3.5" />,
      },
      {
        value: "runbook" as const,
        label: tf(t, "ai.modeRunbook", "Runbook"),
        icon: <ListChecks className="h-3.5 w-3.5" />,
      },
    ],
    [t],
  );

  const renderStepCard = (step: AiRunbookStep, index: number) => {
    const isDestructive = step.riskLevel === "destructive";
    const stepConfirming = confirmDestructiveStep === index;
    const status = completedSteps[index];

    return (
      <div
        key={`${index}-${step.title}`}
        className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-3 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="glass-pill inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold">
              {index + 1}
            </span>
            <span className="truncate text-xs font-semibold text-[var(--color-foreground)]">
              {step.title}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {status && (
              <Badge className="gap-1 border-emerald-500/40 bg-emerald-500/12 text-[10px] text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-500/18 dark:text-emerald-300">
                <Check className="h-2.5 w-2.5" />
                {status === "ran"
                  ? tf(t, "ai.stepRan", "Ran")
                  : tf(t, "ai.stepStaged", "Staged")}
              </Badge>
            )}
            <RiskBadge riskLevel={step.riskLevel} t={t} />
          </div>
        </div>

        {step.explanation && (
          <p className="text-[11px] text-[var(--color-muted-foreground)]">
            {step.explanation}
          </p>
        )}

        <pre className="overflow-x-auto rounded-xl border border-[var(--glass-border)] bg-[var(--color-background)]/55 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-[var(--color-foreground)]">
          <code>{step.command}</code>
        </pre>

        {(step.warnings.length > 0 || step.riskReasons.length > 0) && (
          <div className="space-y-0.5 text-[11px] text-amber-800 dark:text-amber-200">
            {[...step.warnings, ...step.riskReasons].map((w, i) => (
              <p key={i} className="flex items-start gap-1">
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                <span>{w}</span>
              </p>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2.5 text-[11px]"
            onClick={() => void handleCopy(step.command, `step-${index}`)}
          >
            <Copy className="h-3 w-3" />
            {copiedId === `step-${index}` ? t("ai.copied") : t("ai.copy")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-7 px-2.5 text-[11px]"
            disabled={!sessionId}
            onClick={() => {
              const ok = onStageCommand(step.command);
              if (ok) {
                setCompletedSteps((prev) => ({ ...prev, [index]: "staged" }));
              } else {
                setError(t("ai.sendFailed"));
              }
            }}
          >
            <CornerDownLeft className="h-3 w-3" />
            {tf(t, "ai.stageCommand", "Stage")}
          </Button>
          {stepConfirming ? (
            <div className="flex items-center gap-1">
              <Button
                size="sm"
                variant="destructive"
                className="h-7 px-2.5 text-[11px]"
                disabled={!sessionId}
                onClick={() => handleRun(step.command, step.riskLevel, index, false)}
              >
                <ShieldAlert className="h-3 w-3" />
                {tf(t, "ai.confirmRunDestructive", "Confirm run")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-[11px]"
                onClick={() => setConfirmDestructiveStep(null)}
              >
                {t("common.cancel")}
              </Button>
            </div>
          ) : (
            <Button
              size="sm"
              variant={isDestructive ? "destructive" : "default"}
              className="h-7 px-2.5 text-[11px]"
              disabled={!sessionId}
              onClick={() => handleRun(step.command, step.riskLevel, index, false)}
            >
              <Play className="h-3 w-3" />
              {tf(t, "ai.runNow", "Run")}
            </Button>
          )}
        </div>
      </div>
    );
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      className="sm:max-w-2xl"
    >
      <div className="flex flex-col gap-3.5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="glass-pill inline-flex h-8 w-8 items-center justify-center rounded-full text-[var(--color-primary)]">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-base font-semibold leading-tight text-[var(--color-foreground)]">
                {tf(t, "ai.paletteTitle", "AI Terminal Copilot")}
              </h2>
              <p className="text-[11px] text-[var(--color-muted-foreground)]">
                {tf(
                  t,
                  "ai.paletteSubtitle",
                  "Generate, diagnose, or build runbooks with live terminal context",
                )}
              </p>
            </div>
          </div>

          <div className="flex max-w-full items-center gap-1.5">
            {profiles.length > 0 && (
              <GlassSelect
                size="sm"
                wrapperClassName="max-w-[165px] sm:max-w-[230px]"
                className="truncate"
                aria-label={tf(t, "ai.selectProfile", "AI profile")}
                value={selectedProfileId}
                onChange={(event) => {
                  setSelectedProfileId(event.target.value);
                  setSelectedAiProfileId(event.target.value);
                }}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.model})
                  </option>
                ))}
              </GlassSelect>
            )}
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("common.close")}
              onClick={() => onOpenChange(false)}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Mode Tabs + Context Chips */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <GlassTabs
            size="sm"
            options={modeOptions}
            value={mode}
            onChange={(nextMode) => {
              setMode(nextMode);
              if (nextMode === "diagnose") {
                setIncludeOutput(true);
              }
            }}
            aria-label={tf(t, "ai.modeLabel", "AI mode")}
          />

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={!snapshot.cwd}
              onClick={() => setIncludeCwd((v) => !v)}
              className={cn(
                "glass-pill inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] transition-opacity disabled:opacity-40",
                includeCwd && snapshot.cwd
                  ? "border-[var(--color-primary)]/50 text-[var(--color-foreground)]"
                  : "text-[var(--color-muted-foreground)] opacity-65",
              )}
              title={snapshot.cwd ?? undefined}
            >
              <FolderOpen className="h-3 w-3 shrink-0 text-[var(--color-primary)]" />
              <span className="max-w-[120px] truncate">
                {snapshot.cwd ?? tf(t, "ai.contextCwd", "cwd")}
              </span>
            </button>

            <button
              type="button"
              disabled={!snapshot.osInfo}
              onClick={() => setIncludeOs((v) => !v)}
              className={cn(
                "glass-pill inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] transition-opacity disabled:opacity-40",
                includeOs && snapshot.osInfo
                  ? "border-[var(--color-primary)]/50 text-[var(--color-foreground)]"
                  : "text-[var(--color-muted-foreground)] opacity-65",
              )}
              title={snapshot.osInfo ?? undefined}
            >
              <Monitor className="h-3 w-3 shrink-0 text-[var(--color-primary)]" />
              <span className="max-w-[110px] truncate">
                {snapshot.osInfo ?? tf(t, "ai.contextOs", "OS")}
              </span>
            </button>

            <button
              type="button"
              disabled={!snapshot.recentOutput && !snapshot.lastError}
              onClick={() => setIncludeOutput((v) => !v)}
              className={cn(
                "glass-pill inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] transition-opacity disabled:opacity-40",
                includeOutput && (snapshot.recentOutput || snapshot.lastError)
                  ? "border-[var(--color-primary)]/50 text-[var(--color-foreground)]"
                  : "text-[var(--color-muted-foreground)] opacity-65",
              )}
            >
              <Terminal className="h-3 w-3 shrink-0 text-[var(--color-primary)]" />
              <span>{tf(t, "ai.contextRecentOutput", "Recent output")}</span>
            </button>

            <Button
              size="icon-sm"
              variant="ghost"
              className="h-7 w-7"
              title={tf(t, "ai.refreshContext", "Refresh terminal context")}
              onClick={() => setSnapshot(getTerminalContextSnapshot(sessionId))}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Config notice */}
        {!hasConfiguredProfile && (
          <div className="rounded-2xl border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-foreground)]">
            {t("ai.configureInHeader")}
          </div>
        )}

        {/* Quick Ops Prompt Capsules */}
        {!result && !generating && (
          <div className="flex flex-wrap gap-1.5">
            {QUICK_PROMPTS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="glass-pill cursor-pointer rounded-full px-3 py-1 text-[11px] font-medium text-[var(--color-foreground)] transition-colors hover:bg-[var(--glass-pill-hover-bg)]"
                onClick={() => {
                  const text = tf(t, preset.promptKey, preset.fallbackPrompt);
                  setMode(preset.mode);
                  if (preset.mode === "diagnose") setIncludeOutput(true);
                  setPrompt(text);
                  void handleGenerate(text, preset.mode);
                }}
              >
                {tf(t, preset.labelKey, preset.fallbackLabel)}
              </button>
            ))}
          </div>
        )}

        {/* Follow-up conversation header */}
        {conversation.length > 0 && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-muted-foreground)]">
            <span className="truncate">
              {tf(t, "ai.lastPromptLabel", "Last:")}{" "}
              <strong className="font-medium text-[var(--color-foreground)]">
                {lastUserPrompt}
              </strong>
            </span>
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              onClick={handleResetConversation}
            >
              <RotateCcw className="h-3 w-3" />
              {tf(t, "ai.newConversation", "New")}
            </Button>
          </div>
        )}

        {/* Prompt Input */}
        <div className="space-y-2">
          <div className="relative">
            <textarea
              ref={promptRef}
              className="glass-input flex min-h-[72px] w-full resize-none rounded-2xl px-4 py-2.5 pr-24 text-[16px] text-[var(--color-foreground)] placeholder:text-[var(--color-muted-foreground)]/70 outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
              placeholder={
                conversation.length > 0
                  ? tf(
                      t,
                      "ai.followUpPlaceholder",
                      "Refine the result, e.g. 'show only top 5' or 'sort by memory'…",
                    )
                  : mode === "diagnose"
                    ? tf(
                        t,
                        "ai.diagnosePlaceholder",
                        "Describe the error or leave default to diagnose recent terminal output…",
                      )
                    : mode === "runbook"
                      ? tf(
                          t,
                          "ai.runbookPlaceholder",
                          "Describe a multi-step ops task to generate a runbook…",
                        )
                      : t("ai.promptPlaceholder")
              }
              value={prompt}
              disabled={generating}
              onChange={(event) => setPrompt(event.target.value)}
            />
            <div className="absolute right-2 bottom-2 flex items-center gap-1">
              {generating ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-8 px-3 text-xs"
                  onClick={handleStop}
                >
                  <Square className="h-3 w-3 fill-current" />
                  {tf(t, "ai.stopGenerating", "Stop")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-8 px-3 text-xs"
                  disabled={!prompt.trim()}
                  onClick={() => void handleGenerate()}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {conversation.length > 0
                    ? tf(t, "ai.refine", "Refine")
                    : tf(t, "ai.generateShort", "Generate")}
                </Button>
              )}
            </div>
          </div>
        </div>

        {/* Error banner */}
        {error && (
          <div className="rounded-2xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-700 dark:border-red-400/40 dark:bg-red-500/18 dark:text-red-300">
            {error}
          </div>
        )}

        {/* Live Streaming Preview */}
        {generating && (
          <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-3 space-y-2">
            <div className="flex items-center gap-2 text-xs font-medium text-[var(--color-primary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>{t("ai.generating")}</span>
            </div>
            {streamPreview && (
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--color-muted-foreground)]">
                {streamPreview}
              </pre>
            )}
          </div>
        )}

        {/* Structured Result Card */}
        {result && !generating && (
          <div className="space-y-3 rounded-2xl border border-[var(--glass-border-strong)] bg-[var(--glass-input-bg)] p-3.5">
            {result.diagnosis && (
              <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_28%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] p-2.5 text-xs leading-relaxed text-[var(--color-foreground)]">
                <div className="mb-1 flex items-center gap-1.5 font-semibold text-[var(--color-primary)]">
                  <Stethoscope className="h-3.5 w-3.5" />
                  {tf(t, "ai.diagnosisTitle", "Diagnosis")}
                </div>
                <p>{result.diagnosis}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <RiskBadge riskLevel={result.riskLevel} t={t} />
                {result.model && (
                  <span className="text-[11px] text-[var(--color-muted-foreground)]">
                    {result.model}
                  </span>
                )}
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2.5 text-[11px]"
                disabled={!editableCommand.trim()}
                onClick={() => void handleCopy(editableCommand, "main")}
              >
                <Copy className="h-3 w-3" />
                {copiedId === "main" ? t("ai.copied") : t("ai.copy")}
              </Button>
            </div>

            {result.explanation && (
              <p className="text-xs leading-relaxed text-[var(--color-foreground)]">
                {result.explanation}
              </p>
            )}

            {editableCommand && (
              <Textarea
                className="min-h-[68px] resize-y font-mono text-xs leading-relaxed"
                value={editableCommand}
                onChange={(event) => {
                  setEditableCommand(event.target.value);
                  setConfirmDestructiveMain(false);
                }}
              />
            )}

            {(result.warnings.length > 0 || result.riskReasons.length > 0) && (
              <div
                className={cn(
                  "rounded-xl border px-3 py-2 text-[11px] space-y-1",
                  result.riskLevel === "destructive"
                    ? "border-red-500/40 bg-red-500/10 text-red-700 dark:border-red-400/45 dark:bg-red-500/18 dark:text-red-300"
                    : "border-amber-500/40 bg-amber-500/12 text-amber-800 dark:border-amber-400/45 dark:bg-amber-500/18 dark:text-amber-200",
                )}
              >
                {[...result.warnings, ...result.riskReasons].map((item, i) => (
                  <p key={i} className="flex items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{item}</span>
                  </p>
                ))}
              </div>
            )}

            {/* Destructive explicit second-step confirmation banner */}
            {result.riskLevel === "destructive" && confirmDestructiveMain && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/50 bg-red-500/12 px-3 py-2 text-xs text-red-700 dark:border-red-400/50 dark:bg-red-500/20 dark:text-red-200">
                <span className="flex items-center gap-1.5 font-medium">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  {tf(
                    t,
                    "ai.destructiveConfirmPrompt",
                    "High-risk command: confirm direct execution or stage to terminal instead.",
                  )}
                </span>
                <div className="flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2.5 text-xs"
                    onClick={() => setConfirmDestructiveMain(false)}
                  >
                    {t("common.cancel")}
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    className="h-7 px-3 text-xs"
                    disabled={!sessionId}
                    onClick={() =>
                      handleRun(editableCommand, result.riskLevel, undefined, true)
                    }
                  >
                    {tf(t, "ai.confirmRunDestructive", "Confirm run")}
                  </Button>
                </div>
              </div>
            )}

            {/* Primary Action Loop */}
            {editableCommand.trim() && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-[var(--color-muted-foreground)]">
                  {result.riskLevel === "destructive"
                    ? tf(
                        t,
                        "ai.destructiveShortcutHint",
                        "Enter to stage · Direct ⌘+Enter disabled for destructive commands",
                      )
                    : tf(
                        t,
                        "ai.actionShortcutHint",
                        "Enter to stage · ⌘+Enter to run directly",
                      )}
                </span>

                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="default"
                    disabled={!sessionId || !editableCommand.trim()}
                    onClick={() => handleStage(editableCommand, true)}
                  >
                    <CornerDownLeft className="h-3.5 w-3.5" />
                    {tf(t, "ai.stageToTerminal", "Stage to terminal")}
                  </Button>

                  <Button
                    size="sm"
                    variant={
                      result.riskLevel === "destructive"
                        ? "destructive"
                        : "secondary"
                    }
                    disabled={!sessionId || !editableCommand.trim()}
                    onClick={() =>
                      handleRun(editableCommand, result.riskLevel, undefined, true)
                    }
                  >
                    <Play className="h-3.5 w-3.5" />
                    {tf(t, "ai.runDirectly", "Run now")}
                  </Button>
                </div>
              </div>
            )}

            {/* Runbook Steps */}
            {result.steps && result.steps.length > 0 && (
              <div className="space-y-2 border-t border-[var(--glass-border)] pt-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-foreground)]">
                  <ListChecks className="h-3.5 w-3.5 text-[var(--color-primary)]" />
                  {tf(t, "ai.runbookSteps", "Runbook steps")} ({result.steps.length})
                </div>
                <div className="space-y-2">
                  {result.steps.map((step, idx) => renderStepCard(step, idx))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
