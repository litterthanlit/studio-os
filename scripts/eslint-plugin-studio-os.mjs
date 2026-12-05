import path from "node:path";

export const PAGETREE_ACCESS_ALLOWLIST = new Set([
  "app/api/canvas/generate-component/route.ts",
  "app/canvas-v1/components/CanvasArtboard.tsx",
  "app/canvas-v1/components/ExportPopover.tsx",
  "app/canvas-v1/components/inspector/DesignNodeInspector.tsx",
  "app/canvas-v1/components/inspector/ExportTab.tsx",
  "app/canvas-v1/components/InspectorPanelV3.tsx",
  "app/canvas-v1/components/LayersPanelV3.tsx",
  "app/canvas-v1/components/MultiSelectActionBar.tsx",
  "app/canvas-v1/components/PromptComposerV2.tsx",
  "app/canvas-v1/components/UnifiedCanvasView.tsx",
  "app/canvas-v1/hooks/useCanvasKeyboard.ts",
  "app/(dashboard)/home/home-client.tsx",
  "lib/agent/canvas-agent-ops.ts",
  "lib/agent/mcp-app-tools.ts",
  "lib/canvas/agent-design-contract.ts",
  "lib/canvas/canvas-item-conversion.ts",
  "lib/canvas/canvas-reducer.ts",
  "lib/canvas/compose.ts",
  "lib/canvas/design-node-migration.ts",
  "lib/canvas/generate-screen-set-core.ts",
  "lib/canvas/migrate-responsive.ts",
  "lib/canvas/unified-canvas-state.ts",
  "lib/engine/pipeline.ts",
  "lib/engine/steps/generate.ts",
  "lib/engine/steps/persist.ts",
  "lib/engine/steps/verify.ts",
  "lib/mcp-apps/studio-canvas-app-html.ts",
]);

const NON_MUTATING_ACTIONS = new Set([
  "PUSH_HISTORY",
  "UNDO",
  "REDO",
  "SET_SELECTION",
  "SELECT_NODE",
  "SET_ACTIVE_ITEM",
  "SET_VIEWPORT",
  "SET_ZOOM",
  "SET_PAN",
  "SET_TOOL",
  "SET_HOVER",
  "CLEAR_SELECTION",
  "SET_EDITING_NODE",
  "SET_AGENT_PRESENCE",
  "HYDRATE_CANVAS",
  "LOAD_CANVAS",
]);

function repoRelPath(context) {
  const filename = context.filename ?? context.getFilename?.() ?? "";
  if (!filename || filename === "<input>") return "";
  if (!path.isAbsolute(filename)) return filename.replace(/\\/g, "/");
  const cwd = context.cwd ?? context.getCwd?.() ?? process.cwd();
  return path.relative(cwd, filename).replace(/\\/g, "/");
}

function extractDispatchActionType(stmt) {
  if (!stmt || stmt.type !== "ExpressionStatement") return null;
  const expr = stmt.expression;
  if (!expr || expr.type !== "CallExpression") return null;
  if (expr.callee?.type !== "Identifier" || expr.callee.name !== "dispatch") return null;
  const arg = expr.arguments?.[0];
  if (!arg || arg.type !== "ObjectExpression") return null;
  const typeProp = arg.properties.find(
    (prop) =>
      prop.type === "Property" &&
      !prop.computed &&
      ((prop.key.type === "Identifier" && prop.key.name === "type") ||
        (prop.key.type === "Literal" && prop.key.value === "type")),
  );
  if (!typeProp || typeProp.value?.type !== "Literal" || typeof typeProp.value.value !== "string") {
    return null;
  }
  return typeProp.value.value;
}

const noActiveArtboardId = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow activeArtboardId in favor of activeItemId",
    },
    schema: [],
  },
  create(context) {
    return {
      Identifier(node) {
        if (node.name === "activeArtboardId") {
          context.report({
            node,
            message: "Use `activeItemId` instead of `activeArtboardId`.",
          });
        }
      },
      Literal(node) {
        if (node.value === "activeArtboardId") {
          context.report({
            node,
            message: "Use `activeItemId` instead of `activeArtboardId`.",
          });
        }
      },
      TemplateElement(node) {
        if (typeof node.value?.raw === "string" && /\bactiveArtboardId\b/.test(node.value.raw)) {
          context.report({
            node,
            message: "Use `activeItemId` instead of `activeArtboardId`.",
          });
        }
      },
    };
  },
};

