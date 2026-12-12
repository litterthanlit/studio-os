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
  "DROP_NOOP_HISTORY",
  "REVERT_HISTORY_SESSION",
  "SELECT_ITEM",
  "SELECT_NODE",
  "DESELECT_ALL",
  "ESCAPE",
  "TOGGLE_NODE_SELECTION",
  "SET_SELECTED_NODES",
  "CLEAR_MULTI_SELECTION",
  "SET_SELECTION",
  "SET_ACTIVE_ITEM",
  "SET_VIEWPORT",
  "SET_ZOOM",
  "SET_PAN",
  "SET_TOOL",
  "SET_HOVER",
  "CLEAR_SELECTION",
  "SET_EDITING_NODE",
  "SET_AGENT_PRESENCE",
  "SET_ACTIVE_BREAKPOINT",
  "SET_INTERACTION_STATE",
  "LOAD_STATE",
  "APPLY_REMOTE_STATE",
  "HYDRATE_CANVAS",
  "LOAD_CANVAS",
  "SET_PROMPT",
  "SET_SITE_TYPE",
  "TOGGLE_PROMPT_PANEL",
  "SET_SPLIT_RATIO",
  "ADD_PROMPT_HISTORY",
  "SET_PROMPT_STATUS",
  "SET_GENERATED_SNAPSHOT",
  "SET_PENDING_TASTE_EDITS",
  "RECORD_DESIGN_SIGNAL",
  "CLEAR_DESIGN_SIGNALS",
  "START_AI_PREVIEW",
  "ACCEPT_AI_PREVIEW",
  "RESTORE_AI_PREVIEW",
  "SET_VARIANT_PREVIEW",
  "SET_ACTIVE_VARIANT",
  "CANCEL_MASTER_EDIT",
  "ADD_AGENT_DIRECTION",
  "UPDATE_AGENT_DIRECTION",
  "REMOVE_AGENT_DIRECTION",
  "CLEAR_RESOLVED_AGENT_DIRECTIONS",
  "APPEND_DIRECTION_MESSAGE",
  "PICK_BRAINSTORM_OPTION",
]);

const REDUCER_SELF_SNAPSHOTTING_ACTIONS = new Set([
  "REPARENT_TO_ARTBOARD",
  "UPDATE_NODE_STYLE_BATCH",
  "REORDER_NODE",
  "REPARENT_NODE",
  "INSERT_SECTION",
  "PASTE_DESIGN_NODES",
  "DUPLICATE_SECTION",
  "DELETE_SECTION",
  "RESET_NODE_STYLE_OVERRIDE",
  "TOGGLE_NODE_HIDDEN",
  "ALIGN_NODES",
  "DISTRIBUTE_NODES",
  "TIDY_UP_NODES",
  "SWAP_NODES",
  "ALIGN_ITEMS",
  "DISTRIBUTE_ITEMS",
  "TIDY_UP_ITEMS",
  "SWAP_ITEMS",
  "GROUP_NODES",
  "UNGROUP_NODES",
  "REPLACE_SITE",
  "RESTORE_SITE",
  "CREATE_MASTER",
  "INSERT_INSTANCE",
  "SET_INSTANCE_PRESET",
  "DETACH_INSTANCE",
  "UPDATE_INSTANCE_OVERRIDE_BATCH",
  "RESET_INSTANCE_OVERRIDE_FIELD",
  "SET_INSTANCE_OVERRIDE_KEYS",
  "RESET_ALL_OVERRIDES",
  "DELETE_MASTER",
  "RENAME_MASTER",
  "PROMOTE_BUILTIN_TO_USER",
  "ENTER_MASTER_EDIT",
  "COMMIT_MASTER_EDIT",
]);

const DISCRETE_CALLER_SNAPSHOT_ACTIONS = new Set([
  "ADD_ITEM",
  "ADD_FRAME",
  "ADD_TEXT",
  "ADD_CODE",
  "ADD_ARTBOARD",
  "CONVERT_TO_ARTBOARD",
  "REPARENT_TO_CANVAS",
  "REORDER_ITEM",
  "DUPLICATE_ITEM",
  "REMOVE_ITEMS",
  "REPLACE_SECTION",
  "CLEANUP_UNPICKED_OPTIONS",
  "ADD_SKETCH_STROKE",
  "ERASE_SKETCH_STROKE",
  "UPDATE_SKETCH",
  "CLEAR_SKETCH",
  "UPSERT_DESIGN_VARIABLE",
  "DELETE_DESIGN_VARIABLE",
]);

