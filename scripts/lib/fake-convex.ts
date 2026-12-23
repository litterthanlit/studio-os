/**
 * Minimal in-memory Convex runtime for proofs: runs real `convex/*.ts` query and
 * mutation handlers (`fn._handler(ctx, args)`) against an in-memory database with
 * the index-equality, order, filter and first/unique/collect semantics those
 * handlers use. Not a Convex replacement — enough to prove access paths and
 * data rules offline (no deployment reachable from proof environments).
 *
 * `@convex-dev/auth/server` is ESM-only and does not resolve under tsx's CJS
 * loader, so `installConvexAuthStub()` maps it to a stub whose `getAuthUserId`
 * matches the real one: identity.subject is "<userId>|<sessionId>".
 */
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-this-alias */
import Module from "node:module";
import { join } from "node:path";
import { getFunctionName } from "convex/server";

let stubInstalled = false;

export function installConvexAuthStub(): void {
  if (stubInstalled) return;
  stubInstalled = true;
  const stubPath = join(__dirname, "convex-auth-server-stub.ts");
  const mod = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
  const original = mod._resolveFilename;
  mod._resolveFilename = function (request: string, ...rest: unknown[]) {
    if (request === "@convex-dev/auth/server") return stubPath;
    return original.call(this, request, ...rest);
  };
}

type Doc = Record<string, any> & { _id: string; _creationTime: number };

type Constraint = { field: string; op: "eq" | "gte" | "lte" | "gt" | "lt"; value: unknown };

function eqBuilder(constraints: Constraint[]) {
  const push = (op: Constraint["op"]) => (field: string, value: unknown) => {
    constraints.push({ field, op, value });
    return builder;
  };
  const builder: any = {
    eq: push("eq"),
    gte: push("gte"),
    lte: push("lte"),
    gt: push("gt"),
    lt: push("lt"),
  };
  return builder;
}

function matchesConstraint(doc: Doc, c: Constraint): boolean {
  const actual = doc[c.field];
  if (c.op === "eq") return actual === c.value;
  if (c.op === "gte") return actual >= (c.value as any);
  if (c.op === "lte") return actual <= (c.value as any);
  if (c.op === "gt") return actual > (c.value as any);
  return actual < (c.value as any);
}

function filterExpr(q: any) {
  return q;
}

const filterBuilder = {
  field: (name: string) => ({ __field: name }),
  eq: (a: any, b: any) => (doc: Doc) => resolve(doc, a) === resolve(doc, b),
  neq: (a: any, b: any) => (doc: Doc) => resolve(doc, a) !== resolve(doc, b),
  and: (...fns: any[]) => (doc: Doc) => fns.every((fn) => fn(doc)),
  or: (...fns: any[]) => (doc: Doc) => fns.some((fn) => fn(doc)),
};

const TABLE_INDEX_FIELDS: Record<string, Record<string, string[]>> = {
  publishedExportMeta: {
    by_owner: ["ownerId", "createdAt"],
    by_owner_active_created_id: ["ownerId", "isActive", "createdAt", "publicId"],
  },
  publishedExports: {
    by_owner_active_meta_created_id: ["ownerId", "isActive", "hasMeta", "createdAt", "publicId"],
  },
  canvasSnapshots: {
    by_document_revision: ["canvasDocumentId", "revision"],
  },
  designBriefs: {
    by_project_version: ["projectId", "version"],
  },
  embedTickets: {
    by_expires_at: ["expiresAt"],
  },
  embedSessionScopes: {
    by_expires_at: ["expiresAt"],
  },
  inspirationImages: {
    by_status_score: ["curationStatus", "scoreOverall"],
  },
  evalLabels: {
    by_pair: ["pairId"],
    by_labeler_pair: ["labelerId", "pairId"],
  },
};

function valueRank(v: unknown): number {
  if (v === undefined) return 0;
  if (v === null) return 1;
  if (typeof v === "boolean") return 2;
  if (typeof v === "number") return 3;
  if (typeof v === "string") return 4;
  return 5;
}

function compareConvexValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  const ra = valueRank(a);
  const rb = valueRank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : 1;
  return 0;
}

function resolve(doc: Doc, operand: any) {
  return operand && typeof operand === "object" && "__field" in operand ? doc[operand.__field] : operand;
}

export type ScheduledJob = {
  id: string;
  delayMs: number;
  name: string;
  args: Record<string, unknown>;
};

export type QueryLogEntry = {
  table: string;
  index: string | null;
  constraints: Constraint[];
  filterCount: number;
  direction: "asc" | "desc";
  op: "collect" | "take" | "first" | "unique";
  limit?: number;
  returnedCount: number;
};

