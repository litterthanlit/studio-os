/**
 * Which stored GitHub installations Studio OS may read for a person.
 *
 * An installation token sees every repo the installation covers, whoever asks. GitHub also lists an
 * installation to anyone who can open one of its repos, so seeing it is not proof of access to the
 * rest. Until reads are checked per person and per repo, only an installation on the person's own
 * GitHub account is readable, because its owner can already see everything in it.
 */
export type InstallationAccessFields = {
  accountType: "User" | "Organization";
  /** GitHub confirmed at connect time that the account is the person's own. Absent on older rows. */
  ownAccount?: boolean;
  suspendedAt?: number;
};

export type InstallationBlock = "suspended" | "organization" | "unconfirmed" | "other_account";

export const INSTALLATION_BLOCK_MESSAGE: Record<InstallationBlock, string> = {
  suspended: "This GitHub installation is suspended.",
  organization:
    "Organization repos are off for now. Studio OS can't yet check which ones you're allowed to see.",
  unconfirmed: "Reconnect GitHub to confirm this account is yours.",
  other_account: "This GitHub account isn't yours, so its repos are off for now.",
};

/** Set on a 403 whose message explains the block, so the client shows it instead of generic copy. */
export const INSTALLATION_BLOCKED_CODE = "installation_blocked";

/** Why this installation may not be read, or null when it may. */
export function installationBlock(installation: InstallationAccessFields): InstallationBlock | null {
  if (installation.suspendedAt) return "suspended";
  if (installation.accountType !== "User") return "organization";
  if (installation.ownAccount === undefined) return "unconfirmed";
  return installation.ownAccount ? null : "other_account";
}
