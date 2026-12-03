import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const STUDIO_OS_CONFIG_FILENAME = ".studio-os.json";
export const DEFAULT_STUDIO_OS_ORIGIN = "https://studio-os.io";

export type StudioOsWorkspaceConfig = {
  projectId: string;
  origin?: string;
};

export type WorkspaceFolderLike = {
  name: string;
  fsPath: string;
};

export type DiscoveredWorkspaceConfig = {
  folder: WorkspaceFolderLike;
  configPath: string;
  config?: StudioOsWorkspaceConfig;
  error?: string;
};

export type WorkspaceConfigResolution =
  | { status: "found"; entry: Required<Pick<DiscoveredWorkspaceConfig, "folder" | "configPath" | "config">> }
  | { status: "none" }
  | { status: "cancelled" }
  | { status: "invalid"; configPath: string; error: string };

const ALLOWED_KEYS = new Set(["projectId", "origin"]);
const FORBIDDEN_SECRET_KEY_RE =
  /(token|secret|authorization|api_?key|access_?token|refresh_?token|password|bearer|cookie|credential)/i;
const FORBIDDEN_TOKEN_PREFIXES = [
  "sos_live_",
  "sos_oat_",
  "sos_ort_",
  "sos_et_",
  "sos_oac_",
] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoSecrets(value: unknown, trail = ""): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    const lower = trimmed.toLowerCase();
    for (const prefix of FORBIDDEN_TOKEN_PREFIXES) {
      if (lower.includes(prefix)) {
        throw new Error(
          `Refusing secret token value (${prefix}...) in ${STUDIO_OS_CONFIG_FILENAME}${trail ? ` at "${trail}"` : ""}. Store credentials in IDE SecretStorage instead.`,
        );
      }
    }
    if (/^bearer\s+\S+/i.test(trimmed)) {
      throw new Error(
        `Refusing Authorization Bearer value in ${STUDIO_OS_CONFIG_FILENAME}${trail ? ` at "${trail}"` : ""}.`,
      );
    }
    return;
  }

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoSecrets(value[i], `${trail}[${i}]`);
    }
    return;
  }

  if (isPlainRecord(value)) {
    for (const [key, nested] of Object.entries(value)) {
      const nextTrail = trail ? `${trail}.${key}` : key;
      if (FORBIDDEN_SECRET_KEY_RE.test(key)) {
        throw new Error(
          `Refusing secret/token field "${key}" in ${STUDIO_OS_CONFIG_FILENAME}. Store credentials in IDE SecretStorage instead.`,
        );
      }
      assertNoSecrets(nested, nextTrail);
    }
  }
}

/**
 * Validates and normalizes a Studio OS server origin.
 * Allows `https://...` or loopback `http://localhost:*` / `http://127.0.0.1:*`.
 */
export function validateStudioOsOrigin(raw: string): string {
  if (typeof raw !== "string") {
    throw new Error("Studio OS origin must be a string.");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error("Studio OS origin cannot be empty.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Studio OS origin URL: "${trimmed}".`);
  }

  if (parsed.username || parsed.password) {
    throw new Error("Studio OS origin must not include credentials.");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("Studio OS origin must not include query parameters or hash fragments.");
  }
  if (parsed.pathname !== "" && parsed.pathname !== "/") {
    throw new Error("Studio OS origin must not include a path.");
  }

  if (parsed.protocol === "https:") {
    if (!parsed.hostname) {
      throw new Error("Studio OS https origin must include a hostname.");
    }
    return parsed.origin;
  }

  if (parsed.protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") {
      return parsed.origin;
    }
    throw new Error(
      "Insecure http:// origin is only allowed for loopback (localhost or 127.0.0.1). Use https:// otherwise.",
    );
  }

  throw new Error(`Unsupported Studio OS origin protocol "${parsed.protocol}". Use https://.`);
}

/**
 * Validates a parsed `.studio-os.json` payload, rejecting secret/token fields and unknown keys.
 */
