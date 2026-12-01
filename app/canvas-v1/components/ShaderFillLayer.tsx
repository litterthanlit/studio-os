// app/canvas-v1/components/ShaderFillLayer.tsx
// GPU-polite WebGL1 shader background layer backed by a single shared offscreen WebGL pool.

"use client";

import React, { useEffect, useMemo, useRef } from "react";
import type { DesignVariableStore } from "@/lib/canvas/design-variables";
import {
  SHADER_VERTEX_SOURCE,
  getShaderFragmentSource,
  parseColorToRgb01,
  resolveShaderColors,
  shaderToFallbackCss,
  type ShaderFillValue,
} from "@/lib/canvas/shader-utils";

export type ShaderFillLayerProps = {
  shader: ShaderFillValue;
  variableStore?: DesignVariableStore | null;
  paused?: boolean;
};

type CompiledProgram = {
  ok: true;
  program: WebGLProgram;
  aPosition: number;
  uTime: WebGLUniformLocation | null;
  uResolution: WebGLUniformLocation | null;
  uColors: WebGLUniformLocation | null;
  uColorCount: WebGLUniformLocation | null;
  uScale: WebGLUniformLocation | null;
  uDistortion: WebGLUniformLocation | null;
  uGrain: WebGLUniformLocation | null;
  uAngle: WebGLUniformLocation | null;
  uSeed: WebGLUniformLocation | null;
};

type FailedProgram = {
  ok: false;
  error: string;
};

type ProgramCacheEntry = CompiledProgram | FailedProgram;

type ShaderUniformPayload = {
  time: number;
  colors: Float32Array;
  colorCount: number;
  scale: number;
  distortion: number;
  grain: number;
  angle: number;
  seed: number;
};

const MAX_PROGRAM_CACHE_SIZE = 32;
const MAX_BACKING_DIMENSION = 960;
const MAX_DPR = 1.5;

const QUAD_VERTICES = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);

class SharedShaderPool {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private vertexBuffer: WebGLBuffer | null = null;
  private vertexShader: WebGLShader | null = null;
  private readonly programCache = new Map<string, ProgramCacheEntry>();
  private contextLost = false;
  private readonly restoreListeners = new Set<() => void>();

  constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    this.initSharedResources();

