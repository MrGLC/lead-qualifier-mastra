/**
 * Map the shapes real form tools send into one flat lead object.
 *
 * Supported:
 *  - flat JSON:            { name, email, company, website, message, source }
 *  - wrapped:              { data | fields | lead | contact: { ... } }
 *  - Typeform webhooks:    { form_response: { answers: [...], hidden: {...} } }
 * Common aliases (full_name, company_name, url, comments, utm_source, ...) are
 * folded in. Validation happens afterwards with RawLeadSchema.
 */

type Json = Record<string, unknown>;

const ALIASES: Record<string, string[]> = {
  name: ['name', 'full_name', 'fullname', 'fullName', 'contact_name', 'your_name'],
  firstName: ['first_name', 'firstname', 'firstName', 'given_name'],
  lastName: ['last_name', 'lastname', 'lastName', 'family_name'],
  email: ['email', 'email_address', 'emailAddress', 'work_email', 'business_email'],
  company: ['company', 'company_name', 'companyName', 'organization', 'organisation', 'business'],
  website: ['website', 'company_website', 'url', 'site', 'domain', 'web'],
  message: ['message', 'comments', 'comment', 'notes', 'description', 'how_can_we_help', 'details'],
  title: ['title', 'job_title', 'jobTitle', 'role', 'position'],
  source: ['source', 'utm_source', 'lead_source', 'channel'],
};

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined);

function pick(obj: Json, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = str(obj[k]);
    if (v && v.trim()) return v;
  }
  return undefined;
}

function fromTypeform(form: Json): Json {
  const out: Json = {};
  const answers = Array.isArray(form.answers) ? form.answers : [];
  for (const a of answers) {
    if (!isObj(a)) continue;
    const field = isObj(a.field) ? a.field : {};
    const ref = String(field.ref ?? field.id ?? '').toLowerCase();
    const value = str(a.email) ?? str(a.url) ?? str(a.text) ?? str(a.phone_number) ?? str(a.number);
    if (!value) continue;
    const key = Object.keys(ALIASES).find((k) => ALIASES[k].some((alias) => alias.toLowerCase() === ref)) ?? null;
    if (key) out[key] ??= value;
    else if (a.type === 'email') out.email ??= value;
    else if (a.type === 'url') out.website ??= value;
    else if (a.type === 'long_text') out.message ??= value;
  }
  const hidden = isObj(form.hidden) ? form.hidden : {};
  out.source ??= pick(hidden, ALIASES.source) ?? 'typeform';
  return out;
}

export function mapInboundPayload(body: unknown): Json {
  if (!isObj(body)) return {};
  let src: Json = body;
  if (isObj(body.form_response)) src = fromTypeform(body.form_response);
  else for (const wrapper of ['data', 'fields', 'lead', 'contact']) if (isObj(body[wrapper])) src = { ...body, ...(body[wrapper] as Json) };

  const first = pick(src, ALIASES.firstName);
  const last = pick(src, ALIASES.lastName);
  const name = pick(src, ALIASES.name) ?? ([first, last].filter(Boolean).join(' ') || undefined);

  const out: Json = {
    name,
    email: pick(src, ALIASES.email),
    company: pick(src, ALIASES.company),
    website: pick(src, ALIASES.website),
    message: pick(src, ALIASES.message),
    title: pick(src, ALIASES.title),
    source: pick(src, ALIASES.source),
  };
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}
