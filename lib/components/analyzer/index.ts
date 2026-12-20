/**
 * Full server/toolchain entry point (includes TypeScript Compiler API modules).
 *
 * IMPORTANT: Browser and Convex code MUST import from `./shared` (which has
 * zero `typescript` and zero `node:*` dependencies) and pass plain serializable
 * `StaticComponentAnalysis` JSON from the trusted toolchain.
 */
export * from "./shared";
export * from "./virtual-repo-fs";
export * from "./css-context-analyzer";
export * from "./ts-component-analyzer";
export * from "./test-adapter";