    this.canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
  }

  private handleContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.programCache.clear();
    this.vertexBuffer = null;
    this.vertexShader = null;
  };

  private handleContextRestored = () => {
    this.contextLost = false;
    this.programCache.clear();
    this.initSharedResources();
    for (const listener of this.restoreListeners) {
      listener();
    }
  };

  private initSharedResources(): void {
    const gl = this.gl;
    if (gl.isContextLost()) {
      this.contextLost = true;
      return;
    }

    const buffer = gl.createBuffer();
    if (buffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, QUAD_VERTICES, gl.STATIC_DRAW);
      this.vertexBuffer = buffer;
    }

    const vs = gl.createShader(gl.VERTEX_SHADER);
    if (vs) {
      gl.shaderSource(vs, SHADER_VERTEX_SOURCE);
      gl.compileShader(vs);
      if (gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
        this.vertexShader = vs;
      } else {
        gl.deleteShader(vs);
        this.vertexShader = null;
      }
    }
  }

  public subscribeRestore(listener: () => void): () => void {
    this.restoreListeners.add(listener);
    return () => {
      this.restoreListeners.delete(listener);
    };
  }

  private getOrCompileProgram(fragmentSource: string): ProgramCacheEntry {
    const cached = this.programCache.get(fragmentSource);
    if (cached) {
      this.programCache.delete(fragmentSource);
      this.programCache.set(fragmentSource, cached);
      return cached;
    }

    const gl = this.gl;
    if (!this.vertexShader || !this.vertexBuffer) {
      this.initSharedResources();
    }
    if (!this.vertexShader || !this.vertexBuffer) {
      return { ok: false, error: "WebGL vertex resources unavailable" };
    }

    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    if (!fs) {
      return { ok: false, error: "Failed to allocate fragment shader" };
    }

    gl.shaderSource(fs, fragmentSource);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const error = gl.getShaderInfoLog(fs) || "Fragment shader compilation failed";
      gl.deleteShader(fs);
      const failed: FailedProgram = { ok: false, error };
      this.setCacheEntry(fragmentSource, failed);
      return failed;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(fs);
      return { ok: false, error: "Failed to allocate WebGL program" };
    }

    gl.attachShader(program, this.vertexShader);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.detachShader(program, fs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const error = gl.getProgramInfoLog(program) || "Shader program link failed";
      gl.deleteProgram(program);
      const failed: FailedProgram = { ok: false, error };
      this.setCacheEntry(fragmentSource, failed);
      return failed;
    }

    const compiled: CompiledProgram = {
      ok: true,
      program,
      aPosition: gl.getAttribLocation(program, "a_position"),
      uTime: gl.getUniformLocation(program, "u_time"),
      uResolution: gl.getUniformLocation(program, "u_resolution"),
      uColors:
        gl.getUniformLocation(program, "u_colors[0]") ??
        gl.getUniformLocation(program, "u_colors"),
      uColorCount: gl.getUniformLocation(program, "u_colorCount"),
      uScale: gl.getUniformLocation(program, "u_scale"),
      uDistortion: gl.getUniformLocation(program, "u_distortion"),
      uGrain: gl.getUniformLocation(program, "u_grain"),
      uAngle: gl.getUniformLocation(program, "u_angle"),
      uSeed: gl.getUniformLocation(program, "u_seed"),
    };
    this.setCacheEntry(fragmentSource, compiled);
    return compiled;
  }

  private setCacheEntry(key: string, entry: ProgramCacheEntry): void {
    if (this.programCache.has(key)) {
      const existing = this.programCache.get(key);
      if (existing?.ok && existing !== entry && !this.contextLost && !this.gl.isContextLost()) {
        this.gl.deleteProgram(existing.program);
      }
      this.programCache.delete(key);
    } else if (this.programCache.size >= MAX_PROGRAM_CACHE_SIZE) {
      const oldestKey = this.programCache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = this.programCache.get(oldestKey);
        if (oldest?.ok && !this.contextLost && !this.gl.isContextLost()) {
          this.gl.deleteProgram(oldest.program);
        }
        this.programCache.delete(oldestKey);
      }
    }
    this.programCache.set(key, entry);
  }

  public renderToCanvas(
    targetCanvas: HTMLCanvasElement,
    targetCtx2d: CanvasRenderingContext2D,
    width: number,
    height: number,
    fragmentSource: string,
    uniforms: ShaderUniformPayload,
  ): boolean {
    if (this.contextLost || this.gl.isContextLost()) {
      return false;
    }

    const entry = this.getOrCompileProgram(fragmentSource);
    if (!entry.ok || !this.vertexBuffer) {
      if (targetCanvas.width > 0 && targetCanvas.height > 0) {
        targetCtx2d.clearRect(0, 0, targetCanvas.width, targetCanvas.height);
      }
      return false;
    }

    const gl = this.gl;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(entry.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);

    if (entry.aPosition >= 0) {
      gl.enableVertexAttribArray(entry.aPosition);
      gl.vertexAttribPointer(entry.aPosition, 2, gl.FLOAT, false, 0, 0);
    }

    if (entry.uTime !== null) gl.uniform1f(entry.uTime, uniforms.time);
    if (entry.uResolution !== null) gl.uniform2f(entry.uResolution, width, height);
    if (entry.uColors !== null) gl.uniform3fv(entry.uColors, uniforms.colors);
    if (entry.uColorCount !== null) gl.uniform1f(entry.uColorCount, uniforms.colorCount);
    if (entry.uScale !== null) gl.uniform1f(entry.uScale, uniforms.scale);
    if (entry.uDistortion !== null) gl.uniform1f(entry.uDistortion, uniforms.distortion);
    if (entry.uGrain !== null) gl.uniform1f(entry.uGrain, uniforms.grain);
    if (entry.uAngle !== null) gl.uniform1f(entry.uAngle, uniforms.angle);
    if (entry.uSeed !== null) gl.uniform1f(entry.uSeed, uniforms.seed);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (targetCanvas.width !== width || targetCanvas.height !== height) {
      targetCanvas.width = width;
      targetCanvas.height = height;
    }
    targetCtx2d.drawImage(this.canvas, 0, 0, width, height, 0, 0, width, height);
    return true;
  }
}

let sharedPoolInstance: SharedShaderPool | null = null;
let sharedPoolUnavailable = false;

function getSharedShaderPool(): SharedShaderPool | null {
  if (typeof document === "undefined" || sharedPoolUnavailable) return null;
  if (sharedPoolInstance) return sharedPoolInstance;

  try {
    const offscreen = document.createElement("canvas");
    offscreen.width = 2;
    offscreen.height = 2;
    const contextAttrs: WebGLContextAttributes = {
      preserveDrawingBuffer: true,
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: "default",
    };
    const gl = (offscreen.getContext("webgl", contextAttrs) ||
      offscreen.getContext("experimental-webgl", contextAttrs)) as WebGLRenderingContext | null;
    if (!gl) {
      sharedPoolUnavailable = true;
      return null;
    }
    sharedPoolInstance = new SharedShaderPool(offscreen, gl);
    return sharedPoolInstance;
  } catch {
    sharedPoolUnavailable = true;
    return null;
  }
}

