import { Button } from "./Button";

type Person = { name: string; role: string; lead?: boolean };
const people: Person[] = [
  { name: "Maya", role: "Design", lead: true },
  { name: "Luis", role: "Engineering" },
  { name: "Ivy", role: "Research" },
];

export function Team() {
  return (
    <main className="mx-auto max-w-md rounded-card bg-white p-6 md:p-10">
      <h1 className="text-xl font-semibold">Team</h1>
      <ul className="mt-4 divide-y divide-gray-200">
        {people.map((person) => (
          <li key={person.name} className={"flex items-center gap-3 " + (person.lead ? "py-5" : "py-3")}>
            <span className="font-medium">{person.name}</span>
            <span className="text-gray-500">{person.role}</span>
          </li>
        ))}
      </ul>
      <div className="mt-6 flex gap-2">
        <Button>Invite</Button>
        <Button className="bg-gray-100 text-gray-900">Export</Button>
      </div>
    </main>
  );
}
