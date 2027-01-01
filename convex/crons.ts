import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
  "purge expired oauth and presence",
  { hours: 1 },
  internal.maintenance.purgeExpiredOAuthAndPresence,
  {},
);

crons.interval(
  "purge expired rate limit buckets",
  { hours: 6 },
  internal.maintenance.purgeExpiredRateLimitBuckets,
  {},
);

crons.interval(
  "purge expired embed tickets",
  { hours: 1 },
  internal.embedSessions.purgeExpiredTickets,
  {},
);

crons.interval(
  "purge old feedback",
  { hours: 24 },
  internal.feedback.purgeOld,
  {},
);

export default crons;
