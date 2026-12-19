/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as agentTokens from "../agentTokens.js";
import type * as approvals from "../approvals.js";
import type * as assets from "../assets.js";
import type * as auth from "../auth.js";
import type * as authHelpers from "../authHelpers.js";
import type * as authPolicy from "../authPolicy.js";
import type * as authorization from "../authorization.js";
import type * as canvasPresence from "../canvasPresence.js";
import type * as captureSchema from "../captureSchema.js";
import type * as captures from "../captures.js";
import type * as componentDecisions from "../componentDecisions.js";
import type * as componentPreparationSchema from "../componentPreparationSchema.js";
import type * as componentPreparations from "../componentPreparations.js";
import type * as crons from "../crons.js";
import type * as designMemory from "../designMemory.js";
import type * as designState from "../designState.js";
import type * as embedSessions from "../embedSessions.js";
import type * as evals from "../evals.js";
import type * as generationRuns from "../generationRuns.js";
import type * as githubRepos from "../githubRepos.js";
import type * as http from "../http.js";
import type * as inspiration from "../inspiration.js";
import type * as inspirationAdmin from "../inspirationAdmin.js";
import type * as inspirationAdminActions from "../inspirationAdminActions.js";
import type * as maintenance from "../maintenance.js";
import type * as modelCalls from "../modelCalls.js";
import type * as oauth from "../oauth.js";
import type * as projects from "../projects.js";
import type * as providerSecurity from "../providerSecurity.js";
import type * as providerTokens from "../providerTokens.js";
import type * as publicContent from "../publicContent.js";
import type * as references from "../references.js";
import type * as users from "../users.js";
import type * as waitlist from "../waitlist.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  agentTokens: typeof agentTokens;
  approvals: typeof approvals;
  assets: typeof assets;
  auth: typeof auth;
  authHelpers: typeof authHelpers;
  authPolicy: typeof authPolicy;
  authorization: typeof authorization;
  canvasPresence: typeof canvasPresence;
  captureSchema: typeof captureSchema;
  captures: typeof captures;
  componentDecisions: typeof componentDecisions;
  componentPreparationSchema: typeof componentPreparationSchema;
  componentPreparations: typeof componentPreparations;
  crons: typeof crons;
  designMemory: typeof designMemory;
  designState: typeof designState;
  embedSessions: typeof embedSessions;
  evals: typeof evals;
  generationRuns: typeof generationRuns;
  githubRepos: typeof githubRepos;
  http: typeof http;
  inspiration: typeof inspiration;
  inspirationAdmin: typeof inspirationAdmin;
  inspirationAdminActions: typeof inspirationAdminActions;
  maintenance: typeof maintenance;
  modelCalls: typeof modelCalls;
  oauth: typeof oauth;
  projects: typeof projects;
  providerSecurity: typeof providerSecurity;
  providerTokens: typeof providerTokens;
  publicContent: typeof publicContent;
  references: typeof references;
  users: typeof users;
  waitlist: typeof waitlist;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