function computeBackingSize(cssWidth: number, cssHeight: number): { width: number; height: number } {
  if (cssWidth <= 0 || cssHeight <= 0) {
    return { width: 0, height: 0 };
  }
  const dpr = Math.min(typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1, MAX_DPR);
  let width = Math.max(1, Math.round(cssWidth * dpr));
  let height = Math.max(1, Math.round(cssHeight * dpr));

  if (width > MAX_BACKING_DIMENSION || height > MAX_BACKING_DIMENSION) {
    const ratio = MAX_BACKING_DIMENSION / Math.max(width, height);
    width = Math.max(1, Math.round(width * ratio));
    height = Math.max(1, Math.round(height * ratio));
  }
  return { width, height };
}

function packColorUniforms(resolvedColors: readonly string[]): {
  colors: Float32Array;
  colorCount: number;
} {
  const packed = new Float32Array(12);
  const count = Math.min(4, Math.max(1, resolvedColors.length));
  let lastRgb: [number, number, number] = [0.294, 0.341, 0.859];
  for (let i = 0; i < 4; i += 1) {
    if (i < resolvedColors.length) {
      lastRgb = parseColorToRgb01(resolvedColors[i]!);
    }
    packed[i * 3] = lastRgb[0];
    packed[i * 3 + 1] = lastRgb[1];
    packed[i * 3 + 2] = lastRgb[2];
  }
  return { colors: packed, colorCount: count };
}