const BANNED_RADIUS_RE = /(?:^|[\s"'`:!])rounded-(?:lg|xl)(?=$|[\s"'`;,])/;
const BANNED_BACKDROP_BLUR_RE = /(?:^|[\s"'`:!])backdrop-blur(?:-[a-z0-9\[\]-]+)?(?=$|[\s"'`;,])/;

const noBannedEditorClasses = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow rounded-lg/rounded-xl and canvas-v1 backdrop-blur classes",
    },
    schema: [],
  },
  create(context) {
    const rel = repoRelPath(context);
    const inEditorDir = rel.startsWith("app/canvas-v1/");
    const inRadiusDirs =
      inEditorDir || rel.startsWith("app/(dashboard)/") || rel.startsWith("components/navigation/");
    if (!inRadiusDirs) return {};

    const checkText = (node, text) => {
      if (typeof text !== "string") return;
      if (BANNED_RADIUS_RE.test(text)) {
        context.report({
          node,
          message: "Use crisp 2px/4px/6px radii instead of `rounded-lg` or `rounded-xl` in editor/dashboard/nav chrome.",
        });
      }
      if (inEditorDir && BANNED_BACKDROP_BLUR_RE.test(text)) {
        context.report({
          node,
          message: "Avoid `backdrop-blur*` in `app/canvas-v1` chrome; use solid surface tokens.",
        });
      }
    };

    return {
      Literal(node) {
        if (typeof node.value === "string") checkText(node, node.value);
      },
      TemplateElement(node) {
        if (typeof node.value?.raw === "string") checkText(node, node.value.raw);
      },
    };
  },
};

const noDirectPagetreeAccess = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow direct .pageTree member access outside frozen legacy files",
    },
    schema: [],
  },
  create(context) {
    const rel = repoRelPath(context);
    if (PAGETREE_ACCESS_ALLOWLIST.has(rel)) return {};
    return {
      MemberExpression(node) {
        const isPageTree =
          (!node.computed && node.property.type === "Identifier" && node.property.name === "pageTree") ||
          (node.computed && node.property.type === "Literal" && node.property.value === "pageTree");
        if (isPageTree) {
          context.report({
            node: node.property,
            message: "Use `getNodeTree()` / `withUpdatedTree()` instead of direct `.pageTree` access in new code.",
          });
        }
      },
    };
  },
};

const pushHistoryBeforeMutation = {
  meta: {
    type: "problem",
    docs: {
      description: "Require dispatch({ type: 'PUSH_HISTORY' }) before the mutating dispatch it records",
    },
    schema: [],
  },
  create(context) {
    const checkStatements = (statements) => {
      let hasPrecedingHistory = false;
      let firstUnrecordedMutation = null;
      for (const stmt of statements) {
        const action = extractDispatchActionType(stmt);
        if (!action) continue;
        if (action === "PUSH_HISTORY") {
          if (firstUnrecordedMutation !== null) {
            context.report({
              node: stmt,
              message: `PUSH_HISTORY must be dispatched BEFORE the mutation it records (found earlier \`${firstUnrecordedMutation}\`).`,
            });
          }
          hasPrecedingHistory = true;
          firstUnrecordedMutation = null;
        } else if (!NON_MUTATING_ACTIONS.has(action)) {
          if (!hasPrecedingHistory && firstUnrecordedMutation === null) {
            firstUnrecordedMutation = action;
          }
        }
      }
    };

    return {
      Program(node) {
        checkStatements(node.body);
      },
      BlockStatement(node) {
        checkStatements(node.body);
      },
      SwitchCase(node) {
        checkStatements(node.consequent);
      },
    };
  },
};

const noRawReqJsonInAgentApi = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow raw req.json() / request.json() in app/api/agent/**",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee?.type === "MemberExpression" &&
          !callee.computed &&
          callee.property.type === "Identifier" &&
          callee.property.name === "json" &&
          callee.object.type === "Identifier" &&
          (callee.object.name === "req" || callee.object.name === "request")
        ) {
          context.report({
            node,
            message: "Use `readJsonBodyWithLimit()` instead of raw `.json()` in `/api/agent/**` handlers.",
          });
        }
      },
    };
  },
};

const plugin = {
  rules: {
    "no-active-artboard-id": noActiveArtboardId,
    "no-banned-editor-classes": noBannedEditorClasses,
    "no-direct-pagetree-access": noDirectPagetreeAccess,
    "push-history-before-mutation": pushHistoryBeforeMutation,
    "no-raw-req-json-in-agent-api": noRawReqJsonInAgentApi,
  },
};

export default plugin;