export function validateStudioOsConfig(raw: unknown): StudioOsWorkspaceConfig {
  assertNoSecrets(raw);

  if (!isPlainRecord(raw)) {
    throw new Error(`${STUDIO_OS_CONFIG_FILENAME} must contain a JSON object.`);
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(
        `Unexpected field "${key}" in ${STUDIO_OS_CONFIG_FILENAME}. Only "projectId" and optional "origin" are allowed.`,
      );
    }
  }

  if (typeof raw.projectId !== "string") {
    throw new Error(`${STUDIO_OS_CONFIG_FILENAME} requires a string "projectId".`);
  }

  const projectId = raw.projectId.trim();
  if (!projectId || projectId.length > 200 || /[\s\u0000-\u001F\u007F]/.test(projectId)) {
    throw new Error(`${STUDIO_OS_CONFIG_FILENAME} "projectId" must be a non-empty identifier without whitespace.`);
  }

  if (raw.origin !== undefined) {
    if (typeof raw.origin !== "string") {
      throw new Error(`${STUDIO_OS_CONFIG_FILENAME} "origin" must be a string when provided.`);
    }
    const origin = validateStudioOsOrigin(raw.origin);
    return { projectId, origin };
  }

  return { projectId };
}

export function parseStudioOsConfigText(text: string): StudioOsWorkspaceConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Invalid JSON";
    throw new Error(`Malformed ${STUDIO_OS_CONFIG_FILENAME}: ${msg}`);
  }
  return validateStudioOsConfig(parsed);
}

export async function readStudioOsConfigFile(
  filePath: string,
): Promise<StudioOsWorkspaceConfig | null> {
  try {
    const rawText = await readFile(filePath, "utf8");
    return parseStudioOsConfigText(rawText);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

export async function writeStudioOsConfigFile(
  folderPath: string,
  config: StudioOsWorkspaceConfig,
): Promise<string> {
  const validated = validateStudioOsConfig(config);
  const filePath = path.join(folderPath, STUDIO_OS_CONFIG_FILENAME);
  await writeFile(filePath, `${JSON.stringify(validated, null, 2)}\n`, "utf8");
  return filePath;
}

export async function findWorkspaceStudioOsConfigs(
  folders: readonly WorkspaceFolderLike[],
): Promise<DiscoveredWorkspaceConfig[]> {
  const discovered: DiscoveredWorkspaceConfig[] = [];

  for (const folder of folders) {
    const configPath = path.join(folder.fsPath, STUDIO_OS_CONFIG_FILENAME);
    try {
      const config = await readStudioOsConfigFile(configPath);
      if (config) {
        discovered.push({ folder, configPath, config });
      }
    } catch (error) {
      discovered.push({
        folder,
        configPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return discovered;
}

export async function resolveWorkspaceStudioOsConfig(
  folders: readonly WorkspaceFolderLike[],
  pickEntry?: (
    entries: readonly Required<Pick<DiscoveredWorkspaceConfig, "folder" | "configPath" | "config">>[],
  ) => Promise<Required<Pick<DiscoveredWorkspaceConfig, "folder" | "configPath" | "config">> | undefined>,
): Promise<WorkspaceConfigResolution> {
  const discovered = await findWorkspaceStudioOsConfigs(folders);
  if (discovered.length === 0) {
    return { status: "none" };
  }

  const valid = discovered.filter(
    (entry): entry is Required<Pick<DiscoveredWorkspaceConfig, "folder" | "configPath" | "config">> =>
      Boolean(entry.config),
  );
  const invalid = discovered.filter((entry) => Boolean(entry.error));

  if (valid.length === 0 && invalid.length > 0) {
    return {
      status: "invalid",
      configPath: invalid[0].configPath,
      error: invalid[0].error ?? `Invalid ${STUDIO_OS_CONFIG_FILENAME}`,
    };
  }

  if (valid.length === 1) {
    return { status: "found", entry: valid[0] };
  }

  if (!pickEntry) {
    return { status: "found", entry: valid[0] };
  }

  const picked = await pickEntry(valid);
  if (!picked) {
    return { status: "cancelled" };
  }
  return { status: "found", entry: picked };
}

export async function pickTargetWorkspaceFolder(
  folders: readonly WorkspaceFolderLike[],
  pickFolder?: (folders: readonly WorkspaceFolderLike[]) => Promise<WorkspaceFolderLike | undefined>,
): Promise<WorkspaceFolderLike | undefined> {
  if (folders.length === 0) return undefined;
  if (folders.length === 1) return folders[0];
  if (!pickFolder) return folders[0];
  return pickFolder(folders);
}
