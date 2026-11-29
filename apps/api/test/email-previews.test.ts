/**
 * Renders every template with its sample data to docs/billing/email-previews/<template>.html (logo inline as data:)
 * and .txt. Runs only when asked: EMAIL_PREVIEWS=1 npx vitest run test/email-previews.test.ts
 * The previews are committed so reviewers see every mail without running anything.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../src/config.js';
import { renderEmail, TEMPLATE_NAMES } from '../src/lib/email/index.js';
import { SAMPLE_DATA } from '../src/lib/email/templates/samples.js';
import { LOGO_PNG_BASE64 } from '../src/lib/email/templates/logo.js';

const OUT = path.join(REPO_ROOT, 'docs/billing/email-previews');
const ctx = { logoSrc: `data:image/png;base64,${LOGO_PNG_BASE64}`, supportEmail: 'support@timesync.test', supportPhone: '+91 80 0000 0000', production: true };

describe.runIf(process.env.EMAIL_PREVIEWS === '1')('e-mail previews', () => {
  it('writes one HTML and one text preview per template, and an index', () => {
    fs.mkdirSync(OUT, { recursive: true });
    const rows: string[] = [];
    for (const t of TEMPLATE_NAMES) {
      const r = renderEmail(t, SAMPLE_DATA[t], ctx);
      fs.writeFileSync(path.join(OUT, `${t}.html`), r.html);
      fs.writeFileSync(path.join(OUT, `${t}.txt`), `Subject: ${r.subject}\n\n${r.text}`);
      rows.push(`<tr><td><a href="${t}.html">${t}</a></td><td>${r.subject.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</td><td><a href="${t}.txt">text</a></td></tr>`);
    }
    fs.writeFileSync(
      path.join(OUT, 'index.html'),
      `<!DOCTYPE html><meta charset="utf-8"><title>TimeSync e-mail previews</title><style>body{font:14px system-ui;margin:24px}td{padding:4px 12px;border-bottom:1px solid #ddd}</style><h1>TimeSync e-mail previews</h1><p>Sample data from apps/api/src/lib/email/templates/samples.ts.</p><table>${rows.join('')}</table>\n`,
    );
    expect(fs.readdirSync(OUT).filter((f) => f.endsWith('.html'))).toHaveLength(TEMPLATE_NAMES.length + 1);
  });
});
