import { z } from 'zod';

export const CHECK_TYPES = [
  'visible', 'not_visible', 'text_equals', 'text_contains', 'value_equals', 'count_equals',
  'url_matches', 'enabled', 'disabled', 'checked', 'unchecked', 'dialog_appears',
  'download_succeeds', 'matches_reference', 'loads_within', 'custom',
] as const;
export type CheckType = (typeof CHECK_TYPES)[number];

/** Which fields each check type needs. Enforced by the linter (not the schema) so problems become NEEDS_CLARIFICATION, not crashes. */
export const CHECK_REQUIREMENTS: Record<CheckType, { target: boolean; value?: 'any' | 'number'; reference?: boolean; ms?: boolean }> = {
  visible: { target: true },
  not_visible: { target: true },
  text_equals: { target: true, value: 'any' },
  text_contains: { target: true, value: 'any' },
  value_equals: { target: true, value: 'any' },
  count_equals: { target: true, value: 'number' },
  url_matches: { target: true },
  enabled: { target: true },
  disabled: { target: true },
  checked: { target: true },
  unchecked: { target: true },
  dialog_appears: { target: true },
  download_succeeds: { target: true },
  matches_reference: { target: true, reference: true },
  loads_within: { target: true, ms: true },
  custom: { target: true }, // target = the exact observable outcome in words; agent must report what it saw
};

const scalar = z.union([z.string(), z.number(), z.boolean()]);

export const ExpectedSchema = z
  .object({
    id: z.string().regex(/^E\d+$/, 'expected ids look like E1, E2 ...'),
    check: z.enum(CHECK_TYPES),
    target: z.string().optional(),
    value: scalar.optional(),
    reference: z.string().optional(),
    ms: z.number().int().positive().optional(),
    description: z.string().optional(),
  })
  .strict();

export const CaseSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/, 'letters, digits, - and _ only (e.g. LOGIN-001)'),
    title: z.string().min(1),
    suite: z.string().min(1),
    tags: z.array(z.string()).default([]),
    priority: z.enum(['high', 'medium', 'low']).default('medium'),
    role: z.string().default('none'),
    mutates: z.boolean().default(false),
    automation: z.enum(['agent', 'scripted']).default('agent'),
    specPath: z.string().nullable().default(null),
    preconditions: z.array(z.string()).default([]),
    data: z.string().nullable().optional(),
    steps: z.array(z.string().min(1)).min(1, 'at least one step is required'),
    expected: z.array(ExpectedSchema).min(1, 'at least one expected check is required'),
    cleanup: z.array(z.string()).default([]),
  })
  .strict();

export type Expected = z.infer<typeof ExpectedSchema>;
export type TestCase = z.infer<typeof CaseSchema> & { notes: string; file: string };
