import { z } from 'zod';

const ENV_VAR = /^[A-Z][A-Z0-9_]*$/;
const envVarName = z
  .string()
  .regex(ENV_VAR, 'must be an UPPER_SNAKE_CASE environment variable name');

export const UserSchema = z
  .object({
    usernameVar: envVarName,
    passwordVar: envVarName,
    /** optional: TOTP seed or other extra secret names, all masked in output */
    extraVars: z.array(envVarName).optional(),
  })
  .strict();

export const FormSelectorsSchema = z
  .object({
    username: z.string().optional(),
    password: z.string().optional(),
    submit: z.string().optional(),
    successUrl: z.string().optional(),
  })
  .strict();

export const AuthSchema = z
  .object({
    type: z.enum(['form', 'manual-sso', 'storage-state', 'none']),
    users: z.record(z.string().regex(/^[a-z][a-z0-9_-]*$/, 'role names: lowercase, digits, - or _'), UserSchema).default({}),
    form: FormSelectorsSchema.optional(),
    /** hours before a saved session is considered stale and must be refreshed */
    sessionMaxAgeHours: z.number().positive().default(8),
  })
  .strict()
  .superRefine((a, ctx) => {
    if (a.type !== 'none' && Object.keys(a.users).length === 0) {
      ctx.addIssue({ code: 'custom', message: `auth.type "${a.type}" needs at least one user role under auth.users` });
    }
  });

export const TimeoutsSchema = z
  .object({
    navigation: z.number().int().positive().default(30000),
    element: z.number().int().positive().default(15000),
    slowLoad: z.number().int().positive().default(60000),
  })
  .strict();

export const EnvironmentSchema = z
  .object({
    name: z.string().min(1),
    baseUrl: z
      .string()
      .refine((s) => {
        try {
          const u = new URL(s);
          return u.protocol === 'http:' || u.protocol === 'https:';
        } catch {
          return false;
        }
      }, 'must be a full http(s) URL, e.g. https://uat.myapp.com')
      .transform((s) => s.replace(/\/+$/, '')),
    loginPath: z.string().startsWith('/', 'must start with "/"').default('/'),
    auth: AuthSchema,
    allowMutations: z.boolean().default(false),
    isProduction: z.boolean().default(false),
    timeouts: TimeoutsSchema.default({ navigation: 30000, element: 15000, slowLoad: 60000 }),
  })
  .strict();

export const EnvironmentsFileSchema = z
  .object({
    defaultEnv: z.string(),
    environments: z.record(z.string().regex(/^[a-z][a-z0-9_-]*$/, 'env keys: lowercase, digits, - or _'), EnvironmentSchema),
  })
  .strict()
  .superRefine((f, ctx) => {
    if (!f.environments[f.defaultEnv]) {
      ctx.addIssue({ code: 'custom', path: ['defaultEnv'], message: `defaultEnv "${f.defaultEnv}" is not defined under environments` });
    }
  });

export type EnvUser = z.infer<typeof UserSchema>;
export type Environment = z.infer<typeof EnvironmentSchema>;
export type EnvironmentsFile = z.infer<typeof EnvironmentsFileSchema>;
export type ResolvedEnvironment = Environment & { key: string };
