import { useEffect, useState } from "react";
import { KeyRound, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/i18n";
import {
  createEnvSecretSet,
  deleteEnvSecretSet,
  fetchEnvSecretSets,
  type EnvSecretSetMeta,
} from "@/lib/docker-api";

interface DockerEnvVaultTabProps {
  serverId: string | null;
  onFeedback: (kind: "info" | "error", text: string) => void;
}

function parseEnvLines(raw: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) {
      throw new Error(`Invalid line (expected KEY=VALUE): ${trimmed}`);
    }
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    entries[key] = val;
  }
  return entries;
}

export function DockerEnvVaultTab({
  serverId,
  onFeedback,
}: DockerEnvVaultTabProps) {
  const t = useT();
  const [encryptionEnabled, setEncryptionEnabled] = useState(true);
  const [items, setItems] = useState<EnvSecretSetMeta[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [envText, setEnvText] = useState("");
  const [saving, setSaving] = useState(false);

  const load = () => {
    void fetchEnvSecretSets(serverId)
      .then((res) => {
        setEncryptionEnabled(res.encryptionEnabled);
        setItems(res.items);
      })
      .catch((err) =>
        onFeedback("error", err instanceof Error ? err.message : String(err)),
      );
  };

  useEffect(() => {
    load();
  }, [serverId]);

  const handleCreate = async () => {
    if (!name.trim() || !envText.trim()) return;
    setSaving(true);
    try {
      const entries = parseEnvLines(envText);
      if (Object.keys(entries).length === 0) {
        throw new Error(t("docker.envEmptyError"));
      }
      await createEnvSecretSet({
        name: name.trim(),
        description: description.trim(),
        serverId,
        entries,
      });
      setCreateOpen(false);
      setName("");
      setDescription("");
      setEnvText("");
      onFeedback("info", t("docker.envSaved"));
      load();
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteEnvSecretSet(id);
      onFeedback("info", t("docker.envDeleted"));
      load();
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2">
        <div className="flex items-center gap-1.5 text-xs text-[var(--color-muted-foreground)]">
          <KeyRound className="h-3.5 w-3.5" />
          <span>{t("docker.envVaultDesc")}</span>
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={!encryptionEnabled}
          onClick={() => setCreateOpen(true)}
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{t("common.add")}</span>
        </Button>
      </div>

      {!encryptionEnabled && (
        <div className="m-2.5 flex items-start gap-2 rounded-2xl border border-[var(--color-warning)]/40 bg-[var(--color-warning)]/12 p-2.5 text-[11px]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
          <span>{t("docker.envMasterKeyRequired")}</span>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2.5">
        {items.length === 0 ? (
          <div className="flex h-full items-center justify-center p-4 text-xs text-[var(--color-muted-foreground)]">
            {t("docker.envEmpty")}
          </div>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold">{item.name}</div>
                  {item.description && (
                    <div className="mt-0.5 text-[11px] text-[var(--color-muted-foreground)]">
                      {item.description}
                    </div>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {item.keys.map((k) => (
                      <Badge key={k} className="font-mono text-[10px]">
                        {k}=***
                      </Badge>
                    ))}
                  </div>
                </div>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title={t("common.delete")}
                  onClick={() => void handleDelete(item.id)}
                >
                  <Trash2 className="h-3.5 w-3.5 text-[var(--color-destructive)]" />
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      <Modal open={createOpen} onOpenChange={setCreateOpen}>
        <div className="space-y-3">
          <h3 className="text-base font-semibold">{t("docker.envCreateTitle")}</h3>
          <div className="space-y-1">
            <label className="text-xs font-medium">{t("common.name")}</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="prod-postgres"
              className="text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">
              {t("docker.envDescription")}
            </label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="text-xs"
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">KEY=VALUE</label>
            <Textarea
              rows={6}
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              placeholder={"POSTGRES_USER=app\nPOSTGRES_PASSWORD=supersecret"}
              className="font-mono text-xs"
            />
            <p className="text-[10px] text-[var(--color-muted-foreground)]">
              {t("docker.envWriteOnlyHint")}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              disabled={saving || !name.trim() || !envText.trim()}
              onClick={() => void handleCreate()}
            >
              {t("common.save")}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
