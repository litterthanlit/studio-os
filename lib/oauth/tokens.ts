import { AGENT_OAUTH_ACCESS_PREFIX, hashAgentAccessToken } from "../agent/agent-token";

export const OAUTH_REFRESH_PREFIX = "sos_ort_";
export const OAUTH_CODE_PREFIX = "sos_oac_";
export const OAUTH_CLIENT_PREFIX = "soc_";
export const OAUTH_SCOPE = "studio-os";

export const OAUTH_CODE_TTL_MS = 60 * 1000;
export const OAUTH_ACCESS_TTL_MS = 60 * 60 * 1000;
export const OAUTH_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function randomHex(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function generateOAuthAccessToken(): string {
  return `${AGENT_OAUTH_ACCESS_PREFIX}${randomHex(32)}`;
}

export function generateOAuthRefreshToken(): string {
  return `${OAUTH_REFRESH_PREFIX}${randomHex(32)}`;
}

export function generateOAuthCode(): string {
  return `${OAUTH_CODE_PREFIX}${randomHex(32)}`;
}

export function generateOAuthClientId(): string {
  return `${OAUTH_CLIENT_PREFIX}${randomHex(16)}`;
}

export const hashOAuthSecret = hashAgentAccessToken;