function repoRelPath(context) {
  const filename = context.filename ?? context.getFilename?.() ?? "";
  if (!filename || filename === "<input>") return "";
  if (!path.isAbsolute(filename)) return filename.replace(/\\/g, "/");
  const cwd = context.cwd ?? context.getCwd?.() ?? process.cwd();
  return path.relative(cwd, filename).replace(/\\/g, "/");
}

function unwrapDispatchExpression(expr) {
  let cur = expr;
  while (cur) {
    if (cur.type === "ChainExpression") cur = cur.expression;
    else if (cur.type === "UnaryExpression" && cur.operator === "void") cur = cur.argument;
    else if (cur.type === "AwaitExpression") cur = cur.argument;
    else if (cur.type === "TSAsExpression" || cur.type === "TSTypeAssertion" || cur.type === "TSNonNullExpression") {
      cur = cur.expression;
    } else break;
  }
  return cur;
}

function extractDispatchActionTypeFromExpr(expr) {
  const unwrapped = unwrapDispatchExpression(expr);
  if (!unwrapped || unwrapped.type !== "CallExpression") return null;
  if (unwrapped.callee?.type !== "Identifier" || unwrapped.callee.name !== "dispatch") return null;
  const arg = unwrapped.arguments?.[0];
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

function extractStmtDispatch(stmt) {
  if (!stmt) return null;
  if (stmt.type === "ExpressionStatement") {
    const action = extractDispatchActionTypeFromExpr(stmt.expression);
    return action ? { action, node: stmt } : null;
  }
  if (stmt.type === "ReturnStatement" && stmt.argument) {
    const action = extractDispatchActionTypeFromExpr(stmt.argument);
    return action ? { action, node: stmt } : null;
  }
  return null;
}

const AST_CHILD_SKIP = new Set(["parent", "loc", "range", "tokens", "comments"]);

function isFunctionNode(node) {
  return (
    node &&
    (node.type === "FunctionDeclaration" ||
      node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression")
  );
}

const TERMINATING_STMT_TYPES = new Set([
  "ReturnStatement",
  "ThrowStatement",
  "BreakStatement",
  "ContinueStatement",
]);

function branchTerminates(node) {
  if (!node) return false;
  if (TERMINATING_STMT_TYPES.has(node.type)) return true;
  if (node.type === "BlockStatement") {
    const stmts = node.body ?? [];
    if (stmts.length === 0) return false;
    return stmts.some((s) => branchTerminates(s));
  }
  if (node.type === "IfStatement") {
    return Boolean(node.alternate && branchTerminates(node.consequent) && branchTerminates(node.alternate));
  }
  if (node.type === "LabeledStatement") {
    return branchTerminates(node.body);
  }
  return false;
}

function isMutatingDispatchAction(action) {
  return Boolean(action && !NON_MUTATING_ACTIONS.has(action) && !REDUCER_SELF_SNAPSHOTTING_ACTIONS.has(action));
}

function isPurePushHistoryGuard(stmt) {
  if (!stmt || (stmt.type !== "IfStatement" && stmt.type !== "BlockStatement")) return false;
  if (branchTerminates(stmt)) return false;
  if (stmt.type === "IfStatement" && stmt.alternate) return false;

  const target = stmt.type === "IfStatement" ? stmt.consequent : stmt;
  const body = target?.type === "BlockStatement" ? target.body : target ? [target] : [];
  let firstPushNode = null;
  let valid = true;

  const inspect = (list) => {
    for (const s of list) {
      if (!valid) return;
      if (s.type === "BlockStatement") {
        inspect(s.body);
        continue;
      }
      if (s.type === "IfStatement" && !s.alternate && !branchTerminates(s)) {
        const sub = s.consequent?.type === "BlockStatement" ? s.consequent.body : [s.consequent];
        inspect(sub);
        continue;
      }
      const d = extractStmtDispatch(s);
      if (d) {
        if (d.action === "PUSH_HISTORY") {
          if (!firstPushNode) firstPushNode = d.node;
        } else if (isMutatingDispatchAction(d.action)) {
          valid = false;
        }
      }
    }
  };
  inspect(body);
  return valid && firstPushNode ? firstPushNode : false;
}

function findFallthroughMutations(stmt) {
  if (!stmt || branchTerminates(stmt)) return [];
  const found = [];

  const scanStmt = (s) => {
    if (!s || branchTerminates(s)) return;
    if (isFunctionNode(s)) return;
    const d = extractStmtDispatch(s);
    if (d && isMutatingDispatchAction(d.action)) {
      found.push(d.action);
      return;
    }
    if (s.type === "BlockStatement") {
      for (const child of s.body) scanStmt(child);
    } else if (s.type === "IfStatement") {
      scanStmt(s.consequent);
      if (s.alternate) scanStmt(s.alternate);
    } else if (
      s.type === "ForStatement" ||
      s.type === "ForInStatement" ||
      s.type === "ForOfStatement" ||
      s.type === "WhileStatement" ||
      s.type === "DoWhileStatement"
    ) {
      scanStmt(s.body);
    } else if (s.type === "LabeledStatement") {
      scanStmt(s.body);
    } else if (s.type === "TryStatement") {
      scanStmt(s.block);
      if (s.handler) scanStmt(s.handler.body);
      if (s.finalizer) scanStmt(s.finalizer);
    } else if (s.type === "SwitchStatement") {
      for (const c of s.cases) {
        if (!branchTerminates({ type: "BlockStatement", body: c.consequent })) {
          for (const cs of c.consequent) scanStmt(cs);
        }
      }
    }
  };

  scanStmt(stmt);
  return found;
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

// Mirrors designTokens.radius in lib/design/tokens.ts; proof:repo-invariants fails if they drift.
export const TOKEN_RADII_PX = [2, 4, 6, 8, 10, 12, 16, 20, 999];

const TOKEN_HINT = "(lib/design/tokens.ts)";
const CLASS_START = String.raw`(?:^|[\s"'\`])`;
const CLASS_END = String.raw`(?=$|[\s"'\`;,])`;
const BANNED_RADIUS_RE = /(?:^|[\s"'`:!])rounded-(?:lg|xl)(?=$|[\s"'`;,])/;
const BANNED_BACKDROP_BLUR_RE = /(?:^|[\s"'`:!])backdrop-blur(?:-[a-z0-9\[\]-]+)?(?=$|[\s"'`;,])/;
const PLACEHOLDER_GREY_RE = new RegExp(String.raw`${CLASS_START}([^\s"'\`]*:)?!?text-\[#a0a0a0\]${CLASS_END}`, "gi");
const ARBITRARY_RADIUS_RE = new RegExp(
  String.raw`${CLASS_START}(?:[^\s"'\`]*:)?!?rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee))?-\[(\d+(?:\.\d+)?)px\]${CLASS_END}`,
  "g",
);

function inRadiusDirs(rel) {
  return rel.startsWith("app/canvas-v1/") || rel.startsWith("app/(dashboard)/") || rel.startsWith("components/navigation/");
}

function classStringVisitors(checkText) {
  return {
    Literal(node) {
      if (typeof node.value === "string") checkText(node, node.value);
    },
    TemplateElement(node) {
      if (typeof node.value?.raw === "string") checkText(node, node.value.raw);
    },
  };
}

const noBannedEditorClasses = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Point class names at design tokens: no rounded-lg/xl in editor chrome, no raw backdrop-blur in canvas-v1, no text-[#A0A0A0] for body text",
    },
    schema: [],
  },
  create(context) {
    const rel = repoRelPath(context);
    const checkRadius = inRadiusDirs(rel);
    const checkBlur = rel.startsWith("app/canvas-v1/");
    const checkGrey = rel.startsWith("app/") || rel.startsWith("components/");
    if (!checkRadius && !checkBlur && !checkGrey) return {};

    return classStringVisitors((node, text) => {
      if (checkRadius && BANNED_RADIUS_RE.test(text)) {
        context.report({
          node,
          message: `Use rounded-sm (2px), rounded-md (4px) or rounded-[6px] for controls, rounded-panel for panels, rounded-dialog for dialogs ${TOKEN_HINT}. Not rounded-lg or rounded-xl.`,
        });
      }
      if (checkBlur && BANNED_BACKDROP_BLUR_RE.test(text)) {
        context.report({
          node,
          message: `Use the surface-float material instead of raw backdrop-blur* in app/canvas-v1 ${TOKEN_HINT}.`,
        });
      }
      if (checkGrey) {
        for (const match of text.matchAll(PLACEHOLDER_GREY_RE)) {
          if (/(?:^|:)placeholder:$/.test(match[1] ?? "")) continue;
          context.report({
            node,
            message: `Use text-text-muted (#6B6B6B); #A0A0A0 is for placeholders and text 24px or larger only ${TOKEN_HINT}.`,
          });
          break;
        }
      }
    });
  },
};

const noOffScaleRadius = {
  meta: {
    type: "suggestion",
    docs: {
      description: "Arbitrary rounded-[Npx] radii must be on the token scale (2, 4, 6, 8, 10, 12, 16, 20, 999)",
    },
    schema: [],
  },
  create(context) {
    if (!inRadiusDirs(repoRelPath(context))) return {};
    return classStringVisitors((node, text) => {
      for (const match of text.matchAll(ARBITRARY_RADIUS_RE)) {
        if (TOKEN_RADII_PX.includes(Number(match[1]))) continue;
        context.report({
          node,
          message: `rounded-[${match[1]}px] is off the radius scale. Use rounded-sm (2px), rounded-md (4px), rounded-[6px], rounded-[8px], rounded-panel (10px), rounded-dialog (12px), rounded-card (16px), rounded-sheet (20px) or rounded-full ${TOKEN_HINT}.`,
        });
      }
    });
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
    const walkNestedFunctionsInNode = (node) => {
      if (!node || typeof node !== "object") return;
      for (const key of Object.keys(node)) {
        if (AST_CHILD_SKIP.has(key)) continue;
        const val = node[key];
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item && typeof item.type === "string") visitNestedOrExpr(item);
          }
        } else if (val && typeof val.type === "string") {
          visitNestedOrExpr(val);
        }
      }
    };

    const visitFunction = (fnNode) => {
      walkNestedFunctionsInNode(fnNode.params ? { params: fnNode.params } : null);
      if (fnNode.body?.type === "BlockStatement") {
        analyzeStatements(fnNode.body.body, false);
      } else if (fnNode.body) {
        const action = extractDispatchActionTypeFromExpr(fnNode.body);
        if (action && DISCRETE_CALLER_SNAPSHOT_ACTIONS.has(action)) {
          context.report({
            node: fnNode.body,
            message: `Dispatch \`PUSH_HISTORY\` BEFORE \`${action}\` so this edit is undoable.`,
          });
        }
        visitNestedOrExpr(fnNode.body);
      }
    };

    const visitNestedOrExpr = (node) => {
      if (!node || typeof node !== "object") return;
      if (isFunctionNode(node)) {
        visitFunction(node);
        return;
      }
      walkNestedFunctionsInNode(node);
    };

    const analyzeControlChildren = (stmt, hasSnapshot) => {
      if (!stmt) return;
      switch (stmt.type) {
        case "BlockStatement":
          analyzeStatements(stmt.body, hasSnapshot);
          return;
        case "IfStatement":
          visitNestedOrExpr(stmt.test);
          if (stmt.consequent.type === "BlockStatement") {
            analyzeStatements(stmt.consequent.body, hasSnapshot);
          } else {
            analyzeStatements([stmt.consequent], hasSnapshot);
          }
          if (stmt.alternate) {
            if (stmt.alternate.type === "BlockStatement") {
              analyzeStatements(stmt.alternate.body, hasSnapshot);
            } else {
              analyzeStatements([stmt.alternate], hasSnapshot);
            }
          }
          return;
        case "ForStatement":
          visitNestedOrExpr(stmt.init);
          visitNestedOrExpr(stmt.test);
          visitNestedOrExpr(stmt.update);
          analyzeStatements(stmt.body.type === "BlockStatement" ? stmt.body.body : [stmt.body], hasSnapshot);
          return;
        case "ForInStatement":
        case "ForOfStatement":
          visitNestedOrExpr(stmt.left);
          visitNestedOrExpr(stmt.right);
          analyzeStatements(stmt.body.type === "BlockStatement" ? stmt.body.body : [stmt.body], hasSnapshot);
          return;
        case "WhileStatement":
        case "DoWhileStatement":
          visitNestedOrExpr(stmt.test);
          analyzeStatements(stmt.body.type === "BlockStatement" ? stmt.body.body : [stmt.body], hasSnapshot);
          return;
        case "LabeledStatement":
          analyzeControlChildren(stmt.body, hasSnapshot);
          return;
        case "TryStatement":
          analyzeStatements(stmt.block.body, hasSnapshot);
          if (stmt.handler) analyzeStatements(stmt.handler.body.body, hasSnapshot);
          if (stmt.finalizer) analyzeStatements(stmt.finalizer.body, hasSnapshot);
          return;
        case "SwitchStatement":
          visitNestedOrExpr(stmt.discriminant);
          for (const switchCase of stmt.cases) {
            visitNestedOrExpr(switchCase.test);
            analyzeStatements(switchCase.consequent, hasSnapshot);
          }
          return;
        default:
          walkNestedFunctionsInNode(stmt);
      }
    };

    const analyzeStatements = (statements, inheritedSnapshot) => {
      let hasSnapshot = inheritedSnapshot;
      let unrecordedMutation = null;
      let lastMutationSinceSnapshot = null;
      let pendingTrailingPush = null;

      const handlePush = (pushNode) => {
        if (unrecordedMutation !== null) {
          context.report({
            node: pushNode,
            message: `PUSH_HISTORY must be dispatched BEFORE the mutation it records (found earlier \`${unrecordedMutation}\`).`,
          });
        } else if (pendingTrailingPush !== null) {
          context.report({
            node: pendingTrailingPush.node,
            message: `PUSH_HISTORY must be dispatched BEFORE the mutation it records (found trailing PUSH_HISTORY after \`${pendingTrailingPush.afterMutation}\` with no subsequent mutation).`,
          });
        }
        if (lastMutationSinceSnapshot !== null && unrecordedMutation === null) {
          pendingTrailingPush = { node: pushNode, afterMutation: lastMutationSinceSnapshot };
        } else {
          pendingTrailingPush = null;
        }
        hasSnapshot = true;
        unrecordedMutation = null;
        lastMutationSinceSnapshot = null;
      };

      for (const stmt of statements) {
        const guardPushNode = isPurePushHistoryGuard(stmt);
        if (guardPushNode) {
          if (stmt.type === "IfStatement") visitNestedOrExpr(stmt.test);
          handlePush(guardPushNode);
          continue;
        }

        if (stmt.type === "FunctionDeclaration") {
          visitFunction(stmt);
          continue;
        }

        const direct = extractStmtDispatch(stmt);
        if (direct) {
          walkNestedFunctionsInNode(stmt);
          const { action, node: dispatchNode } = direct;
          if (action === "PUSH_HISTORY") {
            handlePush(dispatchNode);
          } else if (isMutatingDispatchAction(action)) {
            if (DISCRETE_CALLER_SNAPSHOT_ACTIONS.has(action) && !hasSnapshot) {
              context.report({
                node: dispatchNode,
                message: `Dispatch \`PUSH_HISTORY\` BEFORE \`${action}\` so this edit is undoable.`,
              });
            }
            if (!hasSnapshot && unrecordedMutation === null) {
              unrecordedMutation = action;
            }
            lastMutationSinceSnapshot = action;
            pendingTrailingPush = null;
          }
          continue;
        }

        analyzeControlChildren(stmt, hasSnapshot);
        const fallthroughMuts = findFallthroughMutations(stmt);
        if (fallthroughMuts.length > 0) {
          if (!hasSnapshot && unrecordedMutation === null) {
            unrecordedMutation = fallthroughMuts[0];
          }
          lastMutationSinceSnapshot = fallthroughMuts[fallthroughMuts.length - 1];
          pendingTrailingPush = null;
        }
      }

      if (pendingTrailingPush !== null) {
        context.report({
          node: pendingTrailingPush.node,
          message: `PUSH_HISTORY must be dispatched BEFORE the mutation it records (found trailing PUSH_HISTORY after \`${pendingTrailingPush.afterMutation}\` with no subsequent mutation).`,
        });
      }
    };

    return {
      Program(node) {
        analyzeStatements(node.body, false);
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
    "no-off-scale-radius": noOffScaleRadius,
    "no-direct-pagetree-access": noDirectPagetreeAccess,
    "push-history-before-mutation": pushHistoryBeforeMutation,
    "no-raw-req-json-in-agent-api": noRawReqJsonInAgentApi,
  },
};

export default plugin;
