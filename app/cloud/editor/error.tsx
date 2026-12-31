"use client";

import { Status } from "./Workshop";

export default function EditorError({ retry }: { retry: () => void }) {
  return <Status alert>
    <h1>Studio couldn’t open the editor</h1>
    <p>Try again or return to your projects.</p>
    <button onClick={retry}>Try again</button>
    <a href="/home" target="_top">View my projects</a>
  </Status>;
}
