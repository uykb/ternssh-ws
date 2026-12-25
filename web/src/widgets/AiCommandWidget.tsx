import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
} from "lucide-react";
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
  getPrimarySessionForServer,
  isSessionAlive,
  type ServerSession,
} from "@/lib/sessions";
import {
  runTerminalCommand,
  stageTerminalCommand,
} from "@/lib/terminal-bridge";
import {
  getTerminalContextSnapshot,
  type TerminalContextSnapshot,
} from "@/lib/terminal-context-bridge";
import { getTerminalHistory } from "@/lib/terminal-suggestions";
import { cn } from "@/lib/utils";

export interface AiCommandWidgetProps {
  activeServerId: string | null;
  activeSessionId: string | null;
  sessions: Record<string, ServerSession>;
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

function sessionStatusLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  status: ServerSession["status"] | undefined,
): string {
  if (!status) return t("common.idle");
  return t(`session.${status}`);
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
      <Badge className="gap-1 border-[color-mix(in_srgb,var(--color-destructive)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_14%,transparent)] text-[var(--color-destructive)]">
        <ShieldAlert className="h-3 w-3" />
        {tf(t, "ai.riskDestructive", "Destructive")}
      </Badge>
    );
  }

  if (riskLevel === "mutate") {
    return (
      <Badge className="gap-1 border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] text-[var(--color-warning)]">
        <AlertTriangle className="h-3 w-3" />
        {tf(t, "ai.riskMutate", "Mutate")}
      </Badge>
    );
  }

  return (
    <Badge className="gap-1 border-[color-mix(in_srgb,var(--color-success)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_14%,transparent)] text-[var(--color-success)]">
      <ShieldCheck className="h-3 w-3" />
      {tf(t, "ai.riskReadonly", "Read-only")}
    </Badge>
  );
}

const QUICK_PROMPTS: ReadonlyArray<{
  id: string;
  labelKey: string;
  fallbackLabel: string;
  promptKey: string;
  fallbackPrompt: string;
  mode: AiMode;
}> = [
  {
    id: "ports",
    labelKey: "ai.quickPortsLabel",
    fallbackLabel: "Check ports",
    promptKey: "ai.quickPortsPrompt",
    fallbackPrompt: "Show all listening TCP/UDP ports and the processes using them",
    mode: "command",
  },
  {
    id: "disk",
    labelKey: "ai.quickDiskLabel",
    fallbackLabel: "Disk usage",
    promptKey: "ai.quickDiskPrompt",
    fallbackPrompt: "Find the 15 largest files or directories under the current path",
    mode: "command",
  },
  {
    id: "diagnose",
    labelKey: "ai.quickDiagnoseLabel",
    fallbackLabel: "Diagnose error",
    promptKey: "ai.quickDiagnosePrompt",
    fallbackPrompt: "Analyze the recent terminal error and suggest a safe fix",
    mode: "diagnose",
  },
  {
    id: "docker",
    labelKey: "ai.quickDockerPruneLabel",
    fallbackLabel: "Docker prune",
    promptKey: "ai.quickDockerPrunePrompt",
    fallbackPrompt: "List and clean dangling Docker images safely",
    mode: "command",
  },
];

