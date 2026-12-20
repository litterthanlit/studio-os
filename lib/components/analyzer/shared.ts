/**
 * Browser, Edge, and Convex-safe entry point for static component analyzer types,
 * operation-aware control guards, and tracked-inventory integration.
 *
 * Guaranteed to have ZERO `typescript` and ZERO `node:*` imports.
 * Compiler execution belongs strictly in the isolated server/worker toolchain
 * (`./ts-component-analyzer` / `./index`), which passes plain serializable
 * `StaticComponentAnalysis` JSON across the boundary.
 */
export * from "./types";
export * from "./posix-path";
export * from "./ai-control-guard";
export * from "./inventory-integrator";
