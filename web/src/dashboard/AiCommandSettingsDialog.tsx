import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Edit3,
  Loader2,
  Plus,
  PlugZap,
  Star,
  Trash2,
  XCircle,
} from "lucide-react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassSelect } from "@/components/ui/glass-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import { api } from "@/lib/api";
import {
  AI_PROVIDER_PRESETS,
  DEFAULT_AI_SETTINGS,
  createAiProfile,
  deleteAiProfile,
  dispatchAiSettingsChanged,
  hasLegacyWidgetAiConfig,
  listAiProfiles,
  parseLegacyWidgetAiConfig,
  testAiProfile,
  updateAiProfile,
  type AiProfile,
} from "@/lib/ai-settings";

interface AiCommandSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  legacyConfigJson?: string | null;
  onLegacyMigrated?: () => void;
}

interface EditorState {
  mode: "create" | "edit";
  profileId?: string;
  isLegacyFallback?: boolean;
  name: string;
  provider: string;
  apiBaseUrl: string;
  apiKey: string;
  hasSavedKey: boolean;
  savedKeyMasked: string;
  model: string;
  isDefault: boolean;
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

function createEmptyEditor(makeDefault: boolean): EditorState {
  return {
    mode: "create",
    name: "",
    provider: "openai_compatible",
    apiBaseUrl: DEFAULT_AI_SETTINGS.apiBaseUrl,
    apiKey: "",
    hasSavedKey: false,
    savedKeyMasked: "",
    model: DEFAULT_AI_SETTINGS.model,
    isDefault: makeDefault,
  };
}

function createEditorFromProfile(profile: AiProfile): EditorState {
  return {
    mode: "edit",
    profileId: profile.id,
    isLegacyFallback: profile.isLegacyFallback,
    name: profile.name,
    provider: profile.provider || "openai_compatible",
    apiBaseUrl: profile.apiBaseUrl,
    apiKey: "",
    hasSavedKey: profile.hasApiKey,
    savedKeyMasked: profile.apiKeyMasked,
    model: profile.model,
    isDefault: profile.isDefault,
  };
}

export function AiCommandSettingsDialog({
  open,
  onOpenChange,
  legacyConfigJson,
  onLegacyMigrated,
}: AiCommandSettingsDialogProps) {
  const t = useT();
  const [profiles, setProfiles] = useState<AiProfile[]>([]);
  const [loading, setLoading] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs?: number;
    model?: string;
    message?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let list = await listAiProfiles();

      if (list.length === 0 && hasLegacyWidgetAiConfig(legacyConfigJson)) {
        const legacy = parseLegacyWidgetAiConfig(legacyConfigJson);
        if (legacy.apiKey?.trim()) {
          const migrated = await createAiProfile({
            name: "Default",
            provider: "openai_compatible",
            apiBaseUrl: legacy.apiBaseUrl,
            apiKey: legacy.apiKey,
            model: legacy.model,
            isDefault: true,
          });
          list = [migrated];
          onLegacyMigrated?.();
          dispatchAiSettingsChanged();
        }
      }

      setProfiles(list);
      if (list.length === 0) {
        setEditor(createEmptyEditor(true));
      } else {
        setEditor(null);
      }
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : t("ai.settingsLoadFailed"),
      );
    } finally {
      setLoading(false);
    }
  }, [legacyConfigJson, onLegacyMigrated, t]);

  useEffect(() => {
    if (!open) return;
    setTestResult(null);
    setConfirmDeleteId(null);
    void loadProfiles();
  }, [open, loadProfiles]);

  if (!open) return null;

  const handleClose = () => onOpenChange(false);

  const handleProviderChange = (nextProvider: string) => {
    if (!editor) return;
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === nextProvider);
    const shouldPrefill = editor.mode === "create";
    setEditor({
      ...editor,
      provider: nextProvider,
      apiBaseUrl:
        shouldPrefill && preset ? preset.defaultBaseUrl : editor.apiBaseUrl,
      model: shouldPrefill && preset ? preset.defaultModel : editor.model,
    });
    setTestResult(null);
  };

  const handleSetDefault = async (profile: AiProfile) => {
    if (profile.isLegacyFallback || profile.isDefault) return;
    setError(null);
    try {
      await updateAiProfile(profile.id, { isDefault: true });
      dispatchAiSettingsChanged();
      const refreshed = await listAiProfiles();
      setProfiles(refreshed);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("ai.settingsSaveFailed"),
      );
    }
  };

  const handleDelete = async (profileId: string) => {
    setDeletingId(profileId);
    setError(null);
    try {
      await deleteAiProfile(profileId);
      setConfirmDeleteId(null);
      dispatchAiSettingsChanged();
      const refreshed = await listAiProfiles();
      setProfiles(refreshed);
      if (editor?.profileId === profileId) {
        setEditor(refreshed.length === 0 ? createEmptyEditor(true) : null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("ai.settingsSaveFailed"),
      );
    } finally {
      setDeletingId(null);
    }
  };

  const handleTestConnection = async () => {
    if (!editor) return;
    setTesting(true);
    setTestResult(null);
    setError(null);

    try {
      const res = await testAiProfile({
        profileId:
          editor.mode === "edit" && !editor.apiKey.trim()
            ? editor.profileId
            : undefined,
        apiBaseUrl: editor.apiBaseUrl,
        apiKey: editor.apiKey.trim() || undefined,
        model: editor.model,
      });
      setTestResult({ ok: true, latencyMs: res.latencyMs, model: res.model });
    } catch (err) {
      setTestResult({
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : tf(t, "ai.testConnectionFailed", "Connection test failed"),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editor) return;

    setSaving(true);
    setError(null);

    try {
      const trimmedName = editor.name.trim() || editor.model.trim() || "AI Profile";
      const trimmedBaseUrl = editor.apiBaseUrl.trim();
      const trimmedModel = editor.model.trim();
      const trimmedKey = editor.apiKey.trim();

      if (editor.mode === "create") {
        await createAiProfile({
          name: trimmedName,
          provider: editor.provider,
          apiBaseUrl: trimmedBaseUrl,
          apiKey: trimmedKey,
          model: trimmedModel,
          isDefault: editor.isDefault,
        });
      } else if (editor.isLegacyFallback) {
        if (trimmedKey) {
          // Promote legacy fallback into a first-class multi-model profile
          await createAiProfile({
            name: trimmedName,
            provider: editor.provider,
            apiBaseUrl: trimmedBaseUrl,
            apiKey: trimmedKey,
            model: trimmedModel,
            isDefault: true,
          });
        } else {
          // Preserve existing encrypted legacy API key in user_ai_settings
          await api.updateAiSettings({
            apiBaseUrl: trimmedBaseUrl,
            model: trimmedModel,
          });
        }
      } else if (editor.profileId) {
        await updateAiProfile(editor.profileId, {
          name: trimmedName,
          provider: editor.provider,
          apiBaseUrl: trimmedBaseUrl,
          ...(trimmedKey ? { apiKey: trimmedKey } : {}),
          model: trimmedModel,
          isDefault: editor.isDefault,
        });
      }

      dispatchAiSettingsChanged();
      const refreshed = await listAiProfiles();
      setProfiles(refreshed);
      setEditor(null);
      setTestResult(null);
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : t("ai.settingsSaveFailed"),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onOpenChange={onOpenChange} className="sm:max-w-2xl">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{t("ai.settingsTitle")}</h2>
          <p className="text-[11px] text-[var(--color-muted-foreground)]">
            {t("ai.settingsHint")}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={handleClose}>
          {t("common.close")}
        </Button>
      </div>

      {loading ? (
        <p className="py-6 text-center text-sm text-[var(--color-muted-foreground)]">
          {t("ai.settingsLoading")}
        </p>
      ) : (
        <div className="space-y-4">
          {/* Saved Profiles List */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--color-foreground)]">
                {tf(t, "ai.profilesTitle", "Model profiles")} ({profiles.length})
              </span>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setEditor(createEmptyEditor(profiles.length === 0));
                  setTestResult(null);
                  setError(null);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                {tf(t, "ai.addProfile", "Add profile")}
              </Button>
            </div>

            {profiles.length > 0 && (
              <div className="space-y-2">
                {profiles.map((profile) => {
                  const isEditing = editor?.profileId === profile.id;
                  const isConfirmingDelete = confirmDeleteId === profile.id;

                  return (
                    <div
                      key={profile.id}
                      className={`rounded-2xl border p-3 transition-colors ${
                        isEditing
                          ? "border-[var(--color-primary)]/50 bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)]"
                          : "border-[var(--glass-border)] bg-[var(--glass-input-bg)]"
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-[var(--color-foreground)]">
                              {profile.name}
                            </span>
                            {profile.isDefault && (
                              <Badge className="gap-1 border-[var(--color-primary)]/40 text-[var(--color-primary)]">
                                <Star className="h-2.5 w-2.5 fill-current" />
                                {tf(t, "ai.defaultBadge", "Default")}
                              </Badge>
                            )}
                            <Badge>{profile.model}</Badge>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--color-muted-foreground)]">
                            <span className="truncate">{profile.apiBaseUrl}</span>
                            {profile.hasApiKey && (
                              <span className="font-mono">
                                {profile.apiKeyMasked || "••••••"}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1">
                          {!profile.isDefault && !profile.isLegacyFallback && (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-[11px]"
                              onClick={() => void handleSetDefault(profile)}
                            >
                              <Star className="h-3 w-3" />
                              {tf(t, "ai.setDefault", "Set default")}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-[11px]"
                            onClick={() => {
                              setEditor(createEditorFromProfile(profile));
                              setTestResult(null);
                              setError(null);
                            }}
                          >
                            <Edit3 className="h-3 w-3" />
                            {tf(t, "common.edit", "Edit")}
                          </Button>
                          {!profile.isLegacyFallback &&
                            (isConfirmingDelete ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  className="h-7 px-2 text-[11px]"
                                  disabled={deletingId === profile.id}
                                  onClick={() => void handleDelete(profile.id)}
                                >
                                  {tf(t, "common.delete", "Delete")}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-1.5 text-[11px]"
                                  onClick={() => setConfirmDeleteId(null)}
                                >
                                  {t("common.cancel")}
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="icon-sm"
                                variant="ghost"
                                className="h-7 w-7 text-[var(--color-muted-foreground)] hover:text-[var(--color-destructive)]"
                                aria-label={tf(t, "common.delete", "Delete")}
                                onClick={() => setConfirmDeleteId(profile.id)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Profile Create / Edit Form */}
          {editor && (
            <form
              className="space-y-3.5 rounded-2xl border border-[var(--glass-border-strong)] bg-[var(--glass-input-bg)] p-4"
              onSubmit={(event) => void handleSave(event)}
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[var(--color-foreground)]">
                  {editor.mode === "create"
                    ? tf(t, "ai.newProfileTitle", "New AI profile")
                    : tf(t, "ai.editProfileTitle", "Edit AI profile")}
                </h3>
                {profiles.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      setEditor(null);
                      setTestResult(null);
                    }}
                  >
                    {t("common.cancel")}
                  </Button>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="ai-profile-name">
                    {tf(t, "ai.profileName", "Profile name")}
                  </Label>
                  <Input
                    id="ai-profile-name"
                    placeholder={tf(
                      t,
                      "ai.profileNamePlaceholder",
                      "e.g. OpenAI Fast / DeepSeek",
                    )}
                    value={editor.name}
                    onChange={(event) =>
                      setEditor({ ...editor, name: event.target.value })
                    }
                  />
                </div>

                <div className="grid gap-1.5">
                  <Label htmlFor="ai-profile-provider">
                    {tf(t, "ai.provider", "Provider")}
                  </Label>
                  <GlassSelect
                    id="ai-profile-provider"
                    value={editor.provider}
                    onChange={(event) => handleProviderChange(event.target.value)}
                  >
                    {AI_PROVIDER_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </GlassSelect>
                </div>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="ai-widget-api-base">{t("ai.apiBaseUrl")}</Label>
                <Input
                  id="ai-widget-api-base"
                  placeholder={DEFAULT_AI_SETTINGS.apiBaseUrl}
                  value={editor.apiBaseUrl}
                  onChange={(event) => {
                    setEditor({ ...editor, apiBaseUrl: event.target.value });
                    setTestResult(null);
                  }}
                />
                <p className="text-[11px] text-[var(--color-muted-foreground)]">
                  {t("ai.apiBaseUrlHint")}
                </p>
              </div>

              <div className="grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="ai-widget-api-key">{t("ai.apiKey")}</Label>
                  {editor.hasSavedKey && (
                    <Badge className="font-mono text-[10px] text-[var(--color-muted-foreground)]">
                      {tf(t, "ai.apiKeySaved", "Saved:")}{" "}
                      {editor.savedKeyMasked || "••••••"}
                    </Badge>
                  )}
                </div>
                <Input
                  id="ai-widget-api-key"
                  type="password"
                  autoComplete="off"
                  placeholder={
                    editor.hasSavedKey
                      ? tf(
                          t,
                          "ai.apiKeyKeepPlaceholder",
                          "Leave blank to keep saved API key",
                        )
                      : t("ai.apiKeyPlaceholder")
                  }
                  value={editor.apiKey}
                  onChange={(event) => {
                    setEditor({ ...editor, apiKey: event.target.value });
                    setTestResult(null);
                  }}
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="ai-widget-model">{t("ai.model")}</Label>
                <Input
                  id="ai-widget-model"
                  placeholder={DEFAULT_AI_SETTINGS.model}
                  value={editor.model}
                  onChange={(event) => {
                    setEditor({ ...editor, model: event.target.value });
                    setTestResult(null);
                  }}
                />
                <p className="text-[11px] text-[var(--color-muted-foreground)]">
                  {t("ai.modelHint")}
                </p>
              </div>

              {!editor.isLegacyFallback && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--color-foreground)]">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded accent-[var(--color-primary)]"
                    checked={editor.isDefault}
                    onChange={(event) =>
                      setEditor({ ...editor, isDefault: event.target.checked })
                    }
                  />
                  <span>{tf(t, "ai.setAsDefault", "Set as default profile")}</span>
                </label>
              )}

              {/* Connection test feedback */}
              {testResult && (
                <div
                  className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                    testResult.ok
                      ? "border-[color-mix(in_srgb,var(--color-success)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] text-[var(--color-success)]"
                      : "border-[color-mix(in_srgb,var(--color-destructive)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] text-[var(--color-destructive)]"
                  }`}
                >
                  {testResult.ok ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        {tf(
                          t,
                          "ai.testConnectionSuccess",
                          `Connected to ${testResult.model ?? ""} (${testResult.latencyMs ?? 0}ms)`,
                          {
                            model: testResult.model ?? "",
                            latency: testResult.latencyMs ?? 0,
                          },
                        )}
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle className="h-4 w-4 shrink-0" />
                      <span>{testResult.message}</span>
                    </>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={
                    testing ||
                    saving ||
                    !editor.apiBaseUrl.trim() ||
                    !editor.model.trim() ||
                    (!editor.apiKey.trim() && !editor.hasSavedKey)
                  }
                  onClick={() => void handleTestConnection()}
                >
                  {testing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <PlugZap className="h-3.5 w-3.5" />
                  )}
                  {testing
                    ? tf(t, "ai.testingConnection", "Testing…")
                    : tf(t, "ai.testConnection", "Test connection")}
                </Button>

                <div className="flex items-center gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    disabled={
                      saving ||
                      !editor.apiBaseUrl.trim() ||
                      !editor.model.trim() ||
                      (editor.mode === "create" && !editor.apiKey.trim())
                    }
                  >
                    {saving ? t("common.saving") : t("common.save")}
                  </Button>
                </div>
              </div>
            </form>
          )}

          {error && (
            <p className="rounded-xl border border-[color-mix(in_srgb,var(--color-destructive)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-destructive)_10%,transparent)] px-3 py-2 text-xs text-[var(--color-destructive)]">
              {error}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
