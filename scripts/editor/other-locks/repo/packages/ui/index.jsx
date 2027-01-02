import { word } from "@shop/words";
import ms from "ms";

export const Tag = ({ children }) => <p>{word} {children} {ms("1w") ? "new" : "old"}</p>;
