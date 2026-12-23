// The server: assembly, hardening, and startup. Kept thin - all behaviour is in
// the router; this file wires cross-cutting concerns (CORS locked to the app
// origins, a small JSON body cap, rate limits on sign-in) and
// owns the lifecycle (run migrations, seed the demo class if the DB is empty,
// listen). It exports `app` + `ready` so api.check.ts can drive it on an
// ephemeral port without a live Postgres or a fixed port.

import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { ZodError } from 'zod';
import { migrateDb, usingPglite } from './db/client';
import { db } from './db/client';
import * as t from './db/schema';
import { seed } from './db/seed';
import { assertPrivateSecret } from './http/auth';
import { router } from './http/routes';

const PORT = Number(process.env.PORT) || 4000;
const ALLOWED_ORIGINS = (
  process.env.ALLOWED_ORIGINS || 'http://localhost:8081,http://localhost:19006'
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

export const app = express();

app.use(cors({ origin: ALLOWED_ORIGINS }));
app.use(express.json({ limit: '100kb' }));

// The visitor's own address. Railway's proxy sets X-Real-IP; without it every visitor
// would share the proxy's address, and so one limit.
const visitor = (req: Request): string => {
  const ip = req.get('x-real-ip') || req.ip;
  return ip ? ipKeyGenerator(ip) : 'unknown';
};

// Two limits on /auth: failed tries on one account, and a looser one per address,
// because a whole school can share a connection. AI use has its own daily allowance
// (ai/usage.ts), and class codes a per-student limit (routes.ts).
const AUTH_WINDOW = 15 * 60 * 1000;
const tooMany = { error: 'Too many tries. Please wait 15 minutes and try again.' };
app.use(
  '/auth',
  rateLimit({ windowMs: AUTH_WINDOW, limit: 300, keyGenerator: visitor, message: tooMany }),
  rateLimit({
    windowMs: AUTH_WINDOW,
    limit: 10,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `${visitor(req)}|${String(req.body?.email ?? '').toLowerCase()}`,
    message: tooMany,
  }),
);

app.get('/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.use(router);

// Error handler (Express 5 forwards async rejections here). A failed zod parse is
// the client's fault -> 400 with the issues; anything else is ours -> 500 with a
// generic message, never the stack or a DB detail.
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    const tooLong = err.issues.some((i) => i.code === 'too_big');
    const error = tooLong
      ? 'Something here is too long. Shorten it and try again.'
      : 'invalid request';
    res.status(400).json({ error, issues: err.issues });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'internal error' });
});

/** Run migrations, and seed the demo class only in demo mode (never in
 * production). Real deployments start empty and grow through signup +
 * create-class/join; the demo seed is the "clone and run" convenience. */
export async function ready(): Promise<void> {
  if (!usingPglite || process.env.NODE_ENV === 'production') assertPrivateSecret();
  await migrateDb();
  const seedDemo = process.env.SEED_DEMO === 'true' && process.env.NODE_ENV !== 'production';
  if (!seedDemo) return;
  const [existing] = await db.select().from(t.classes).limit(1);
  if (!existing) {
    const result = await seed();
    console.log(`Seeded demo class ${result.classId} (${result.teacher} / see db/seed.ts).`);
  }
}

if (require.main === module) {
  ready()
    .then(() => {
      app.listen(PORT, () => {
        const driver = usingPglite ? 'PGlite (in-process)' : 'Postgres (DATABASE_URL)';
        console.log(`MELDA backend on http://localhost:${PORT} using ${driver}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start:', err);
      process.exit(1);
    });
}
