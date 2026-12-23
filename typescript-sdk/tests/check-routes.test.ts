import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../scripts/check-routes.mjs', import.meta.url));

describe('OpenAPI route check', () => {
  it('handles optional query strings and reports undocumented methods', () => {
    const dir = mkdtempSync(join(tmpdir(), 'synmerco-sdk-routes-'));
    try {
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src/index.ts'), [
        "this.request('GET', `/v1/items${qs ? '?' + qs : ''}`);",
        "this.request('GET', `/v1/items/${id}`);",
      ].join('\n'));
      const specPath = join(dir, 'openapi.json');
      const paths: Record<string, Record<string, object>> = {
        '/v1/items': { get: {} },
        '/v1/items/{id}': { get: {} },
      };
      writeFileSync(specPath, JSON.stringify({ paths }));
      const run = () => spawnSync(process.execPath, [script], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, SYNMERCO_OPENAPI_SPEC: specPath },
      });

      expect(run().status).toBe(0);
      paths['/v1/items/{id}'] = { post: {} };
      writeFileSync(specPath, JSON.stringify({ paths }));
      const failed = run();
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain('GET /v1/items/X');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
