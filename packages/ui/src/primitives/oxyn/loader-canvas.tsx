// Adapted from lokidotdev/oxyn-frontend (MIT) with Pluma Health theme-token & performance-mode support.

import { useEffect, useRef, useState } from "react";
import type { CSSProperties, HTMLAttributes } from "react";
import { resolveCssColor } from "./color";
import {
  BLEND_SETTLE,
  SETTLE,
  START_SETTLE,
  STOP_SETTLE,
  glide,
  snap,
  stepGlide,
  frameDeltaSeconds,
} from "./glide";
import type { Glide } from "./glide";

/** The glided value of every target, plus the canvas `size` and the pause `rate` (0 paused, 1 running). */
export type Values<K extends string> = Record<K | "size" | "rate", number>;

/** What a scene sees each frame. `layers` holds every shape on screen; more than one while a change cross-fades. */
export interface Frame<S, K extends string, L> {
  settings: S;
  v: Values<K>;
  layers: { shape: L; fade: number }[];
  size: number;
  /** The viewer asked for reduced motion or Performance Mode is active. */
  reduced: boolean;
}

export interface Scene<S, K extends string, L> {
  /** Moves the scene's own clock on by `dt` seconds. Scale by `v.rate` so pausing coasts to a stop. */
  advance?(dt: number, frame: Frame<S, K, L>): void;
  /** Paints one frame onto a cleared canvas, already scaled to `size` px. */
  draw(ctx: CanvasRenderingContext2D, frame: Frame<S, K, L>): void;
}

export interface LoaderCanvasSettings {
  size: number;
  paused: boolean;
  color: string;
}

export interface LoaderCanvasProps<
  S extends LoaderCanvasSettings,
  K extends string,
  L,
> extends Omit<HTMLAttributes<HTMLSpanElement>, "color"> {
  /** The latest props. Read by `targets` and `shape` on every render, and by the scene every frame. */
  settings: S;
  /** Every number the scene reads, as the latest settings want it. Each glides to its new value. */
  targets: (s: NoInfer<S>) => Record<K, number>;
  /** Geometry rebuilt when its key changes; cross-fades cleanly between densities. */
  shape?: {
    key: (s: NoInfer<S>) => string;
    build: (s: NoInfer<S>) => L;
    morph?: (from: L, to: L, fade: number) => void;
    settle?: number;
  };
  /** Seconds (roughly) each target takes to glide to a new value, by key. Unlisted keys take `SETTLE`. */
  settle?: Partial<Record<NoInfer<K> | "size", number>>;
  /** Seconds (roughly) pausing takes to coast to a stop, and resuming to get back up to speed. */
  pause?: { stop: number; start: number };
  /** Called once on mount; the returned scene keeps its own clock between frames. */
  scene: () => Scene<NoInfer<S>, K, L>;
  /** Accessible name when `decorative` is false. */
  label: string;
  /** When true, hides the indicator from assistive tech (use inside an already-labeled status/output/button). */
  decorative?: boolean | undefined;
}

/**
 * A square Canvas 2D host that runs an oxyn motion scene:
 * props glide smoothly, pausing coasts to a stop, CSS tokens & `.dark` theme switches glide automatically,
 * `.performance-mode` and `prefers-reduced-motion` hold still, and off-screen or hidden-tab loops sleep.
 */
