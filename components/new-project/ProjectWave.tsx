/** What sets the shape of an app's wave: its repository, and its folder in there. */
export const appIdentity = (repo?: { fullName?: string; rootPath?: string }) => [repo?.fullName, repo?.rootPath].filter(Boolean).join("/");

/** A small, deterministic loading mark. The project path sets the shape.
 * It carries no screenshot or claim about the contents of the project. */
export function ProjectWave({ identity, playing = false }: { identity: string; playing?: boolean }) {
  let seed = 0;
  for (const char of identity) seed = (seed * 31 + char.charCodeAt(0)) >>> 0;
  const peak = 48 + (seed % 35);
  const twist = 195 + ((seed >>> 8) % 70);
  return (
    <svg aria-hidden="true" viewBox="0 0 440 142" fill="none" className="block w-full text-accent-text">
      {Array.from({ length: 32 }, (_, i) => {
        const t = i / 31;
        return (
          <path
            key={i}
            d={`M0 71 C90 71 ${peak + 38 * t} ${-60 + 215 * t} ${twist - 50 * t} ${71 + 22 * Math.sin(t * Math.PI * 2)}
              C${twist + 70 - 50 * t} ${182 - 238 * t} ${324 + 12 * t} 71 440 71`}
            stroke="currentColor"
            strokeWidth=".85"
            opacity={0.28 + t * 0.6}
            className={playing ? "motion-safe:animate-pulse" : undefined}
            style={playing ? { animationDelay: `-${i * 65}ms`, animationDuration: "3.2s" } : undefined}
          />
        );
      })}
    </svg>
  );
}
