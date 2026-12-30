"use client";

import { Status } from "./Workshop";

export default function EditorError({ reset }: { reset: () => void }) {
  return <Status alert>
    <h1>Studio couldn’t open the editor</h1>
    <p>Try again or return to your projects.</p>
    <button onClick={reset}>Try again</button>
    <a href="/home">View my projects</a>
  </Status>;
}
