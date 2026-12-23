import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(new URL('../.github/workflows/valhalla-image.yml', import.meta.url), 'utf8');

describe('Valhalla image workflow', () => {
  it('does not run on a weekly schedule while GCP billing is unused', () => {
    expect(workflow).not.toMatch(/^\s*schedule:/m);
    expect(workflow).not.toMatch(/cron:/);
  });

  it('can still be started manually and on Valhalla image pull requests', () => {
    expect(workflow).toMatch(/workflow_dispatch:/);
    expect(workflow).toMatch(/pull_request:/);
    expect(workflow).toMatch(/deploy\/valhalla\/\*\*/);
  });
});
