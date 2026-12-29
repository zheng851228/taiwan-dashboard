import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

describe('health-check watchdog workflow', () => {
  it('opens or updates one GitHub issue for key data-source outages and can close it on recovery', async () => {
    const workflow = await readFile(path.join(root, '.github/workflows/health-check.yml'), 'utf8');
    expect(workflow).toMatch(/issues:\s*write/);
    expect(workflow).toMatch(/ops-outage|資料源異常/);
    expect(workflow).toMatch(/TDX/);
    expect(workflow).toMatch(/degraded/);
    expect(workflow).toMatch(/gh issue (create|list|close|comment)/);
  });
});
