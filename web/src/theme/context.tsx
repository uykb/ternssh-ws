import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  applyBackgroundImage,
  applyGlassPreset,
  applyGridMargin,
  applyWidgetOpacity,
  BACKGROUND_STORAGE_KEY,
  getStoredBackgroundImage,
  getStoredGlassPreset,
  getStoredGridMargin,
  getStoredWidgetOpacity,
  GLASS_PRESET_DEFAULT,
  GLASS_PRESET_STORAGE_KEY,
  GRID_MARGIN_DEFAULT,
  GRID_MARGIN_STORAGE_KEY,
  WIDGET_OPACITY_DEFAULT,
  WIDGET_OPACITY_STORAGE_KEY,
  type GlassPreset,
} from "./personalization";
import {
  applyTheme,
  DEFAULT_THEME_MODE,
  getStoredThemeMode,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemeMode,
} from "./theme";

interface PersonalizationContextValue {
  mode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  backgroundImage: string | null;
  setBackgroundImage: (image: string | null) => void;
  widgetOpacity: number;
  setWidgetOpacity: (opacity: number) => void;
  gridMargin: number;
  setGridMargin: (margin: number) => void;
  glassPreset: GlassPreset;
  setGlassPreset: (preset: GlassPreset) => void;
  resetPersonalization: () => void;
}

const PersonalizationContext = createContext<PersonalizationContextValue | null>(
  null,
);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => getStoredThemeMode());
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    applyTheme(getStoredThemeMode()),
  );
  const [backgroundImage, setBackgroundImageState] = useState<string | null>(
    () => getStoredBackgroundImage(),
  );
  const [widgetOpacity, setWidgetOpacityState] = useState<number>(() =>
    getStoredWidgetOpacity(),
  );
  const [gridMargin, setGridMarginState] = useState<number>(() =>
    getStoredGridMargin(),
  );
  const [glassPreset, setGlassPresetState] = useState<GlassPreset>(() =>
    getStoredGlassPreset(),
  );

  useEffect(() => {
    applyBackgroundImage(backgroundImage);
  }, [backgroundImage]);

  useEffect(() => {
    applyWidgetOpacity(widgetOpacity);
  }, [widgetOpacity]);

  useEffect(() => {
    applyGridMargin(gridMargin);
  }, [gridMargin]);

  useEffect(() => {
    applyGlassPreset(glassPreset);
  }, [glassPreset]);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    localStorage.setItem(THEME_STORAGE_KEY, next);
    setResolvedTheme(applyTheme(next));
  }, []);

  const setBackgroundImage = useCallback((image: string | null) => {
    setBackgroundImageState(image);
    if (image) {
      localStorage.setItem(BACKGROUND_STORAGE_KEY, image);
    } else {
      localStorage.removeItem(BACKGROUND_STORAGE_KEY);
    }
    applyBackgroundImage(image);
  }, []);

  const setWidgetOpacity = useCallback((opacity: number) => {
    const clamped = applyWidgetOpacity(opacity);
    setWidgetOpacityState(clamped);
    localStorage.setItem(WIDGET_OPACITY_STORAGE_KEY, String(clamped));
  }, []);

  const setGridMargin = useCallback((margin: number) => {
    const clamped = applyGridMargin(margin);
    setGridMarginState(clamped);
    localStorage.setItem(GRID_MARGIN_STORAGE_KEY, String(clamped));
  }, []);

  const setGlassPreset = useCallback((preset: GlassPreset) => {
    const applied = applyGlassPreset(preset);
    setGlassPresetState(applied);
    localStorage.setItem(GLASS_PRESET_STORAGE_KEY, applied);
  }, []);

  const resetPersonalization = useCallback(() => {
    const defaultMode = DEFAULT_THEME_MODE;
    setModeState(defaultMode);
    localStorage.setItem(THEME_STORAGE_KEY, defaultMode);
    const resolved = applyTheme(defaultMode);
    setResolvedTheme(resolved);

    setBackgroundImageState(null);
    localStorage.removeItem(BACKGROUND_STORAGE_KEY);
    applyBackgroundImage(null);

    const opacity = applyWidgetOpacity(WIDGET_OPACITY_DEFAULT);
    setWidgetOpacityState(opacity);
    localStorage.setItem(WIDGET_OPACITY_STORAGE_KEY, String(opacity));

    const margin = applyGridMargin(GRID_MARGIN_DEFAULT);
    setGridMarginState(margin);
    localStorage.setItem(GRID_MARGIN_STORAGE_KEY, String(margin));

    const preset = applyGlassPreset(GLASS_PRESET_DEFAULT);
    setGlassPresetState(preset);
    localStorage.setItem(GLASS_PRESET_STORAGE_KEY, preset);
  }, []);

  useEffect(() => {
    if (mode !== "system") return;

    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      setResolvedTheme(applyTheme("system"));
    };

    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [mode]);

  const value = useMemo(
    () => ({
      mode,
      resolvedTheme,
      setMode,
      backgroundImage,
      setBackgroundImage,
      widgetOpacity,
      setWidgetOpacity,
      gridMargin,
      setGridMargin,
      glassPreset,
      setGlassPreset,
      resetPersonalization,
    }),
    [
      mode,
      resolvedTheme,
      setMode,
      backgroundImage,
      setBackgroundImage,
      widgetOpacity,
      setWidgetOpacity,
      gridMargin,
      setGridMargin,
      glassPreset,
      setGlassPreset,
      resetPersonalization,
    ],
  );

  return (
    <PersonalizationContext.Provider value={value}>
      {children}
    </PersonalizationContext.Provider>
  );
}

function usePersonalizationContext() {
  const context = useContext(PersonalizationContext);
  if (!context) {
    throw new Error("useTheme must be used within ThemeProvider");
  }
  return context;
}

export function useTheme() {
  const { mode, resolvedTheme, setMode } = usePersonalizationContext();
  return { mode, resolvedTheme, setMode };
}

export function usePersonalization() {
  return usePersonalizationContext();
}
