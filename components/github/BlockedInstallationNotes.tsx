type Installation = { installationId: number; accountLogin: string; blockedReason?: string | null };

/** Says why a connected GitHub account has no readable repos. Renders nothing when every account is readable. */
export function BlockedInstallationNotes({
  installations,
  className,
}: {
  installations: Installation[];
  className?: string;
}) {
  const blocked = installations.filter((inst) => inst.blockedReason);
  if (blocked.length === 0) return null;
  return (
    <ul aria-label="Paused GitHub accounts" className="flex flex-col gap-1">
      {blocked.map((inst) => (
        <li key={inst.installationId} className={className}>
          <span className="font-medium">{inst.accountLogin}</span>. {inst.blockedReason}
        </li>
      ))}
    </ul>
  );
}