export const ShaderFillLayer = React.memo(function ShaderFillLayer({
  shader,
  variableStore,
  paused = false,
}: ShaderFillLayerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const elapsedRef = useRef(0);
  const sizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const visibleRef = useRef(true);
  const documentHiddenRef = useRef(typeof document !== "undefined" ? document.hidden : false);
  const reducedMotionRef = useRef(false);
  const pausedRef = useRef(paused);
  const compileFailedRef = useRef(false);

  const fallbackCss = useMemo(
    () => shaderToFallbackCss(shader, variableStore),
    [shader, variableStore],
  );
  const fragmentSource = useMemo(() => getShaderFragmentSource(shader), [shader]);
  const colorUniforms = useMemo(
    () => packColorUniforms(resolveShaderColors(shader, variableStore)),
    [shader, variableStore],
  );

  const latestConfigRef = useRef({
    fragmentSource,
    colors: colorUniforms.colors,
    colorCount: colorUniforms.colorCount,
    speed: shader.speed,
    scale: shader.scale,
    distortion: shader.distortion,
    grain: shader.grain ?? 0.06,
    angle: shader.angle ?? 0,
    seed: shader.seed ?? 0,
  });

  latestConfigRef.current = {
    fragmentSource,
    colors: colorUniforms.colors,
    colorCount: colorUniforms.colorCount,
    speed: shader.speed,
    scale: shader.scale,
    distortion: shader.distortion,
    grain: shader.grain ?? 0.06,
    angle: shader.angle ?? 0,
    seed: shader.seed ?? 0,
  };
  pausedRef.current = paused;

  const scheduleControllerRef = useRef<{
    drawOnce: () => void;
    syncLoop: () => void;
  } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx2d = canvas.getContext("2d");
    const pool = getSharedShaderPool();
    if (!ctx2d || !pool) return;

    let rafId: number | null = null;
    let lastTimestamp: number | null = null;
    let disposed = false;

    const measureCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      const cssWidth = canvas.clientWidth || Math.round(rect.width);
      const cssHeight = canvas.clientHeight || Math.round(rect.height);
      const next = computeBackingSize(cssWidth, cssHeight);
      const changed =
        next.width !== sizeRef.current.width || next.height !== sizeRef.current.height;
      sizeRef.current = next;
      return changed;
    };

    const drawFrame = (): boolean => {
      if (disposed) return false;
      if (sizeRef.current.width <= 0 || sizeRef.current.height <= 0) {
        measureCanvas();
      }
      const { width, height } = sizeRef.current;
      if (width <= 0 || height <= 0) return false;

      const cfg = latestConfigRef.current;
      const ok = pool.renderToCanvas(canvas, ctx2d, width, height, cfg.fragmentSource, {
        time: elapsedRef.current,
        colors: cfg.colors,
        colorCount: cfg.colorCount,
        scale: cfg.scale,
        distortion: cfg.distortion,
        grain: cfg.grain,
        angle: cfg.angle,
        seed: cfg.seed,
      });
      compileFailedRef.current = !ok;
      return ok;
    };

    const shouldAnimate = (): boolean => {
      if (disposed) return false;
      return (
        latestConfigRef.current.speed > 0 &&
        sizeRef.current.width > 0 &&
        sizeRef.current.height > 0 &&
        !pausedRef.current &&
        visibleRef.current &&
        !documentHiddenRef.current &&
        !reducedMotionRef.current &&
        !compileFailedRef.current
      );
    };

    const stopLoop = () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastTimestamp = null;
    };

    const tick = (now: number) => {
      rafId = null;
      if (!shouldAnimate()) {
        lastTimestamp = null;
        return;
      }

      if (lastTimestamp !== null) {
        const dt = Math.min(Math.max((now - lastTimestamp) / 1000, 0), 0.1);
        elapsedRef.current += dt * latestConfigRef.current.speed;
      }
      lastTimestamp = now;

      const ok = drawFrame();
      if (ok && shouldAnimate()) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        lastTimestamp = null;
      }
    };

    const syncLoop = () => {
      if (shouldAnimate()) {
        if (rafId === null) {
          lastTimestamp = null;
          rafId = window.requestAnimationFrame(tick);
        }
      } else {
        stopLoop();
      }
    };

    const drawOnce = () => {
      compileFailedRef.current = false;
      drawFrame();
      syncLoop();
    };

    scheduleControllerRef.current = { drawOnce, syncLoop };

    const reducedMotionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    reducedMotionRef.current = Boolean(reducedMotionQuery?.matches);

    const handleReducedMotionChange = (event: MediaQueryListEvent) => {
      reducedMotionRef.current = event.matches;
      syncLoop();
    };
    if (reducedMotionQuery) {
      if (typeof reducedMotionQuery.addEventListener === "function") {
        reducedMotionQuery.addEventListener("change", handleReducedMotionChange);
      } else if (typeof reducedMotionQuery.addListener === "function") {
        reducedMotionQuery.addListener(handleReducedMotionChange);
      }
    }

    documentHiddenRef.current = typeof document !== "undefined" ? document.hidden : false;
    const handleVisibilityChange = () => {
      documentHiddenRef.current = document.hidden;
      syncLoop();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const box = entry.contentRect;
        const next = computeBackingSize(box.width, box.height);
        if (next.width !== sizeRef.current.width || next.height !== sizeRef.current.height) {
          sizeRef.current = next;
          drawFrame();
          syncLoop();
        }
      });
      resizeObserver.observe(canvas);
    }

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          const nowVisible = entry.isIntersecting;
          if (nowVisible !== visibleRef.current) {
            visibleRef.current = nowVisible;
            if (nowVisible) {
              drawFrame();
            }
            syncLoop();
          }
        },
        { threshold: 0 },
      );
      intersectionObserver.observe(canvas);
    }

    const unsubscribeRestore = pool.subscribeRestore(() => {
      compileFailedRef.current = false;
      drawFrame();
      syncLoop();
    });

    // Always render 1 static GPU frame on mount for screenshots and reduced-motion.
    measureCanvas();
    drawFrame();
    syncLoop();

    return () => {
      disposed = true;
      stopLoop();
      scheduleControllerRef.current = null;
      unsubscribeRestore();
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (reducedMotionQuery) {
        if (typeof reducedMotionQuery.removeEventListener === "function") {
          reducedMotionQuery.removeEventListener("change", handleReducedMotionChange);
        } else if (typeof reducedMotionQuery.removeListener === "function") {
          reducedMotionQuery.removeListener(handleReducedMotionChange);
        }
      }
    };
  }, []);

  // Re-render immediately whenever shader config or design variables change.
  useEffect(() => {
    scheduleControllerRef.current?.drawOnce();
  }, [
    fragmentSource,
    colorUniforms,
    shader.speed,
    shader.scale,
    shader.distortion,
    shader.grain,
    shader.angle,
    shader.seed,
  ]);

  // Pause/resume rAF smoothly without resetting elapsed phase.
  useEffect(() => {
    scheduleControllerRef.current?.syncLoop();
  }, [paused]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      data-shader-layer={shader.preset}
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        zIndex: 0,
        pointerEvents: "none",
        borderRadius: "inherit",
        background: fallbackCss,
      }}
    />
  );
});
