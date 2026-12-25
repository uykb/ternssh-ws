import { useEffect, useState } from "react";
import {
  ArrowDownToLine,
  Layers,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
  Wand2,
} from "lucide-react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassSelect } from "@/components/ui/glass-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/i18n";
import {
  convertDockerRun,
  deployComposeStack,
  fetchComposePresets,
  fetchDockerJobStatus,
  fetchEnvSecretSets,
  runComposeAction,
  type ComposePreset,
  type ComposeStackItem,
  type ComposeTemplate,
  type DetachedJobStatus,
  type EnvSecretSetMeta,
} from "@/lib/docker-api";
import { cn } from "@/lib/utils";

interface DockerComposeTabProps {
  sessionId: string;
  serverId: string | null;
  stacks: ComposeStackItem[];
  loading: boolean;
  onRefresh: () => void;
  onFeedback: (kind: "info" | "error", text: string) => void;
}

export function DockerComposeTab({
  sessionId,
  serverId,
  stacks,
  loading,
  onRefresh,
  onFeedback,
}: DockerComposeTabProps) {
  const t = useT();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<DetachedJobStatus | null>(null);
  const [confirmDownVol, setConfirmDownVol] = useState<ComposeStackItem | null>(
    null,
  );

  // Deploy modal state
  const [deployOpen, setDeployOpen] = useState(false);
  const [presets, setPresets] = useState<ComposePreset[]>([]);
  const [templates, setTemplates] = useState<ComposeTemplate[]>([]);
  const [envSets, setEnvSets] = useState<EnvSecretSetMeta[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const [runCommandInput, setRunCommandInput] = useState("");
  const [convertWarnings, setConvertWarnings] = useState<string[]>([]);
  const [workDir, setWorkDir] = useState("/opt/stacks/my-app");
  const [projectName, setProjectName] = useState("");
  const [composeYaml, setComposeYaml] = useState("");
  const [envSetId, setEnvSetId] = useState("");
  const [deploying, setDeploying] = useState(false);

  useEffect(() => {
    if (!activeJob || activeJob.state !== "running") return;
    const timer = window.setInterval(() => {
      void fetchDockerJobStatus(sessionId, activeJob.jobId)
        .then((next) => {
          setActiveJob(next);
          if (next.state === "done") {
            onFeedback(
              next.exitCode === 0 ? "info" : "error",
              next.exitCode === 0
                ? t("docker.jobDone")
                : t("docker.jobFailed", { code: String(next.exitCode ?? 1) }),
            );
            onRefresh();
          }
        })
        .catch(() => {
          // ignore transient poll errors
        });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [activeJob?.jobId, activeJob?.state, sessionId]);

  const openDeployModal = () => {
    setDeployOpen(true);
    setConvertWarnings([]);
    void fetchComposePresets()
      .then((res) => {
        setPresets(res.presets);
        setTemplates(res.templates);
      })
      .catch((err) =>
        onFeedback("error", err instanceof Error ? err.message : String(err)),
      );
    void fetchEnvSecretSets(serverId)
      .then((res) => setEnvSets(res.items))
      .catch(() => setEnvSets([]));
  };

  const handleSelectPreset = (id: string) => {
    setSelectedPresetId(id);
    const all = [...presets, ...templates];
    const picked = all.find((p) => p.id === id);
    if (!picked) return;
    setComposeYaml(picked.composeYaml);
    const safeName = picked.id.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
    setProjectName(safeName);
    setWorkDir(`/opt/stacks/${safeName}`);
  };

  const handleConvertRun = async () => {
    if (!runCommandInput.trim()) return;
    try {
      const res = await convertDockerRun(runCommandInput);
      setComposeYaml(res.composeYaml);
      setProjectName(res.serviceName);
      setWorkDir(`/opt/stacks/${res.serviceName}`);
      setConvertWarnings(res.warnings);
      onFeedback("info", t("docker.convertSuccess", { name: res.serviceName }));
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleStackAction = async (
    stack: ComposeStackItem,
    action: "up" | "down" | "down_volumes" | "restart" | "pull" | "stop",
    confirmDestructive = false,
  ) => {
    const key = `${stack.name}:${action}`;
    setBusyKey(key);
    try {
      const detached = action === "up" || action === "pull";
      const res = await runComposeAction(sessionId, {
        project: stack.name,
        workDir: stack.workDir ?? undefined,
        action,
        detached,
        confirmDestructive,
      });
      if (res.jobId) {
        setActiveJob({
          jobId: res.jobId,
          state: "running",
          exitCode: null,
          logTail: "",
        });
        onFeedback("info", t("docker.jobStarted", { id: res.jobId }));
      } else {
        onFeedback(
          res.ok ? "info" : "error",
          res.ok
            ? `${stack.name}: ${action}`
            : res.stderr.trim() || `Exit ${res.exitCode}`,
        );
        onRefresh();
      }
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeploySubmit = async () => {
    if (!workDir.trim() || !composeYaml.trim()) return;
    setDeploying(true);
    try {
      const res = await deployComposeStack(sessionId, {
        workDir: workDir.trim(),
        project: projectName.trim() || undefined,
        composeYaml,
        envSecretSetId: envSetId || null,
        start: true,
      });
      setDeployOpen(false);
      if (res.jobId) {
        setActiveJob({
          jobId: res.jobId,
          state: "running",
          exitCode: null,
          logTail: "",
        });
      }
      onFeedback("info", t("docker.deployStarted", { dir: res.workDir }));
      onRefresh();
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    } finally {
      setDeploying(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs text-[var(--color-muted-foreground)]">
          <Layers className="h-3.5 w-3.5" />
          <span>{t("docker.composeCount", { count: stacks.length })}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="secondary" onClick={openDeployModal}>
            <Plus className="h-3.5 w-3.5" />
            <span>{t("docker.deployCompose")}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={loading}
            onClick={onRefresh}
            title={t("common.refresh")}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
        </div>
      </div>

      {activeJob && (
        <div className="border-b border-[var(--color-border)] bg-[var(--color-primary)]/8 px-3 py-2 text-[11px]">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-medium">
              <Badge>
                {activeJob.state === "running"
                  ? t("docker.jobRunning")
                  : activeJob.exitCode === 0
                    ? t("docker.jobDone")
                    : `Exit ${activeJob.exitCode}`}
              </Badge>
              <span className="font-mono text-[10px] text-[var(--color-muted-foreground)]">
                {activeJob.jobId}
              </span>
            </div>
            {activeJob.state !== "running" && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setActiveJob(null)}
              >
                {t("common.close")}
              </Button>
            )}
          </div>
          {activeJob.logTail && (
            <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap rounded-xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-2 font-mono text-[10px]">
              {activeJob.logTail}
            </pre>
          )}
        </div>
      )}

      {stacks.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-[var(--color-muted-foreground)]">
          <p>{t("docker.composeEmpty")}</p>
          <Button size="sm" variant="secondary" onClick={openDeployModal}>
            <Plus className="h-3.5 w-3.5" />
            <span>{t("docker.deployCompose")}</span>
          </Button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2.5">
          {stacks.map((stack) => (
            <div
              key={stack.name}
              className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-xs font-semibold">
                      {stack.name}
                    </span>
                    <Badge>{stack.status || "unknown"}</Badge>
                  </div>
                  {stack.workDir && (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--color-muted-foreground)]">
                      {stack.workDir}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    disabled={busyKey !== null}
                    title="up -d"
                    onClick={() => void handleStackAction(stack, "up")}
                  >
                    <Play className="h-3 w-3" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    disabled={busyKey !== null}
                    title="pull"
                    onClick={() => void handleStackAction(stack, "pull")}
                  >
                    <ArrowDownToLine className="h-3 w-3" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    disabled={busyKey !== null}
                    title="restart"
                    onClick={() => void handleStackAction(stack, "restart")}
                  >
                    <RotateCw className="h-3 w-3" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    disabled={busyKey !== null}
                    title="stop"
                    onClick={() => void handleStackAction(stack, "stop")}
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    disabled={busyKey !== null}
                    title="down -v"
                    onClick={() => setConfirmDownVol(stack)}
                  >
                    <Trash2 className="h-3 w-3 text-[var(--color-destructive)]" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={deployOpen} onOpenChange={setDeployOpen}>
        <div className="max-h-[82vh] space-y-3 overflow-y-auto pr-1">
          <h3 className="text-base font-semibold">{t("docker.deployCompose")}</h3>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">{t("docker.presetLabel")}</label>
            <GlassSelect
              value={selectedPresetId}
              onChange={(e) => handleSelectPreset(e.target.value)}
            >
              <option value="">{t("docker.presetPlaceholder")}</option>
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  [{p.category}] {p.name}
                </option>
              ))}
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  [custom] {tpl.name}
                </option>
              ))}
            </GlassSelect>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t("docker.convertRunLabel")}
            </label>
            <div className="flex gap-2">
              <Input
                value={runCommandInput}
                onChange={(e) => setRunCommandInput(e.target.value)}
                placeholder="docker run -d --name redis -p 6379:6379 redis:7-alpine"
                className="font-mono text-xs"
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => void handleConvertRun()}
              >
                <Wand2 className="h-3.5 w-3.5" />
                <span>{t("docker.convertBtn")}</span>
              </Button>
            </div>
            {convertWarnings.length > 0 && (
              <p className="text-[11px] text-[var(--color-warning)]">
                {convertWarnings.join(" · ")}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-xs font-medium">{t("docker.workDir")}</label>
              <Input
                value={workDir}
                onChange={(e) => setWorkDir(e.target.value)}
                placeholder="/opt/stacks/my-app"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium">
                {t("docker.projectName")}
              </label>
              <Input
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="my-app"
                className="font-mono text-xs"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium">
              {t("docker.envSetOptional")}
            </label>
            <GlassSelect
              value={envSetId}
              onChange={(e) => setEnvSetId(e.target.value)}
            >
              <option value="">{t("docker.envSetNone")}</option>
              {envSets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.keys.length} keys)
                </option>
              ))}
            </GlassSelect>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium">compose.yaml</label>
            <Textarea
              rows={9}
              value={composeYaml}
              onChange={(e) => setComposeYaml(e.target.value)}
              className="font-mono text-[11px]"
              placeholder="services:&#10;  app:&#10;    image: nginx:alpine"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setDeployOpen(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              disabled={deploying || !workDir.trim() || !composeYaml.trim()}
              onClick={() => void handleDeploySubmit()}
            >
              {deploying ? t("docker.deploying") : t("docker.deployAndStart")}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(confirmDownVol)}
        onOpenChange={(open) => {
          if (!open) setConfirmDownVol(null);
        }}
      >
        {confirmDownVol && (
          <div className="space-y-3">
            <h3 className="text-base font-semibold">
              {t("docker.confirmDownVolTitle")}
            </h3>
            <p className="text-xs text-[var(--color-muted-foreground)]">
              {t("docker.confirmDownVolMsg", { name: confirmDownVol.name })}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirmDownVol(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => {
                  const target = confirmDownVol;
                  setConfirmDownVol(null);
                  void handleStackAction(target, "down_volumes", true);
                }}
              >
                down -v
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
