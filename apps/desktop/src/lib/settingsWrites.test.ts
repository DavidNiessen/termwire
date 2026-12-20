// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Calls made to the core, each settled by the test. */
const calls: { op: string; name: string; value?: string; settle: (fail?: boolean) => void }[] = [];
const stored = new Map<string, unknown>();

function call(op: string, name: string, value?: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    calls.push({
      op,
      name,
      value,
      settle: (fail = false) => {
        if (fail) {
          reject(new Error('locked'));
          return;
        }
        if (op === 'save') stored.set(name, value);
        if (op === 'delete') stored.delete(name);
        resolve(op === 'get' ? (stored.get(name) ?? null) : null);
      },
    });
  });
}

vi.mock('./ipc', () => ({
  commands: {
    saveSettings: (name: string, value: string) => call('save', name, value),
    deleteSettings: (name: string) => call('delete', name),
    getSettings: (name: string) => call('get', name),
  },
}));

const { deleteSettings, readSettings, saveSettings } = await import('./settingsWrites');

const tick = () => new Promise((r) => setTimeout(r, 0));
const ops = () => calls.map((c) => `${c.op} ${c.name}${c.value ? ` ${c.value}` : ''}`);

describe('settings writes', () => {
  beforeEach(() => {
    calls.length = 0;
    stored.clear();
  });

  it('sends a save of a document only once the one before it is done', async () => {
    const a = saveSettings('doc', 'A', false);
    const b = saveSettings('doc', 'B', false);
    await tick();
    expect(ops()).toEqual(['save doc A']);
    calls[0]?.settle();
    await a;
    await tick();
    expect(ops()).toEqual(['save doc A', 'save doc B']);
    calls[1]?.settle();
    await b;
    expect(stored.get('doc')).toBe('B');
  });

  it('keeps a delete after a save, and goes on after a failure', async () => {
    const a = saveSettings('doc', 'A', true);
    const d = deleteSettings('doc');
    const b = saveSettings('doc', 'B', true);
    await tick();
    calls[0]?.settle(true);
    await expect(a).rejects.toThrow('locked');
    await tick();
    expect(ops()).toEqual(['save doc A', 'delete doc']);
    calls[1]?.settle();
    await d;
    await tick();
    calls[2]?.settle();
    await b;
    expect(stored.get('doc')).toBe('B');
  });

  it('does not hold up other documents', async () => {
    void saveSettings('one', 'A', false);
    void saveSettings('two', 'B', false);
    await tick();
    expect(ops()).toEqual(['save one A', 'save two B']);
    for (const c of calls) c.settle();
  });

  it('reads a document after the saves queued before, and again after one queued meanwhile', async () => {
    void saveSettings('doc', 'A', false);
    const read = readSettings('doc');
    await tick();
    expect(ops()).toEqual(['save doc A']);
    calls[0]?.settle();
    await tick();
    expect(ops()).toEqual(['save doc A', 'get doc']);
    // A change saved while the read runs: what it read is older.
    void saveSettings('doc', 'B', false);
    calls[1]?.settle();
    await tick();
    expect(ops()).toEqual(['save doc A', 'get doc', 'save doc B']);
    calls[2]?.settle();
    await tick();
    expect(ops()).toEqual(['save doc A', 'get doc', 'save doc B', 'get doc']);
    calls[3]?.settle();
    expect(await read).toBe('B');
  });
});
