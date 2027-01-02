/** Plain tsx can't load a stylesheet. A check that only renders a component needs its class names at most. */
import Module from "node:module";

const names = new Proxy({}, { get: (_, name) => name === "__esModule" ? false : String(name) });
const loaders = (Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> })._extensions;
loaders[".css"] = module => { module.exports = names; };
