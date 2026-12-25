import { useEffect, useState } from "react";

export type ViewportKind = "mobile" | "tablet" | "desktop";

export interface ViewportState {
  viewport: ViewportKind;
  isMobile: boolean;
  isTablet: boolean;
  isDesktop: boolean;
  isCompact: boolean;
}

const MOBILE_QUERY = "(max-width: 699px)";
const COMPACT_QUERY = "(max-width: 475px)";
const DESKTOP_QUERY = "(min-width: 1024px)";

function readViewport(): ViewportState {
  if (typeof window === "undefined" || !window.matchMedia) {
    return {
      viewport: "desktop",
      isMobile: false,
      isTablet: false,
      isDesktop: true,
      isCompact: false,
    };
  }

  const isMobile = window.matchMedia(MOBILE_QUERY).matches;
  const isCompact = window.matchMedia(COMPACT_QUERY).matches;
  const isDesktop = window.matchMedia(DESKTOP_QUERY).matches;
  const viewport: ViewportKind = isMobile
    ? "mobile"
    : isDesktop
      ? "desktop"
      : "tablet";

  return {
    viewport,
    isMobile,
    isTablet: viewport === "tablet",
    isDesktop,
    isCompact,
  };
}

export function useViewport(): ViewportState {
  const [state, setState] = useState<ViewportState>(() => readViewport());

  useEffect(() => {
    const mobileMq = window.matchMedia(MOBILE_QUERY);
    const compactMq = window.matchMedia(COMPACT_QUERY);
    const desktopMq = window.matchMedia(DESKTOP_QUERY);

    const sync = () => setState(readViewport());
    sync();

    mobileMq.addEventListener("change", sync);
    compactMq.addEventListener("change", sync);
    desktopMq.addEventListener("change", sync);

    return () => {
      mobileMq.removeEventListener("change", sync);
      compactMq.removeEventListener("change", sync);
      desktopMq.removeEventListener("change", sync);
    };
  }, []);

  return state;
}
