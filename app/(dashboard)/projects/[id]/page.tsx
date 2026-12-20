import { redirect } from "next/navigation";

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default async function ProjectRoomPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const resolvedSearch = searchParams ? await searchParams : {};
  const query = new URLSearchParams({ project: id });
  for (const key of ["decision", "item", "node", "direction", "welcome"]) {
    const val = firstParam(resolvedSearch[key])?.trim();
    if (val) query.set(key, val);
  }
  redirect(`/canvas?${query.toString()}`);
}
