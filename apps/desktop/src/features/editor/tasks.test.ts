// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import {
  denoTasks,
  justRecipes,
  makeTargets,
  nodeRunner,
  packageJsonTasks,
  taskCommandLine,
  tasksOf,
} from './tasks';

describe('tasks', () => {
  it('reads package.json scripts with the project’s package manager', () => {
    expect(nodeRunner(new Set(['pnpm-lock.yaml']))).toBe('pnpm run');
    expect(nodeRunner(new Set(['yarn.lock']))).toBe('yarn run');
    expect(nodeRunner(new Set(['bun.lock']))).toBe('bun run');
    expect(nodeRunner(new Set())).toBe('npm run');
    const tasks = packageJsonTasks(
      JSON.stringify({
        scripts: { build: 'vite build', 'test:e2e': 'playwright test', 'a b': 'x', n: 1 },
      }),
      'pnpm run',
    );
    expect(tasks.map((t) => t.command)).toEqual([
      'pnpm run build',
      'pnpm run test:e2e',
      "pnpm run 'a b'",
    ]);
    expect(tasks[0]?.detail).toBe('vite build');
    expect(packageJsonTasks('{not json', 'npm run')).toEqual([]);
    expect(packageJsonTasks('[]', 'npm run')).toEqual([]);
  });

  it('reads Makefile targets', () => {
    const mk = [
      '.PHONY: all test',
      'CC := gcc',
      'VERSION ?= 1',
      'all: build test',
      'build:',
      '\t$(CC) main.c',
      'test lint: build',
      '%.o: %.c',
      'install::',
      'dist/app.tar.gz: build',
    ].join('\n');
    expect(makeTargets(mk)).toEqual(['all', 'build', 'test', 'lint', 'dist/app.tar.gz']);
  });

  it('reads justfile recipes, not private ones', () => {
    const just = [
      'set shell := ["bash", "-c"]',
      'default: build',
      'build target="debug":',
      '  cargo build',
      '_helper:',
      '[private]',
      'secret:',
      '@quiet arg:',
      'alias b := build',
    ].join('\n');
    expect(justRecipes(just)).toEqual(['default', 'build', 'quiet']);
  });

  it('reads deno tasks', () => {
    expect(
      denoTasks('// comment\n{ "tasks": { "dev": "deno run -A main.ts" } }', 'deno.jsonc').map(
        (t) => t.command,
      ),
    ).toEqual(['deno task dev']);
  });

  it('collects the tasks of a folder', async () => {
    const files: Record<string, string> = {
      'package.json': '{"scripts":{"dev":"vite"}}',
      Makefile: 'all:\n\techo hi\n',
    };
    const names = new Set([...Object.keys(files), 'Cargo.toml', 'compose.yaml', 'yarn.lock']);
    const tasks = await tasksOf(names, (n) => Promise.resolve(files[n] ?? null));
    const cmds = tasks.map((t) => t.command);
    expect(cmds.slice(0, 2)).toEqual(['yarn run dev', 'make all']);
    expect(cmds).toContain('cargo test');
    expect(cmds).toContain('docker compose up -d');
    expect(cmds).not.toContain('go test ./...');
  });

  it('changes to the folder first', () => {
    const task = { command: 'make all', name: 'all', source: 'Makefile' };
    expect(taskCommandLine(task, '/home/me/my app', false)).toBe(
      "cd '/home/me/my app' && make all",
    );
    expect(taskCommandLine(task, 'C:\\src', true)).toBe("Set-Location 'C:\\src'; make all");
  });
});
