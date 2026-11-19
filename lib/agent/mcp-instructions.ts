/**
 * Sent to every MCP client when it connects. Claude Code cuts this off at 4,096 characters,
 * so keep it short. Tools that not every version of the server has are named with "when available".
 */
export const STUDIO_OS_MCP_INSTRUCTIONS = [
  "Studio OS is a design canvas. The designer sees the canvas in a browser while you work.",
  "Start with list_projects (unless your token is bound to one project), then get_canvas for a compact summary. Ask for the full state only when you need it.",
  'When the designer says "this" or "the selected one", call get_selection first, when that tool is available.',
  "Change the design with patch_node for small edits and write_canvas for larger ones. Never invent node ids: read them with get_canvas or get_node.",
  "After a write, look at the result with get_render, when that tool is available. When a result includes a canvasUrl, give it to the designer.",
  "generate_screen and generate_screen_set run on the server and take minutes. They return a runId: poll get_run, and do not start the same generation twice.",
].join("\n");