export class FakeConvex {
  private tables = new Map<string, Map<string, Doc>>();
  private counter = 0;
  private clock = 1_700_000_000_000;
  private scheduledHandlers = new Map<string, (ctx: any, args: any) => Promise<any>>();
  identity: { subject: string; tokenIdentifier: string; email?: string } | null = null;
  storage = new Map<string, { contentType: string; size: number; url: string }>();
  scheduled: ScheduledJob[] = [];
  autoFlushScheduled = true;
  queryLog: QueryLogEntry[] = [];
  dbGetCount = 0;

  resetTelemetry() {
    this.queryLog = [];
    this.dbGetCount = 0;
  }

  now() {
    return ++this.clock;
  }

  table(name: string): Map<string, Doc> {
    if (!this.tables.has(name)) this.tables.set(name, new Map());
    return this.tables.get(name)!;
  }

  rows(name: string): Doc[] {
    return [...this.table(name).values()];
  }

  insertRaw(table: string, doc: Record<string, unknown>): string {
    const _id = `${table}:${(++this.counter).toString(36)}`;
    this.table(table).set(_id, { ...doc, _id, _creationTime: this.now() } as Doc);
    return _id;
  }

  private find(id: string): { table: string; doc: Doc } | null {
    const table = id.split(":")[0]!;
    const doc = this.tables.get(table)?.get(id);
    return doc ? { table, doc } : null;
  }

  /** Sign in as a user id (null signs out). */
  as(userId: string | null, sessionId = "session") {
    this.identity = userId ? { subject: `${userId}|${sessionId}`, tokenIdentifier: `test|${userId}` } : null;
    return this;
  }

  registerScheduledHandler(name: string, fn: unknown) {
    const handler =
      typeof fn === "function"
        ? (fn as (ctx: any, args: any) => Promise<any>)
        : (fn as { _handler?: (ctx: any, args: any) => Promise<any> })._handler;
    if (!handler) throw new Error(`registerScheduledHandler: ${name} has no handler`);
    this.scheduledHandlers.set(name, handler);
  }

  private async resolveScheduledHandler(name: string): Promise<(ctx: any, args: any) => Promise<any>> {
    const cached = this.scheduledHandlers.get(name);
    if (cached) return cached;
    const colonAt = name.indexOf(":");
    if (colonAt <= 0) throw new Error(`Invalid scheduled function name: ${name}`);
    const modulePath = name.slice(0, colonAt);
    const exportName = name.slice(colonAt + 1);
    const mod = await import(join(__dirname, "../../convex", `${modulePath}.ts`));
    const fn = mod[exportName];
    const handler = fn?._handler;
    if (typeof handler !== "function") {
      throw new Error(`Scheduled function ${name} has no _handler`);
    }
    this.scheduledHandlers.set(name, handler);
    return handler;
  }

  async flushScheduled(maxDelayMs = 0): Promise<number> {
    const savedIdentity = this.identity;
    this.identity = null;
    let executed = 0;
    try {
      while (executed < 100) {
        const idx = this.scheduled.findIndex((job) => job.delayMs <= maxDelayMs);
        if (idx === -1) break;
        const [job] = this.scheduled.splice(idx, 1);
        if (!job) break;
        const handler = await this.resolveScheduledHandler(job.name);
        await handler(this.ctx(), job.args);
        executed++;
      }
    } finally {
      this.identity = savedIdentity;
    }
    return executed;
  }

