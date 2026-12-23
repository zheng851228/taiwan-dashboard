import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { valhallaEngines } from '../worker/src/valhalla.js';

function stripJsonc(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

function readWrangler() {
  return JSON.parse(stripJsonc(readFileSync(new URL('../worker/wrangler.jsonc', import.meta.url), 'utf8')));
}

describe('production Valhalla config', () => {
  it('routes production through the public Valhalla server without a self-hosted primary', () => {
    const wrangler = readWrangler();
    const production = wrangler.env.production.vars;
    expect(production.VALHALLA_BASE_URL).toBe('https://valhalla1.openstreetmap.de');
    expect(production.VALHALLA_PRIMARY_URL).toBeUndefined();
    expect(valhallaEngines(production).map((engine) => engine.id)).toEqual(['valhalla1.openstreetmap.de']);
  });

  it('keeps the public fallback URL in the default and staging configs', () => {
    const wrangler = readWrangler();
    expect(wrangler.vars.VALHALLA_BASE_URL).toBe('https://valhalla1.openstreetmap.de');
    expect(wrangler.env.staging.vars.VALHALLA_BASE_URL).toBe('https://valhalla1.openstreetmap.de');
    expect(wrangler.env.staging.vars.VALHALLA_PRIMARY_URL).toBeUndefined();
  });
});

describe('Valhalla image workflow', () => {
  it('does not run on a weekly schedule, but can still be started manually or by PRs', () => {
    const workflow = readFileSync(new URL('../.github/workflows/valhalla-image.yml', import.meta.url), 'utf8');
    expect(workflow).not.toMatch(/^\s*schedule:/m);
    expect(workflow).toMatch(/^\s*workflow_dispatch:/m);
    expect(workflow).toMatch(/^\s*pull_request:/m);
  });
});