export function LoaderCanvas<S extends LoaderCanvasSettings, K extends string, L>({
  settings,
  targets,
  shape,
  settle,
  pause,
  scene,
  label,
  decorative = false,
  className,
  style,
  ...rest
}: LoaderCanvasProps<S, K, L>) {
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [initialSize] = useState(settings.size);
  const latest = useRef({ settings, targets, shape, settle, pause, scene });
  const wakeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    latest.current = { settings, targets, shape, settle, pause, scene };
    wakeRef.current?.();
  });

  useEffect(() => {
    const wrapper = wrapperRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!wrapper || !canvas || !ctx) return undefined;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const reduceMotion =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    const isReduced = () =>
      Boolean(reduceMotion?.matches) ||
      document.documentElement.classList.contains("performance-mode");

    const { settings: first, shape: initialShape, scene: makeScene } = latest.current;
    const sceneNow = makeScene();
    const glides: Record<string, Glide> = {};
    let shapes = initialShape
      ? [{ key: initialShape.key(first), shape: initialShape.build(first), fade: glide(1) }]
      : [];

    const targetsNow = (): Values<K> => {
      const { settings: s, targets: readTargets } = latest.current;
      const resolvedColor = resolveCssColor(wrapper, s.color);
      const resolvedSettings = resolvedColor === s.color ? s : { ...s, color: resolvedColor };
      return {
        ...readTargets(resolvedSettings),
        size: s.size,
        rate: s.paused ? 0 : 1,
      };
    };

    const v: Values<K> = targetsNow();
    const frameInfo: Frame<S, K, L> = {
      settings: first,
      v,
      layers: [],
      size: Math.max(1, first.size),
      reduced: isReduced(),
    };
    let shownSize = -1;
    let frame = 0;
    let last: number | null = null;
    let onScreen = typeof IntersectionObserver === "undefined";
    const visible = () => onScreen && document.visibilityState === "visible";

    for (const [k, value] of Object.entries(v)) {
      glides[k] = glide(value);
    }
    const glideKeys = Object.keys(glides);
    const glideList: Glide[] = [];
    for (const k of glideKeys) {
      const g = glides[k];
      if (g) glideList.push(g);
    }

    const layers: { shape: L; fade: number }[] = [];
    frameInfo.layers = layers;

    const read = () => {
      const targetValues: Record<string, number> = v;
      for (let i = 0; i < glideKeys.length; i++) {
        const key = glideKeys[i];
        const g = glideList[i];
        if (key !== undefined && g !== undefined) targetValues[key] = g.value;
      }
      frameInfo.settings = latest.current.settings;
      layers.length = shapes.length;
      for (let i = 0; i < shapes.length; i++) {
        const currentShape = shapes[i];
        if (!currentShape) continue;
        let layer = layers[i];
        if (!layer) {
          layer = { shape: currentShape.shape, fade: 0 };
          layers[i] = layer;
        }
        layer.shape = currentShape.shape;
        layer.fade = currentShape.fade.value;
      }
      frameInfo.size = Math.max(1, v.size);
      frameInfo.reduced = isReduced();
    };

    const sync = () => {
      const { settings: s, shape: shapeOf } = latest.current;
      for (const [k, value] of Object.entries(targetsNow())) {
        const g = glides[k];
        if (g) g.target = value;
      }
      if (shapeOf) {
        const key = shapeOf.key(s);
        const prev = shapes[shapes.length - 1];
        if (!prev || key !== prev.key) {
          for (const existing of shapes) existing.fade.target = 0;
          const fade = glide(0);
          fade.target = 1;
          const next = { key, shape: shapeOf.build(s), fade };
          if (prev) shapeOf.morph?.(prev.shape, next.shape, prev.fade.value);
          shapes.push(next);
        }
      }
      if (isReduced()) {
        const rateGlide = glides.rate;
        if (rateGlide) rateGlide.target = 0;
        for (const g of glideList) snap(g);
        for (const entry of shapes) snap(entry.fade);
      }
    };

    const draw = () => {
      read();
      const size = frameInfo.size;
      if (size !== shownSize) {
        shownSize = size;
        wrapper.style.width = wrapper.style.height = `${size}px`;
        canvas.style.width = canvas.style.height = `${size}px`;
        const px = Math.round(size * dpr);
        if (canvas.width !== px || canvas.height !== px) {
          canvas.width = canvas.height = px;
        }
      }
      ctx.setTransform(canvas.width / size, 0, 0, canvas.width / size, 0, 0);
      ctx.clearRect(0, 0, size, size);
      sceneNow.draw(ctx, frameInfo);
      ctx.globalAlpha = 1;
    };

    const tick = (now: number) => {
      const dt = frameDeltaSeconds(last, now);
      last = now;
      let moving = false;
      const times: Partial<Record<string, number>> = latest.current.settle ?? {};
      const pauseTimes = latest.current.pause;
      for (let i = 0; i < glideKeys.length; i++) {
        const k = glideKeys[i];
        const g = glideList[i];
        if (k === undefined || g === undefined) continue;
        const time =
          k === "rate"
            ? g.target > 0
              ? (pauseTimes?.start ?? START_SETTLE)
              : (pauseTimes?.stop ?? STOP_SETTLE)
            : (times[k] ?? SETTLE);
        if (stepGlide(g, dt, time)) moving = true;
      }
      const shapeSettle = latest.current.shape?.settle ?? BLEND_SETTLE;
      let gone = false;
      for (const entry of shapes) {
        if (stepGlide(entry.fade, dt, shapeSettle)) moving = true;
        if (entry.fade.target <= 0 && entry.fade.value <= 0) gone = true;
      }
      if (gone) shapes = shapes.filter((entry) => entry.fade.target > 0 || entry.fade.value > 0);

      if (sceneNow.advance) {
        read();
        sceneNow.advance(dt, frameInfo);
      }
      draw();
      const rateValue = glides.rate?.value ?? 0;
      frame = visible() && (moving || rateValue > 0) ? requestAnimationFrame(tick) : 0;
    };

    const wake = () => {
      sync();
      if (!visible()) return;
      if (isReduced()) {
        cancelAnimationFrame(frame);
        frame = 0;
        draw();
        return;
      }
      if (frame) return;
      last = null;
      frame = requestAnimationFrame(tick);
    };

    const sleepOrWake = () => {
      if (visible()) wake();
      else {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };

    const observer =
      typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver(
            (entries) => {
              onScreen = entries[entries.length - 1]?.isIntersecting ?? false;
              sleepOrWake();
            },
            { rootMargin: "64px" },
          )
        : null;
    observer?.observe(wrapper);

    const rootObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => {
            wake();
          })
        : null;
    rootObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });

    wakeRef.current = wake;
    reduceMotion?.addEventListener("change", wake);
    document.addEventListener("visibilitychange", sleepOrWake);
    sync();
    if (onScreen) wake();

    return () => {
      cancelAnimationFrame(frame);
      wakeRef.current = null;
      observer?.disconnect();
      rootObserver?.disconnect();
      reduceMotion?.removeEventListener("change", wake);
      document.removeEventListener("visibilitychange", sleepOrWake);
    };
  }, []);

  const wrapperStyle: CSSProperties = {
    width: initialSize,
    height: initialSize,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    ...style,
  };

  const inner = (
    <span
      ref={wrapperRef}
      aria-hidden={decorative ? true : undefined}
      className={className}
      style={wrapperStyle}
      {...rest}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        style={{ width: initialSize, height: initialSize, display: "block" }}
      />
    </span>
  );

  if (decorative) return inner;

  return (
    <output aria-label={label} className="inline-flex shrink-0 items-center justify-center">
      {inner}
    </output>
  );
}
