// The Layout block from Studio's own inspector, as it is there, on a part of a real component.
import React from "react";
import { LayoutSection } from "../../app/canvas-v1/components/inspector/LayoutSection";
import { same } from "../../lib/editor/document";
import { useEscape, useStable } from "./smooth.mjs";

const FIELDS = ["display", "flexDirection", "flexWrap", "alignItems", "justifyContent", "gap", "gridTemplate", "gridTemplateRows", "flexGrow", "flexShrink"];
/** What only means something once the part is a stack. */
const STACKED = ["flexWrap", "alignItems", "justifyContent", "gap"];
const never = () => false;
const nothing = () => {};

/** `write(set, typing)` changes the part. While a number is typed the change stays open until `finish` or `cancel`. */
export function LayoutBlock({ part, look, dark, write, finish, cancel }) {
  const style = Object.fromEntries(FIELDS.filter((k) => look[k] !== undefined).map((k) => [k, look[k]]));
  return <Block {...{ part, style, dark }} on={useStable({ write, finish, cancel })} />;
}

const Block = React.memo(function Block({ part, style, dark, on }) {
  const [leaving, escape] = useEscape(on.cancel);
  const flush = () => leaving.current || on.finish();
  const apply = (patch, typing = false) => {
    if (leaving.current) return;
    const set = Object.fromEntries(Object.entries(patch).filter(([k, v]) => !same(v, style[k])).map(([k, v]) => [k, v ?? null]));
    if (!Object.keys(set).length) return;
    if (!style.display && !set.display && STACKED.some((k) => k in set)) Object.assign(set, { display: "flex", flexDirection: "column" });
    on.write(set, typing);
  };
  return (
    <div className="editor-shell" data-editor-theme={dark ? "dark" : "light"}>
      <div className="editor-inspector layout-block" onBlur={flush} onKeyDownCapture={escape}>
        <LayoutSection
          style={style}
          showLayout
          showPadding={false}
          selectionKey={part}
          applyImmediate={(patch) => apply(patch)}
          applyDerived={(make, _what, typing) => apply(make(style), typing)}
          isBreakpoint={false}
          updateStyle={(patch) => apply(patch, true)}
          updatePaddingPatch={nothing}
          historyFlush={flush}
          hasOverride={never}
          resetOverride={nothing}
          isForbiddenField={never}
          showFlexChildControls={style.flexGrow !== undefined}
        />
      </div>
    </div>
  );
}, same);