  ctx(): any {
    const self = this;
    const db = {
      get: async (id: string) => {
        self.dbGetCount += 1;
        return self.find(id)?.doc ?? null;
      },
      insert: async (table: string, doc: Record<string, unknown>) => self.insertRaw(table, strip(doc)),
      patch: async (id: string, patch: Record<string, unknown>) => {
        const found = self.find(id);
        if (!found) throw new Error(`patch: ${id} not found`);
        const next: Doc = { ...found.doc };
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) delete next[key];
          else next[key] = value;
        }
        found.doc && self.table(found.table).set(id, next);
      },
      replace: async (id: string, doc: Record<string, unknown>) => {
        const found = self.find(id);
        if (!found) throw new Error(`replace: ${id} not found`);
        self.table(found.table).set(id, { ...strip(doc), _id: id, _creationTime: found.doc._creationTime } as Doc);
      },
      delete: async (id: string) => {
        const found = self.find(id);
        if (found) self.table(found.table).delete(id);
      },
      query: (table: string) => self.queryBuilder(table),
      system: {
        get: async (id: string) => {
          const entry = self.storage.get(id);
          return entry ? { _id: id, contentType: entry.contentType, size: entry.size } : null;
        },
      },
    };
    return {
      db,
      auth: { getUserIdentity: async () => self.identity },
      storage: {
        generateUploadUrl: async () => "https://fake.convex/upload",
        getUrl: async (id: string) => self.storage.get(id)?.url ?? null,
        delete: async (id: string) => void self.storage.delete(id),
      },
      scheduler: {
        runAfter: async (delayMs: number, fnRef: unknown, args: Record<string, unknown> = {}) => {
          const id = `_scheduled_functions:${(++self.counter).toString(36)}`;
          const name = typeof fnRef === "string" ? fnRef : getFunctionName(fnRef as any);
          self.scheduled.push({ id, delayMs, name, args });
          return id;
        },
      },
    };
  }

  private queryBuilder(table: string) {
    const constraints: Constraint[] = [];
    const predicates: Array<(doc: Doc) => boolean> = [];
    let indexName: string | null = null;
    let direction: "asc" | "desc" = "asc";
    const run = () => {
      const indexFields = indexName ? TABLE_INDEX_FIELDS[table]?.[indexName] : undefined;
      const docs = this.rows(table)
        .filter((doc) => constraints.every((c) => matchesConstraint(doc, c)))
        .filter((doc) => predicates.every((p) => p(doc)))
        .sort((a, b) => {
          if (indexFields) {
            for (const field of indexFields) {
              const cmp = compareConvexValues(a[field], b[field]);
              if (cmp !== 0) return cmp;
            }
          }
          return a._creationTime - b._creationTime;
        });
      return direction === "desc" ? docs.reverse() : docs;
    };
    const builder: any = {
      withIndex: (name: string, fn?: (q: any) => any) => {
        indexName = name;
        if (fn) fn(eqBuilder(constraints));
        return builder;
      },
      filter: (fn: (q: any) => any) => {
        predicates.push(fn(filterExpr(filterBuilder)));
        return builder;
      },
      order: (dir: "asc" | "desc") => {
        direction = dir;
        return builder;
      },
      collect: async () => {
        const docs = run();
        this.queryLog.push({
          table,
          index: indexName,
          constraints: [...constraints],
          filterCount: predicates.length,
          direction,
          op: "collect",
          returnedCount: docs.length,
        });
        return docs;
      },
      take: async (n: number) => {
        const docs = run().slice(0, n);
        this.queryLog.push({
          table,
          index: indexName,
          constraints: [...constraints],
          filterCount: predicates.length,
          direction,
          op: "take",
          limit: n,
          returnedCount: docs.length,
        });
        return docs;
      },
      first: async () => {
        const doc = run()[0] ?? null;
        this.queryLog.push({
          table,
          index: indexName,
          constraints: [...constraints],
          filterCount: predicates.length,
          direction,
          op: "first",
          returnedCount: doc ? 1 : 0,
        });
        return doc;
      },
      unique: async () => {
        const docs = run();
        this.queryLog.push({
          table,
          index: indexName,
          constraints: [...constraints],
          filterCount: predicates.length,
          direction,
          op: "unique",
          returnedCount: docs.length,
        });
        if (docs.length > 1) throw new Error(`unique: ${docs.length} rows in ${table}`);
        return docs[0] ?? null;
      },
    };
    return builder;
  }

  /** Run a registered query/mutation handler with the current identity. */
  async run<T = any>(fn: unknown, args: Record<string, unknown>): Promise<T> {
    const handler = (fn as { _handler?: (ctx: unknown, args: unknown) => Promise<T> })._handler;
    if (!handler) throw new Error("not a registered Convex function");
    const result = await handler(this.ctx(), args);
    if (this.autoFlushScheduled) {
      await this.flushScheduled(0);
    }
    return result;
  }

  /** Expect a handler to throw; returns the error message. */
  async fails(fn: unknown, args: Record<string, unknown>): Promise<string> {
    try {
      await this.run(fn, args);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    throw new Error("expected the call to fail");
  }
}

function strip(doc: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined));
}

/** Seed a user + project owned by that user. */
export function seedOwner(db: FakeConvex, name: string) {
  const userId = db.insertRaw("users", { name, email: `${name}@example.com`, status: "active" });
  const projectId = db.insertRaw("projects", {
    ownerId: userId,
    name: `${name}'s project`,
    slug: `${name}-project`,
    color: "#4B57DB",
    visibility: "private",
    status: "active",
    createdAt: db.now(),
    updatedAt: db.now(),
  });
  return { userId, projectId };
}
