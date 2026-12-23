// The ceiling on the AI bill. Every paid call is claimed here first, against a daily
// allowance per person and one for the whole app. Counts live in the database so a
// restart or deploy can't hand out a fresh allowance.

import { and, eq, lt, sql } from 'drizzle-orm';
import type { NarrateInsightInput, Role } from 'melda-shared';
import { db } from '../db/client';
import { aiUsage } from '../db/schema';
import { MockAIService } from './MockAIService';
import { ai } from './index';
import type { StudentAIService } from './student';

/** A daily limit from the environment. 0 is a real value: it switches the AI off. */
const limitFrom = (name: string, fallback: number): number => {
  const raw = process.env[name]?.trim();
  const n = raw ? Number(raw) : fallback;
  return Number.isFinite(n) ? n : fallback;
};

const personalLimit = (role: Role): number =>
  role === 'teacher' ? limitFrom('AI_DAILY_TEACHER', 60) : limitFrom('AI_DAILY_STUDENT', 30);

/**
 * Claim one AI call for today (UTC). Null when allowed, or the reason it is not.
 * Known limit: calls landing together can overshoot the app-wide cap by a few,
 * because the total is read before the claim. The personal limit is exact.
 */
export async function claimAiCall(user: { id: string; role: Role }): Promise<string | null> {
  const day = new Date().toISOString().slice(0, 10);
  const [{ total }] = await db
    .select({ total: sql<number>`coalesce(sum(${aiUsage.calls}), 0)::int` })
    .from(aiUsage)
    .where(eq(aiUsage.day, day));
  if (total >= limitFrom('AI_DAILY_TOTAL', 1000)) {
    return 'MELDA has reached its AI limit for today. Please try again tomorrow.';
  }

  const limit = personalLimit(user.role);
  const mine = and(eq(aiUsage.day, day), eq(aiUsage.userId, user.id));
  await db.insert(aiUsage).values({ day, userId: user.id, calls: 0 }).onConflictDoNothing();
  const claimed = await db
    .update(aiUsage)
    .set({ calls: sql`${aiUsage.calls} + 1` })
    .where(and(mine, lt(aiUsage.calls, limit)))
    .returning({ calls: aiUsage.calls });
  return claimed.length
    ? null
    : "You've used all your AI help for today. Please try again tomorrow.";
}

const plain = new MockAIService({ latencyMs: 0 });
const written = new Map<string, string>();
const REMEMBERED = 500;

/**
 * The dashboard summary, written by the AI once per set of numbers and reused until
 * they change. Known limit: remembered in memory, so each server keeps its own copy.
 */
export async function narrate(
  user: { id: string; role: Role },
  input: NarrateInsightInput,
  service: StudentAIService = ai,
): Promise<string> {
  const fallback = await plain.narrateInsight(input);
  if (input.topStrugglePct <= 0) return fallback;
  const key = JSON.stringify(input);
  const known = written.get(key);
  if (known) return known;
  if (await claimAiCall(user)) return fallback;

  const text = await service.narrateInsight(input);
  // A failed call answers with the plain wording; don't remember that, so the next
  // load tries again.
  if (text !== fallback) {
    if (written.size >= REMEMBERED) written.delete(written.keys().next().value!);
    written.set(key, text);
  }
  return text;
}
