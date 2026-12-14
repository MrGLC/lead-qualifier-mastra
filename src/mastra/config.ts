import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';

/**
 * All runtime configuration lives here and is read from the environment once.
 * Anything secret stays inside this module's consumers and is never serialised
 * into API responses (see `publicConfig()` for the safe subset).
 */
const bool = (fallback: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const int = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? fallback : Number.parseInt(v, 10)))
    .pipe(z.number().int().nonnegative());

const EnvSchema = z.object({
  PORT: int(4111),
  DATA_DIR: z.string().optional(),
  PUBLIC_BASE_URL: z.string().optional(),

  ANALYST_MODEL: z.string().default('anthropic/claude-sonnet-5-5'),
  WRITER_MODEL: z.string().default('anthropic/claude-haiku-5-5'),
  ANALYST_MAX_OUTPUT_TOKENS: int(4000),
  WRITER_MAX_OUTPUT_TOKENS: int(4000),

  AUTO_APPROVE: bool(false),
  APPROVAL_TOKEN: z.string().optional(),

  CRM_WEBHOOK_URL: z.string().optional(),
  CRM_WEBHOOK_SECRET: z.string().optional(),
  INBOUND_WEBHOOK_SECRET: z.string().optional(),

  RATE_LIMIT_RUNS: int(5),
  RATE_LIMIT_WINDOW_MINUTES: int(10),
  DAILY_RUN_CAP: int(100),
  TRUST_PROXY: bool(false),

  FOLLOWUP_DAY_MS: int(86_400_000),
  SCHEDULER_INTERVAL_MS: int(10_000),
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  EMAIL_ALLOWLIST: z.string().optional(),

  PUBLIC_DEMO: bool(false),
  ADMIN_TOKEN: z.string().optional(),
  REPO_URL: z.string().default('https://github.com/your-org/lead-qualifier-mastra'),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  dataDir: string;
  crmSecret: string;
  crmSecretIsEphemeral: boolean;
  builtinCrmUrl: string;
};

let cached: AppConfig | undefined;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.parse(env);
  const dataDir = path.resolve(parsed.DATA_DIR ?? path.join(process.cwd(), 'data'));
  const crmSecretIsEphemeral = !parsed.CRM_WEBHOOK_SECRET;
  return {
    ...parsed,
    dataDir,
    // Without a configured secret we still sign: a random per-process key keeps
    // the built-in inbox verifiable while making it obvious nothing is shared.
    crmSecret: parsed.CRM_WEBHOOK_SECRET || randomBytes(32).toString('hex'),
    crmSecretIsEphemeral,
    builtinCrmUrl: `http://127.0.0.1:${parsed.PORT}/crm/inbox`,
  };
}

export function config(): AppConfig {
  cached ??= loadConfig();
  return cached;
}

/** Test hook: swap the configuration for the rest of the process. */
export function setConfigForTests(overrides: Partial<NodeJS.ProcessEnv>): AppConfig {
  cached = loadConfig({ ...process.env, ...overrides });
  return cached;
}

/** The subset that is safe to show in the UI and /healthz. */
export function publicConfig() {
  const c = config();
  return {
    analystModel: c.ANALYST_MODEL,
    writerModel: c.WRITER_MODEL,
    autoApprove: c.AUTO_APPROVE,
    approvalRequiresToken: Boolean(c.APPROVAL_TOKEN),
    crmTarget: c.CRM_WEBHOOK_URL ? 'external' : 'built-in demo inbox',
    emailDelivery: c.RESEND_API_KEY && c.EMAIL_FROM ? 'resend' : 'simulated',
    followupDayMs: c.FOLLOWUP_DAY_MS,
    rateLimit: { runs: c.RATE_LIMIT_RUNS, windowMinutes: c.RATE_LIMIT_WINDOW_MINUTES },
    dailyRunCap: c.DAILY_RUN_CAP,
    repoUrl: c.REPO_URL,
  };
}
