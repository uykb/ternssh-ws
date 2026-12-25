import { useEffect, useRef, useState } from "react";

export interface SpringConfig {
  omega: number;
  zeta: number;
}

export interface SpringState {
  value: number;
  velocity: number;
}

export const SPRING_PRESETS = {
  press: { omega: 16, zeta: 0.6 },
  hoverX: { omega: 17, zeta: 0.42 },
  hoverY: { omega: 12, zeta: 0.34 },
  dropletOut: { omega: 5, zeta: 0.72 },
  dropletIn: { omega: 13, zeta: 0.7 },
  budBody: { omega: 9, zeta: 0.6 },
  budOut: { omega: 10.8, zeta: 0.75 },
  budIn: { omega: 31.46, zeta: 1 },
  slide: { omega: 14, zeta: 0.75 },
  drag: { omega: 40, zeta: 0.999 },
  switchThumb: { omega: 18, zeta: 0.72 },
} as const satisfies Record<string, SpringConfig>;

export const SHEET_SPRING = {
  response: 0.34,
  dampingRatio: 1,
  momentumDampingRatio: 0.88,
  projectionRate: 0.99,
  minFlingVelocity: 0.5,
  rubberBand: 1.9,
  rubberBandDimension: 24,
  touchSlop: 8,
  mouseSlop: 4,
} as const;

const SETTLE_POSITION = 5e-4;
const SETTLE_VELOCITY = 0.005;

/**
 * Exact analytical damped harmonic oscillator matching LiquidGlass's spring solver.
 */
export function stepSpring(
  state: SpringState,
  target: number,
  config: SpringConfig,
  dt: number,
): SpringState {
  const { omega, zeta } = config;
  const x0 = state.value - target;
  const v0 = state.velocity;

  let nextX: number;
  let nextV: number;

  if (zeta > 0.9995) {
    // Critically damped / overdamped closed-form exponential solution
    const exp = Math.exp(-omega * dt);
    const c = v0 + omega * x0;
    nextX = (x0 + c * dt) * exp;
    nextV = (v0 - c * omega * dt) * exp;
  } else {
    // Underdamped harmonic oscillation
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega * dt);
    const cos = Math.cos(omegaD * dt);
    const sin = Math.sin(omegaD * dt);
    const coeff = (v0 + zeta * omega * x0) / omegaD;
    nextX = decay * (x0 * cos + coeff * sin);
    nextV =
      decay *
      ((v0) * cos - ((zeta * omega * v0 + omega * omega * x0) / omegaD) * sin);
  }

  const value = target + nextX;
  const velocity = nextV;

  if (
    Math.abs(value - target) < SETTLE_POSITION &&
    Math.abs(velocity) < SETTLE_VELOCITY
  ) {
    return { value: target, velocity: 0 };
  }

  return { value, velocity };
}

/**
 * iOS-style rubber-band resistance for overscroll/sheet drag past a boundary.
 */
export function applyRubberBand(
  delta: number,
  dimension: number,
  factor = SHEET_SPRING.rubberBand,
): number {
  if (dimension <= 0) return 0;
  const abs = Math.abs(delta);
  const damped = (abs * dimension * factor) / (dimension + abs * factor);
  return delta < 0 ? -damped : damped;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useSpringValue(
  target: number,
  config: SpringConfig,
  immediate = false,
): number {
  const [value, setValue] = useState(target);
  const stateRef = useRef<SpringState>({ value: target, velocity: 0 });
  const targetRef = useRef(target);
  const configRef = useRef(config);
  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number | null>(null);

  targetRef.current = target;
  configRef.current = config;

  useEffect(() => {
    if (immediate || prefersReducedMotion()) {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTimeRef.current = null;
      stateRef.current = { value: target, velocity: 0 };
      setValue(target);
      return;
    }

    if (
      Math.abs(stateRef.current.value - target) < SETTLE_POSITION &&
      Math.abs(stateRef.current.velocity) < SETTLE_VELOCITY
    ) {
      stateRef.current = { value: target, velocity: 0 };
      setValue(target);
      return;
    }

    if (rafRef.current !== null) return;

    const tick = (now: number) => {
      const prev = lastTimeRef.current ?? now;
      lastTimeRef.current = now;
      const dt = Math.min(0.05, Math.max(0.001, (now - prev) / 1000));

      const next = stepSpring(
        stateRef.current,
        targetRef.current,
        configRef.current,
        dt,
      );
      stateRef.current = next;
      setValue(next.value);

      if (
        next.value === targetRef.current &&
        next.velocity === 0
      ) {
        rafRef.current = null;
        lastTimeRef.current = null;
        return;
      }

      rafRef.current = requestAnimationFrame(tick);
    };

    lastTimeRef.current = performance.now();
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastTimeRef.current = null;
    };
  }, [target, immediate]);

  return value;
}
