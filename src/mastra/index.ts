import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { Mastra } from '@mastra/core/mastra';
import { LibSQLStore } from '@mastra/libsql';
import { createFollowupWriter, createLeadAnalyst } from './agents';
import { config } from './config';
import { startScheduler } from './lib/scheduler';
import { appRoutes } from './routes';
import { fetchWebsiteTool } from './tools/fetch-website';
import { lookupDomainTool } from './tools/lookup-domain';
import { leadPipeline } from './workflows/lead-pipeline';

const cfg = config();
mkdirSync(cfg.dataDir, { recursive: true });

const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export const mastra = new Mastra({
  agents: {
    leadAnalyst: createLeadAnalyst(),
    followupWriter: createFollowupWriter(),
  },
  tools: { fetchWebsite: fetchWebsiteTool, lookupDomain: lookupDomainTool },
  workflows: { leadPipeline },
  storage: new LibSQLStore({
    id: 'mastra-storage',
    // Absolute path: `mastra dev` and the built server run from different cwds.
    url: `file:${path.join(cfg.dataDir, 'mastra.db')}`,
  }),
  server: {
    port: cfg.PORT,
    // In `mastra dev`, Studio moves to /studio so the demo UI can own "/".
    studioBase: '/studio',
    bodySizeLimit: 64 * 1024,
    timeout: 60_000,
    cors: false,
    apiRoutes: appRoutes(),
    middleware: [
      {
        // Mastra's built-in REST API (agents, workflows, tools) is an admin
        // surface. On a public deployment it is closed unless ADMIN_TOKEN is sent.
        path: '/api/*',
        handler: async (c, next) => {
          if (!cfg.PUBLIC_DEMO) return next();
          const auth = c.req.header('authorization') ?? '';
          if (cfg.ADMIN_TOKEN && auth === `Bearer ${cfg.ADMIN_TOKEN}`) return next();
          return c.json({ error: 'not found' }, 404);
        },
      },
      async (c, next) => {
        await next();
        if (!c.req.path.startsWith('/api') && !c.req.path.startsWith('/studio')) {
          for (const [k, v] of Object.entries(SECURITY_HEADERS)) c.header(k, v);
        }
      },
    ],
  },
});

if (!process.env.VITEST) {
  startScheduler();
  if (cfg.crmSecretIsEphemeral) {
    console.warn('[lead-qualifier] CRM_WEBHOOK_SECRET not set: signing outbound webhooks with a random per-process key.');
  }
}
