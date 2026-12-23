// Request validation at every write boundary. These schemas are the runtime
// guard; the compile-time shapes are the DTOs in melda-shared/contract, and the
// two are kept deliberately in lockstep (a schema per Create*/Submit*/Record*
// request). A failed parse throws a ZodError, which Express 5 forwards to the
// error handler in server.ts and becomes a 400 - routes never see bad input.

import { z } from 'zod';

// Every text and list has a ceiling, generous for real lessons: it bounds what one
// request can store, and what the AI routes can be made to pay for.
const id = z.string().min(1).max(100);
const topic = z.string().min(1).max(200);
const title = z.string().min(1).max(300);
const gradeLevel = z.string().max(60).optional();
const longText = z.string().max(20_000);
/** Text only the AI reads: cut to size rather than refused, since it is background. */
const context = (max: number) => z.string().transform((s) => s.slice(0, max));
/** Most lesson text sent along with one student question, in characters. */
export const AI_CONTEXT_MAX = 12_000;

const role = z.enum(['teacher', 'student']);
const sectionKind = z.enum(['explanation', 'example', 'activity', 'check']);
const adaptationMode = z.enum([
  'simpler',
  'detailed',
  'example',
  'visual',
  'practice',
  'reexplain',
  'custom',
]);
const signalType = z.enum([
  'QUESTION_STRUGGLE',
  'CONCEPT_REVISIT',
  'REQUEST_SIMPLER',
  'REQUEST_ALTERNATIVE_EXPLANATION',
  'ACTIVITY_PERFORMANCE',
  'ASSIGNMENT_PERFORMANCE',
  'INCORRECT_PATTERN',
  'TIME_ON_SECTION',
  'RESOURCE_ENGAGEMENT',
  'SUBMISSION_TIMESTAMP',
]);

// --- auth --------------------------------------------------------------------

export const loginSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(1).max(200),
  role,
});

export const signupSchema = z.object({
  email: z.email().max(254),
  password: z.string().min(6).max(200),
  name: z.string().min(1).max(120),
  role,
});

// --- teacher CREATE ----------------------------------------------------------

export const createLessonSchema = z.object({
  topic,
  gradeLevel,
  title,
  summary: z.string().max(5_000),
  sections: z
    .array(z.object({ title, kind: sectionKind, body: longText }))
    .min(1)
    .max(40),
  publish: z.boolean().optional(),
});

export const createAssignmentSchema = z.object({
  topic,
  title,
  lessonId: id.optional(),
  dueAt: z.string().min(1).max(40),
  questions: z
    .array(
      z.object({
        prompt: z.string().min(1).max(2_000),
        choices: z.array(z.string().max(1_000)).min(2).max(10),
        correctIndex: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(50),
});

export const createAdaptationSchema = z.object({
  sectionId: id,
  conceptId: id,
  mode: adaptationMode,
  body: longText.min(1),
});

// --- classes (production multi-tenancy: teachers create, students join) ------

export const createClassSchema = z.object({
  name: z.string().min(1).max(120),
  subject: z.string().max(120).optional(),
});

export const joinClassSchema = z.object({
  code: z.string().min(1).max(20),
});

// --- student EXPERIENCE ------------------------------------------------------

export const submitAssignmentSchema = z.object({
  selections: z.record(z.string(), z.number().int()),
});

export const recordSignalSchema = z.object({
  type: signalType,
  conceptId: id.optional(),
  lessonId: id.optional(),
  sectionId: id.optional(),
  value: z.number().optional(),
  note: z.string().max(2_000).optional(),
});

// --- AI proxy ----------------------------------------------------------------

export const draftLessonSchema = z.object({
  topic,
  gradeLevel,
  notes: z.string().max(2_000).optional(),
});

export const draftQuizSchema = z.object({
  topic,
  gradeLevel,
  count: z.number().int().min(1).max(10).optional(),
});

export const adaptSectionSchema = z.object({
  conceptName: topic,
  sectionTitle: title,
  originalBody: context(8_000),
  mode: adaptationMode,
  customInstruction: z.string().max(1_000).optional(),
  strugglePct: z.number().optional(),
  priorAdaptations: z
    .array(context(1_500))
    .transform((a) => a.slice(-6))
    .optional(),
});

// A student asking about a lesson they're reading. sectionId narrows the framing;
// the question is length-capped so the proxied prompt can't be used as free tokens.
export const askSchema = z.object({
  lessonId: id,
  sectionId: id.optional(),
  question: z.string().min(1).max(1000),
});
