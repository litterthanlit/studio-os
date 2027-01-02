"use client";

import Link from "next/link";
import { useAuthToken } from "@convex-dev/auth/react";
import { playBlocked, PlayBlocked } from "@/app/cloud/PlayBlocked";
import { usePlayCheck } from "@/app/cloud/play-check";
import { aside } from "./ProjectCard";

/** `version` is the synced commit. It is unset until Studio has access to the repository.
 *  `quiet` is for an app that opens without Play. Nothing has to explain there why Play can't. */
export function ProjectPlay({ projectId, name, version, quiet }: { projectId: string; name: string; version?: string; quiet?: boolean }) {
  const blocked = usePlayCheck(projectId, version, useAuthToken());
  if (blocked) return !quiet && (
    <details className="w-full px-2 pb-2 text-[13px] leading-relaxed text-shell-secondary">
      <summary className="shell-focus w-max max-w-full cursor-pointer rounded-[4px] py-1" aria-label={`${playBlocked}, ${name}`}>{playBlocked}</summary>
      <div className="mt-1 grid justify-items-start gap-2">
        <PlayBlocked projectId={projectId} reason={blocked}
          button="shell-focus min-h-11 rounded-panel bg-shell-input px-3 font-medium text-shell-text sm:min-h-8" />
      </div>
    </details>
  );
  return (
    <Link
      href={`/cloud?projectId=${encodeURIComponent(projectId)}`}
      prefetch={false}
      aria-label={version ? `Open ${name} in the live editor` : `Set up Play for ${name}`}
      className={aside}
    >
      {version ? "Play" : "Set up Play"}
    </Link>
  );
}
