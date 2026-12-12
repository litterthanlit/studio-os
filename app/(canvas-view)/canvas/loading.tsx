export default function CanvasLoading() {
  return (
    <div
      className="canvas-loading-shell flex h-dvh w-full flex-col overflow-hidden"
      role="status"
      aria-label="Loading Studio OS canvas"
      aria-busy="true"
    >
      <style>{`
        .canvas-loading-shell {
          --cl-chrome: #FFFFFF;
          --cl-border: #E8E8E3;
          --cl-canvas: #F3F3EF;
          --cl-dot: rgba(26, 26, 26, 0.11);
          --cl-block: #ECECE7;
          --cl-block-subtle: #F5F5F2;
          --cl-artboard: #FFFFFF;
          --cl-artboard-shadow: 0 1px 2px rgba(0, 0, 0, 0.05), 0 12px 32px rgba(0, 0, 0, 0.06);
          background-color: var(--cl-chrome);
        }
        @media (prefers-color-scheme: dark) {
          .canvas-loading-shell {
            --cl-chrome: #111113;
            --cl-border: #232328;
            --cl-canvas: #18181B;
            --cl-dot: rgba(255, 255, 255, 0.065);
            --cl-block: #1E1E22;
            --cl-block-subtle: #161619;
            --cl-artboard: #141417;
            --cl-artboard-shadow: 0 0 0 1px rgba(255, 255, 255, 0.08), 0 18px 48px rgba(0, 0, 0, 0.50);
          }
        }
        .canvas-loading-surface {
          background-color: var(--cl-canvas);
          background-image: radial-gradient(var(--cl-dot) 1px, transparent 1px);
          background-size: 18px 18px;
        }
        .canvas-loading-pulse {
          animation: canvas-skeleton-pulse 1.8s ease-in-out infinite;
        }
        @keyframes canvas-skeleton-pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.48; }
        }
        @media (prefers-reduced-motion: reduce) {
          .canvas-loading-pulse {
            animation: none;
          }
        }
      `}</style>

      {/* Top bar — matches MiniRail h-10 geometry */}
      <header
        className="flex h-10 w-full shrink-0 items-center justify-between border-b px-2.5"
        style={{
          backgroundColor: "var(--cl-chrome)",
          borderColor: "var(--cl-border)",
        }}
      >
        <div className="flex items-center gap-2">
          <div
            className="canvas-loading-pulse size-5 rounded-[4px]"
            style={{ backgroundColor: "var(--cl-block)" }}
          />
          <div
            className="canvas-loading-pulse h-3.5 w-28 rounded-[3px]"
            style={{ backgroundColor: "var(--cl-block)" }}
          />
        </div>
        <div
          className="canvas-loading-pulse h-6 w-28 rounded-[4px]"
          style={{ backgroundColor: "var(--cl-block-subtle)" }}
        />
        <div className="flex items-center gap-1.5">
          <div
            className="canvas-loading-pulse h-6 w-12 rounded-[4px]"
            style={{ backgroundColor: "var(--cl-block-subtle)" }}
          />
          <div
            className="canvas-loading-pulse h-6 w-16 rounded-[4px]"
            style={{ backgroundColor: "var(--cl-block)" }}
          />
        </div>
      </header>

      {/* Editor body — Left rail (228px) | Dot-grid canvas | Right inspector (264px) */}
      <div className="flex min-h-0 flex-1 flex-row overflow-hidden">
        <aside
          className="hidden h-full w-[228px] shrink-0 flex-col border-r p-2.5 sm:flex"
          style={{
            backgroundColor: "var(--cl-chrome)",
            borderColor: "var(--cl-border)",
          }}
        >
          <div className="mb-3 flex items-center gap-1.5">
            <div
              className="canvas-loading-pulse h-6 flex-1 rounded-[4px]"
              style={{ backgroundColor: "var(--cl-block)" }}
            />
            <div
              className="canvas-loading-pulse h-6 flex-1 rounded-[4px]"
              style={{ backgroundColor: "var(--cl-block-subtle)" }}
            />
          </div>
          <div className="space-y-1.5">
            {["76%", "62%", "84%", "58%", "70%", "52%", "66%"].map((width, idx) => (
              <div
                key={idx}
                className="canvas-loading-pulse h-[22px] rounded-[4px]"
                style={{
                  width,
                  marginLeft: idx === 0 ? "0px" : idx < 4 ? "10px" : "20px",
                  backgroundColor: idx === 0 ? "var(--cl-block)" : "var(--cl-block-subtle)",
                }}
              />
            ))}
          </div>
        </aside>

        <main className="canvas-loading-surface relative flex min-w-0 flex-1 items-center justify-center p-10">
          <div
            className="canvas-loading-pulse h-[420px] w-full max-w-[680px] rounded-[4px] border p-8"
            style={{
              backgroundColor: "var(--cl-artboard)",
              borderColor: "var(--cl-border)",
              boxShadow: "var(--cl-artboard-shadow)",
            }}
          >
            <div
              className="h-4 w-24 rounded-[3px]"
              style={{ backgroundColor: "var(--cl-block)" }}
            />
            <div
              className="mt-6 h-8 w-3/4 rounded-[4px]"
              style={{ backgroundColor: "var(--cl-block)" }}
            />
            <div
              className="mt-3 h-3.5 w-1/2 rounded-[3px]"
              style={{ backgroundColor: "var(--cl-block-subtle)" }}
            />
            <div className="mt-10 grid grid-cols-3 gap-4">
              {[0, 1, 2].map((card) => (
                <div
                  key={card}
                  className="h-36 rounded-[4px] border"
                  style={{
                    backgroundColor: "var(--cl-block-subtle)",
                    borderColor: "var(--cl-border)",
                  }}
                />
              ))}
            </div>
          </div>
        </main>

        <aside
          className="hidden h-full w-[264px] shrink-0 flex-col border-l p-3 lg:flex"
          style={{
            backgroundColor: "var(--cl-chrome)",
            borderColor: "var(--cl-border)",
          }}
        >
          <div className="mb-4 flex items-center gap-1.5">
            {[0, 1, 2].map((tab) => (
              <div
                key={tab}
                className="canvas-loading-pulse h-6 flex-1 rounded-[4px]"
                style={{
                  backgroundColor: tab === 0 ? "var(--cl-block)" : "var(--cl-block-subtle)",
                }}
              />
            ))}
          </div>
          {[0, 1, 2].map((section) => (
            <div
              key={section}
              className="mb-4 border-t pt-3"
              style={{ borderColor: "var(--cl-border)" }}
            >
              <div
                className="canvas-loading-pulse mb-2.5 h-2.5 w-16 rounded-[2px]"
                style={{ backgroundColor: "var(--cl-block)" }}
              />
              <div className="grid grid-cols-2 gap-2">
                <div
                  className="canvas-loading-pulse h-[26px] rounded-[4px]"
                  style={{ backgroundColor: "var(--cl-block-subtle)" }}
                />
                <div
                  className="canvas-loading-pulse h-[26px] rounded-[4px]"
                  style={{ backgroundColor: "var(--cl-block-subtle)" }}
                />
              </div>
              <div
                className="canvas-loading-pulse mt-2 h-[26px] w-full rounded-[4px]"
                style={{ backgroundColor: "var(--cl-block-subtle)" }}
              />
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}
