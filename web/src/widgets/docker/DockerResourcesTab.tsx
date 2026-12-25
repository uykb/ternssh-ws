import { useState } from "react";
import { Download, HardDrive, Package, RefreshCw, Trash2 } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/i18n";
import {
  runImageAction,
  runVolumeRm,
  type DockerImageItem,
  type DockerVolumeItem,
} from "@/lib/docker-api";
import { cn } from "@/lib/utils";

interface DockerResourcesTabProps {
  sessionId: string;
  images: DockerImageItem[];
  volumes: DockerVolumeItem[];
  loading: boolean;
  onRefresh: () => void;
  onFeedback: (kind: "info" | "error", text: string) => void;
}

export function DockerResourcesTab({
  sessionId,
  images,
  volumes,
  loading,
  onRefresh,
  onFeedback,
}: DockerResourcesTabProps) {
  const t = useT();
  const [pullRef, setPullRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<
    | { kind: "image"; id: string; label: string }
    | { kind: "volume"; id: string; label: string }
    | null
  >(null);

  const handlePull = async () => {
    const image = pullRef.trim();
    if (!image) return;
    setBusy(true);
    try {
      const res = await runImageAction(sessionId, image, "pull");
      setPullRef("");
      onFeedback(
        "info",
        res.jobId
          ? t("docker.jobStarted", { id: res.jobId })
          : t("docker.pullStarted", { image }),
      );
      window.setTimeout(onRefresh, 2000);
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmTarget) return;
    const target = confirmTarget;
    setConfirmTarget(null);
    setBusy(true);
    try {
      const res =
        target.kind === "image"
          ? await runImageAction(sessionId, target.id, "rm", true)
          : await runVolumeRm(sessionId, target.id, true);
      onFeedback(
        res.ok ? "info" : "error",
        res.ok
          ? `${t("common.delete")}: ${target.label}`
          : res.stderr.trim() || `Exit ${res.exitCode}`,
      );
      onRefresh();
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 border-b border-[var(--color-border)] px-3 py-2">
        <Input
          value={pullRef}
          onChange={(e) => setPullRef(e.target.value)}
          placeholder="nginx:alpine"
          className="h-8 font-mono text-xs"
        />
        <Button
          size="sm"
          variant="secondary"
          disabled={busy || !pullRef.trim()}
          onClick={() => void handlePull()}
        >
          <Download className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{t("docker.pullImage")}</span>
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

      <div className="min-h-0 flex-1 space-y-4 overflow-auto p-3 text-xs">
        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--color-foreground)]">
            <Package className="h-3.5 w-3.5" />
            <span>
              {t("docker.imagesTitle")} ({images.length})
            </span>
          </div>
          {images.length === 0 ? (
            <p className="text-[11px] text-[var(--color-muted-foreground)]">
              {t("docker.imagesEmpty")}
            </p>
          ) : (
            <div className="space-y-1">
              {images.map((img) => {
                const ref =
                  img.repository !== "<none>" && img.tag !== "<none>"
                    ? `${img.repository}:${img.tag}`
                    : img.id;
                return (
                  <div
                    key={`${img.id}-${img.tag}`}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[11px] font-medium">
                        {ref}
                      </div>
                      <div className="text-[10px] text-[var(--color-muted-foreground)]">
                        {img.size} · {img.createdSince}
                      </div>
                    </div>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      disabled={busy}
                      title={t("common.delete")}
                      onClick={() =>
                        setConfirmTarget({ kind: "image", id: img.id, label: ref })
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5 text-[var(--color-destructive)]" />
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="space-y-1.5">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--color-foreground)]">
            <HardDrive className="h-3.5 w-3.5" />
            <span>
              {t("docker.volumesTitle")} ({volumes.length})
            </span>
          </div>
          {volumes.length === 0 ? (
            <p className="text-[11px] text-[var(--color-muted-foreground)]">
              {t("docker.volumesEmpty")}
            </p>
          ) : (
            <div className="space-y-1">
              {volumes.map((vol) => (
                <div
                  key={vol.name}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono text-[11px] font-medium">
                      {vol.name}
                    </div>
                    <div className="truncate text-[10px] text-[var(--color-muted-foreground)]">
                      {vol.driver} · {vol.scope}
                    </div>
                  </div>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    disabled={busy}
                    title={t("common.delete")}
                    onClick={() =>
                      setConfirmTarget({
                        kind: "volume",
                        id: vol.name,
                        label: vol.name,
                      })
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5 text-[var(--color-destructive)]" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <Modal
        open={Boolean(confirmTarget)}
        onOpenChange={(open) => {
          if (!open) setConfirmTarget(null);
        }}
      >
        {confirmTarget && (
          <div className="space-y-3">
            <h3 className="text-base font-semibold">
              {t("docker.confirmResourceDeleteTitle")}
            </h3>
            <p className="text-xs text-[var(--color-muted-foreground)]">
              {confirmTarget.label}
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirmTarget(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                onClick={() => void handleConfirmDelete()}
              >
                {t("common.delete")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
