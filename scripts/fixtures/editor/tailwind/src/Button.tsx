import type { ComponentProps } from "react";

export function Button({ className = "", ...rest }: ComponentProps<"button">) {
  return <button type="button" className={`rounded-md bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700 ${className}`} {...rest} />;
}