export function AiCommandWidget({
  activeServerId,
  activeSessionId,
  sessions,
}: AiCommandWidgetProps) {
  const { t, locale } = useI18n();
  const [profiles, setProfiles] = useState<AiProfile[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>(
    () => getSelectedAiProfileId() ?? "",
  );
  const [mode, setMode] = useState<AiMode>("command");

  const session =
    activeSessionId && sessions[activeSessionId]?.serverId === activeServerId
      ? sessions[activeSessionId]
      : activeServerId
        ? getPrimarySessionForServer(sessions, activeServerId, activeSessionId)
        : null;
  const alive = session ? isSessionAlive(session.status) : false;

  const [snapshot, setSnapshot] = useState<TerminalContextSnapshot>(() =>
    getTerminalContextSnapshot(session?.sessionId ?? null),
  );
  const [includeCwd, setIncludeCwd] = useState(true);
  const [includeOs, setIncludeOs] = useState(true);
  const [includeOutput, setIncludeOutput] = useState(false);

  const [prompt, setPrompt] = useState("");
  const [conversation, setConversation] = useState<AiConversationTurn[]>([]);
  const [lastUserPrompt, setLastUserPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [streamPreview, setStreamPreview] = useState("");
  const [result, setResult] = useState<AiStructuredCommandResult | null>(null);
  const [editableCommand, setEditableCommand] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<"staged" | "ran" | null>(
    null,
  );
  const [confirmDestructiveMain, setConfirmDestructiveMain] = useState(false);
  const [confirmDestructiveStep, setConfirmDestructiveStep] = useState<
    number | null
  >(null);
  const [completedSteps, setCompletedSteps] = useState<
    Record<number, "staged" | "ran">
  >({});

  const abortRef = useRef<AbortController | null>(null);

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
      .catch(() => setProfiles([]));
  }, []);

  useEffect(() => {
    loadProfiles();
    const sync = () => loadProfiles();
    window.addEventListener(AI_SETTINGS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(AI_SETTINGS_CHANGED_EVENT, sync);
  }, [loadProfiles]);

  useEffect(() => {
    setSnapshot(getTerminalContextSnapshot(session?.sessionId ?? null));
  }, [session?.sessionId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const configured = profiles.some((p) => p.hasApiKey);
  const canSend = Boolean(activeServerId && alive && editableCommand.trim());

  const history = useMemo(
    () => (activeServerId ? getTerminalHistory(activeServerId) : []),
    [activeServerId, result],
  );

  const handleStop = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setGenerating(false);
  }, []);

  const handleReset = useCallback(() => {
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
  }, []);

  const handleGenerate = useCallback(
    async (overridePrompt?: string, overrideMode?: AiMode) => {
      const targetPrompt = (overridePrompt ?? prompt).trim();
      const targetMode = overrideMode ?? mode;

      if (!targetPrompt) {
        setError(t("ai.promptRequired"));
        return;
      }
      if (!configured) {
        setError(t("ai.notConfigured"));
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
      setActionFeedback(null);

      const liveSnapshot = getTerminalContextSnapshot(session?.sessionId ?? null);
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
      configured,
      conversation,
      history,
      includeCwd,
      includeOs,
      includeOutput,
      locale,
      mode,
      prompt,
      selectedProfileId,
      session?.sessionId,
      t,
    ],
  );

  const ensureTerminalReady = useCallback((): ServerSession | null => {
    if (!activeServerId) {
      setError(t("ai.selectServerFirst"));
      return null;
    }
    if (!alive || !session) {
      setError(
        t("ai.terminalNotConnected", {
          status: sessionStatusLabel(t, session?.status),
        }),
      );
      return null;
    }
    return session;
  }, [activeServerId, alive, session, t]);

  const handleStage = useCallback(
    (cmd?: string, stepIndex?: number) => {
      const targetSession = ensureTerminalReady();
      if (!targetSession) return;
      const command = (cmd ?? editableCommand).trim();
      if (!command) {
        setError(t("ai.commandRequired"));
        return;
      }
      const ok = stageTerminalCommand(targetSession.sessionId, command);
      if (!ok) {
        setError(t("ai.sendFailed"));
        return;
      }
      setError(null);
      if (stepIndex !== undefined) {
        setCompletedSteps((prev) => ({ ...prev, [stepIndex]: "staged" }));
      } else {
        setActionFeedback("staged");
        window.setTimeout(() => setActionFeedback(null), 1200);
      }
    },
    [editableCommand, ensureTerminalReady, t],
  );

  const handleRun = useCallback(
    (cmd: string, riskLevel: CommandRiskLevel, stepIndex?: number) => {
      const targetSession = ensureTerminalReady();
      if (!targetSession) return;
      const command = cmd.trim();
      if (!command) {
        setError(t("ai.commandRequired"));
        return;
      }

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

      const ok = runTerminalCommand(targetSession.sessionId, command);
      if (!ok) {
        setError(t("ai.sendFailed"));
        return;
      }
      setError(null);
      if (stepIndex !== undefined) {
        setCompletedSteps((prev) => ({ ...prev, [stepIndex]: "ran" }));
      } else {
        setActionFeedback("ran");
        window.setTimeout(() => setActionFeedback(null), 1200);
      }
    },
    [
      confirmDestructiveMain,
      confirmDestructiveStep,
      ensureTerminalReady,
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

  const handlePromptKeyDown = (
    event: React.KeyboardEvent<HTMLTextAreaElement>,
  ) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (prompt.trim()) {
        void handleGenerate();
      } else if (result && editableCommand.trim()) {
        if (result.riskLevel === "destructive") {
          setConfirmDestructiveMain(true);
        } else {
          handleRun(editableCommand, result.riskLevel);
        }
      }
    }
  };

  const modeOptions = useMemo(
    () => [
      {
        value: "command" as const,
        label: tf(t, "ai.modeCommand", "Command"),
        icon: <Terminal className="h-3 w-3" />,
      },
      {
        value: "diagnose" as const,
        label: tf(t, "ai.modeDiagnose", "Diagnose"),
        icon: <Stethoscope className="h-3 w-3" />,
      },
      {
        value: "runbook" as const,
        label: tf(t, "ai.modeRunbook", "Runbook"),
        icon: <ListChecks className="h-3 w-3" />,
      },
    ],
    [t],
  );

  const renderStepCard = (step: AiRunbookStep, index: number) => {
    const isDestructive = step.riskLevel === "destructive";
    const confirming = confirmDestructiveStep === index;
    const status = completedSteps[index];

    return (
      <div
        key={`${index}-${step.title}`}
        className="widget-no-drag rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-2.5 space-y-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="glass-pill inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold">
              {index + 1}
            </span>
            <span className="truncate text-[11px] font-semibold text-[var(--color-foreground)]">
              {step.title}
            </span>
          </div>
          <div className="flex items-center gap-1">
            {status && (
              <Badge className="gap-0.5 px-1.5 text-[10px] text-[var(--color-success)]">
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

        <pre className="overflow-x-auto rounded-xl border border-[var(--glass-border)] bg-[var(--color-background)]/55 px-2 py-1.5 font-mono text-[11px] text-[var(--color-foreground)]">
          <code>{step.command}</code>
        </pre>

        <div className="flex flex-wrap items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-[11px]"
            onClick={() => void handleCopy(step.command, `step-${index}`)}
          >
            <Copy className="h-3 w-3" />
            {copiedId === `step-${index}` ? t("ai.copied") : t("ai.copy")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="h-6 px-2 text-[11px]"
            disabled={!alive}
            onClick={() => handleStage(step.command, index)}
          >
            <CornerDownLeft className="h-3 w-3" />
            {tf(t, "ai.stageCommand", "Stage")}
          </Button>
          {confirming ? (
            <>
              <Button
                size="sm"
                variant="destructive"
                className="h-6 px-2 text-[11px]"
                disabled={!alive}
                onClick={() => handleRun(step.command, step.riskLevel, index)}
              >
                {tf(t, "ai.confirmRunDestructive", "Confirm")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-1.5 text-[11px]"
                onClick={() => setConfirmDestructiveStep(null)}
              >
                {t("common.cancel")}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant={isDestructive ? "destructive" : "default"}
              className="h-6 px-2 text-[11px]"
              disabled={!alive}
              onClick={() => handleRun(step.command, step.riskLevel, index)}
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
    <div className="flex h-full min-h-0 flex-col gap-2.5 overflow-y-auto p-3">
      {/* Top toolbar: Mode + Profile */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <GlassTabs
          size="sm"
          options={modeOptions}
          value={mode}
          onChange={(nextMode) => {
            setMode(nextMode);
            if (nextMode === "diagnose") setIncludeOutput(true);
          }}
          aria-label={tf(t, "ai.modeLabel", "AI mode")}
        />

        {profiles.length > 0 && (
          <GlassSelect
            size="sm"
            aria-label={tf(t, "ai.selectProfile", "AI profile")}
            value={selectedProfileId}
            onChange={(event) => {
              setSelectedProfileId(event.target.value);
              setSelectedAiProfileId(event.target.value);
            }}
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.model}
              </option>
            ))}
          </GlassSelect>
        )}
      </div>

      {/* Live Context Chips */}
      <div className="widget-no-drag flex shrink-0 flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={!snapshot.cwd}
          onClick={() => setIncludeCwd((v) => !v)}
          className={cn(
            "glass-pill inline-flex h-6 items-center gap-1 rounded-full px-2 text-[10px] transition-opacity disabled:opacity-40",
            includeCwd && snapshot.cwd
              ? "border-[var(--color-primary)]/50 text-[var(--color-foreground)]"
              : "text-[var(--color-muted-foreground)] opacity-65",
          )}
          title={snapshot.cwd ?? undefined}
        >
          <FolderOpen className="h-2.5 w-2.5 text-[var(--color-primary)]" />
          <span className="max-w-[100px] truncate">
            {snapshot.cwd ?? tf(t, "ai.contextCwd", "cwd")}
          </span>
        </button>

        <button
          type="button"
          disabled={!snapshot.osInfo}
          onClick={() => setIncludeOs((v) => !v)}
          className={cn(
            "glass-pill inline-flex h-6 items-center gap-1 rounded-full px-2 text-[10px] transition-opacity disabled:opacity-40",
            includeOs && snapshot.osInfo
              ? "border-[var(--color-primary)]/50 text-[var(--color-foreground)]"
              : "text-[var(--color-muted-foreground)] opacity-65",
          )}
          title={snapshot.osInfo ?? undefined}
        >
          <Monitor className="h-2.5 w-2.5 text-[var(--color-primary)]" />
          <span className="max-w-[90px] truncate">
            {snapshot.osInfo ?? tf(t, "ai.contextOs", "OS")}
          </span>
        </button>

        <button
          type="button"
          disabled={!snapshot.recentOutput && !snapshot.lastError}
          onClick={() => setIncludeOutput((v) => !v)}
          className={cn(
            "glass-pill inline-flex h-6 items-center gap-1 rounded-full px-2 text-[10px] transition-opacity disabled:opacity-40",
            includeOutput && (snapshot.recentOutput || snapshot.lastError)
              ? "border-[var(--color-primary)]/50 text-[var(--color-foreground)]"
              : "text-[var(--color-muted-foreground)] opacity-65",
          )}
        >
          <Terminal className="h-2.5 w-2.5 text-[var(--color-primary)]" />
          <span>{tf(t, "ai.contextRecentOutput", "Output")}</span>
        </button>

        <Button
          size="icon-sm"
          variant="ghost"
          className="h-6 w-6"
          title={tf(t, "ai.refreshContext", "Refresh terminal context")}
          onClick={() =>
            setSnapshot(getTerminalContextSnapshot(session?.sessionId ?? null))
          }
        >
          <RefreshCw className="h-3 w-3" />
        </Button>
      </div>

      {/* Notices */}
      {!configured && (
        <p className="rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_28%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] px-2.5 py-1.5 text-[11px] text-[var(--color-foreground)]">
          {t("ai.configureInHeader")}
        </p>
      )}

      {!activeServerId && (
        <p className="text-xs text-[var(--color-muted-foreground)]">
          {t("ai.noServer")}
        </p>
      )}

      {activeServerId && !alive && (
        <p className="flex items-center gap-1.5 text-xs text-[var(--color-muted-foreground)]">
          <Terminal className="h-3.5 w-3.5 shrink-0" />
          {t("ai.terminalStatus", {
            status: sessionStatusLabel(t, session?.status),
          })}
        </p>
      )}

      {error && (
        <p className="rounded-xl border border-[color-mix(in_srgb,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-2.5 py-1.5 text-[11px] text-[var(--color-destructive)]">
          {error}
        </p>
      )}

      {/* Quick Ops Prompt Capsules */}
      {!result && !generating && (
        <div className="widget-no-drag flex shrink-0 flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="glass-pill cursor-pointer rounded-full px-2.5 py-1 text-[11px] text-[var(--color-foreground)] hover:bg-[var(--glass-pill-hover-bg)]"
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

      {/* Active conversation follow-up header */}
      {conversation.length > 0 && (
        <div className="widget-no-drag flex shrink-0 items-center justify-between gap-2 text-[11px] text-[var(--color-muted-foreground)]">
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
            onClick={handleReset}
          >
            <RotateCcw className="h-3 w-3" />
            {tf(t, "ai.newConversation", "New")}
          </Button>
        </div>
      )}

      {/* Prompt Input + Generate/Stop */}
      <div className="shrink-0 space-y-2">
        <Textarea
          id="ai-prompt"
          className="widget-no-drag min-h-[68px] resize-y text-xs"
          placeholder={
            conversation.length > 0
              ? tf(
                  t,
                  "ai.followUpPlaceholder",
                  "Refine the result, e.g. 'show only top 5'…",
                )
              : mode === "diagnose"
                ? tf(
                    t,
                    "ai.diagnosePlaceholder",
                    "Describe the error or diagnose recent terminal output…",
                  )
                : mode === "runbook"
                  ? tf(
                      t,
                      "ai.runbookPlaceholder",
                      "Describe a multi-step task to generate a runbook…",
                    )
                  : t("ai.promptPlaceholder")
          }
          value={prompt}
          disabled={generating}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={handlePromptKeyDown}
        />

        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] text-[var(--color-muted-foreground)]">
            {t("ai.promptShortcut")}
          </span>
          {generating ? (
            <Button
              size="sm"
              variant="destructive"
              className="widget-no-drag h-8 text-xs"
              onClick={handleStop}
            >
              <Square className="h-3 w-3 fill-current" />
              {tf(t, "ai.stopGenerating", "Stop")}
            </Button>
          ) : (
            <Button
              size="sm"
              className="widget-no-drag h-8 text-xs"
              disabled={!prompt.trim()}
              onClick={() => void handleGenerate()}
            >
              <Sparkles className="h-3.5 w-3.5" />
              {conversation.length > 0
                ? tf(t, "ai.refine", "Refine")
                : t("ai.generate")}
            </Button>
          )}
        </div>
      </div>

      {/* Streaming live preview */}
      {generating && (
        <div className="shrink-0 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-2.5 space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--color-primary)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span>{t("ai.generating")}</span>
          </div>
          {streamPreview && (
            <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-[var(--color-muted-foreground)]">
              {streamPreview}
            </pre>
          )}
        </div>
      )}

      {/* Structured result card */}
      {result && !generating && (
        <div className="widget-no-drag flex flex-col gap-2.5 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-3">
          {result.diagnosis && (
            <div className="rounded-xl border border-[color-mix(in_srgb,var(--color-primary)_25%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] p-2 text-[11px] leading-relaxed text-[var(--color-foreground)]">
              <div className="mb-0.5 flex items-center gap-1 font-semibold text-[var(--color-primary)]">
                <Stethoscope className="h-3 w-3" />
                {tf(t, "ai.diagnosisTitle", "Diagnosis")}
              </div>
              <p>{result.diagnosis}</p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <RiskBadge riskLevel={result.riskLevel} t={t} />
            <Button
              size="sm"
              variant="ghost"
              className="h-6 px-2 text-[11px]"
              disabled={!editableCommand.trim()}
              onClick={() => void handleCopy(editableCommand, "main")}
            >
              <Copy className="h-3 w-3" />
              {copiedId === "main" ? t("ai.copied") : t("ai.copy")}
            </Button>
          </div>

          {result.explanation && (
            <p className="text-[11px] leading-relaxed text-[var(--color-foreground)]">
              {result.explanation}
            </p>
          )}

          <Textarea
            id="ai-command"
            className="min-h-[64px] resize-y font-mono text-xs"
            placeholder={t("ai.commandPlaceholder")}
            value={editableCommand}
            onChange={(event) => {
              setEditableCommand(event.target.value);
              setConfirmDestructiveMain(false);
              setActionFeedback(null);
            }}
          />

          {(result.warnings.length > 0 || result.riskReasons.length > 0) && (
            <div
              className={cn(
                "rounded-xl border px-2.5 py-1.5 text-[11px] space-y-0.5",
                result.riskLevel === "destructive"
                  ? "border-[color-mix(in_srgb,var(--color-destructive)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] text-[var(--color-destructive)]"
                  : "border-[color-mix(in_srgb,var(--color-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_10%,transparent)] text-[var(--color-warning)]",
              )}
            >
              {[...result.warnings, ...result.riskReasons].map((item, i) => (
                <p key={i} className="flex items-start gap-1">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{item}</span>
                </p>
              ))}
            </div>
          )}

          {result.riskLevel === "destructive" && confirmDestructiveMain && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-destructive)]/45 bg-[color-mix(in_srgb,var(--color-destructive)_14%,transparent)] px-2.5 py-2 text-[11px] text-[var(--color-destructive)]">
              <span className="font-medium">
                {tf(
                  t,
                  "ai.destructiveConfirmPrompt",
                  "High-risk command: confirm execution?",
                )}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setConfirmDestructiveMain(false)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-6 px-2.5 text-[11px]"
                  disabled={!canSend}
                  onClick={() => handleRun(editableCommand, result.riskLevel)}
                >
                  {tf(t, "ai.confirmRunDestructive", "Confirm run")}
                </Button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-1.5">
            <Button
              size="sm"
              variant="default"
              className={cn(
                "h-8 flex-1 text-xs",
                actionFeedback === "staged" &&
                  "ring-1 ring-[var(--color-primary)]",
              )}
              disabled={!canSend}
              onClick={() => handleStage()}
            >
              <CornerDownLeft className="h-3.5 w-3.5" />
              {actionFeedback === "staged"
                ? tf(t, "ai.stepStaged", "Staged")
                : tf(t, "ai.stageToTerminal", "Stage to terminal")}
            </Button>

            <Button
              size="sm"
              variant={
                result.riskLevel === "destructive" ? "destructive" : "secondary"
              }
              className={cn(
                "h-8 text-xs",
                actionFeedback === "ran" &&
                  "ring-1 ring-[var(--color-primary)]",
              )}
              disabled={!canSend}
              onClick={() => handleRun(editableCommand, result.riskLevel)}
            >
              <Play className="h-3.5 w-3.5" />
              {actionFeedback === "ran"
                ? tf(t, "ai.stepRan", "Ran")
                : tf(t, "ai.runDirectly", "Run")}
            </Button>
          </div>

          {result.steps && result.steps.length > 0 && (
            <div className="space-y-2 border-t border-[var(--glass-border)] pt-2">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-[var(--color-foreground)]">
                <ListChecks className="h-3.5 w-3.5 text-[var(--color-primary)]" />
                {tf(t, "ai.runbookSteps", "Runbook steps")} ({result.steps.length})
              </div>
              {result.steps.map((step, idx) => renderStepCard(step, idx))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
