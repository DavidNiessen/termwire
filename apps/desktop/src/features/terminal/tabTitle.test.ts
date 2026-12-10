// SPDX-License-Identifier: GPL-3.0-or-later
import { beforeAll, describe, expect, it } from 'vitest';

import { initI18n } from '@/lib/i18n';
import type { Tab, TerminalTab } from '@/stores/app';

import { newWorkspace } from '../workspaces/paneOps';
import { insertAt, leaf } from '../workspaces/paneTree';
import { cwdLabel, programOf, retitle, tabTooltip, terminalTitle } from './tabTitle';

const term = (extra: Partial<TerminalTab> = {}): TerminalTab => ({
  id: 't',
  kind: 'terminal',
  title: 'prod-web',
  hostId: 'h1',
  protocol: 'ssh',
  sessionId: null,
  status: 'connected',
  unread: false,
  ...extra,
});

const host = { label: 'prod-web', address: '10.0.0.5' };
const local = (extra: Partial<TerminalTab> = {}) =>
  term({ hostId: null, protocol: 'local', title: 'PowerShell', profileId: 'p1', ...extra });
const ps = { name: 'PowerShell' };
const SHELL = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

describe('terminalTitle', () => {
  beforeAll(() => initI18n());

  it('shows the host or profile name by default, whatever the shell sets', () => {
    expect(terminalTitle(term({ shellTitle: 'me@web: ~' }), 'name', { host })).toBe('prod-web');
    expect(terminalTitle(term(), 'name', { host: { label: '', address: '10.0.0.5' } })).toBe(
      '10.0.0.5',
    );
    expect(terminalTitle(local({ shellTitle: SHELL }), 'name', { profile: ps })).toBe('PowerShell');
    expect(
      terminalTitle(local({ profileId: 'wsl' }), 'name', { profile: { name: 'Ubuntu (WSL)' } }),
    ).toBe('Ubuntu (WSL)');
  });

  it('names quick connections, serial ports, launched programs and plain local shells', () => {
    const quick = term({ hostId: null, quick: { host: 'box', port: null, username: 'root' } });
    expect(terminalTitle(quick, 'name', {})).toBe('root@box');
    const serial = term({
      hostId: null,
      protocol: 'serial',
      serial: {
        path: '/dev/ttyUSB0',
        baudRate: 9600,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        flowControl: 'none',
      },
    });
    expect(terminalTitle(serial, 'name', {})).toBe('/dev/ttyUSB0');
    const launched = local({
      profileId: undefined,
      command: { program: 'C:\\bin\\htop.exe', args: [] },
    });
    expect(terminalTitle(launched, 'name', {})).toBe('htop');
    expect(terminalTitle(local({ profileId: undefined }), 'name', {})).toBe('Local');
  });

  it('names container tabs after the container, and its logs as such', () => {
    const container = {
      place: { type: 'host' as const, hostId: 'h1' },
      container: {
        runtime: 'docker' as const,
        target: 'shop-db-1',
        label: 'shop-db-1',
        sudo: false,
        context: null,
        namespace: null,
        container: null,
        workload: null,
        user: null,
      },
    };
    const shell = term({
      hostId: null,
      protocol: 'container',
      container: { ...container, action: { type: 'shell', shell: null } },
    });
    expect(terminalTitle(shell, 'name', {})).toBe('shop-db-1');
    const logs = term({
      hostId: null,
      protocol: 'container',
      container: { ...container, action: { type: 'logs' } },
    });
    expect(terminalTitle(logs, 'name', {})).toBe('shop-db-1 logs');
  });

  it('keeps the title while the host or profile is not loaded', () => {
    expect(terminalTitle(term(), 'name', {})).toBeNull();
    expect(terminalTitle(local(), 'name', {})).toBeNull();
  });

  it('keeps the name of a renamed tab in every mode', () => {
    const renamed = term({ title: 'db', customTitle: true, shellTitle: 'vim' });
    for (const mode of ['name', 'cwd', 'shell', 'program'] as const) {
      expect(terminalTitle(renamed, mode, { host, cwd: '/srv' })).toBeNull();
    }
  });

  it('shows the working directory, else the name', () => {
    expect(terminalTitle(term(), 'cwd', { host, cwd: '/var/log/nginx' })).toBe('nginx');
    expect(terminalTitle(term(), 'cwd', { host, cwd: '/home/me' })).toBe('~');
    expect(terminalTitle(term(), 'cwd', { host, cwd: null })).toBe('prod-web');
  });

  it('shows the shell title, else the name', () => {
    expect(terminalTitle(local({ shellTitle: SHELL }), 'shell', { profile: ps })).toBe(SHELL);
    expect(terminalTitle(local({ shellTitle: ' ' }), 'shell', { profile: ps })).toBe('PowerShell');
  });

  it('shows the program running, else the name', () => {
    const running = term({ running: 'sudo -E vim /etc/hosts' });
    expect(terminalTitle(running, 'program', { host })).toBe('vim');
    expect(terminalTitle(term(), 'program', { host })).toBe('prod-web');
  });
});

describe('cwdLabel', () => {
  it('takes the last segment, with ~ for home and the root as is', () => {
    expect(cwdLabel('/usr/local/bin/')).toBe('bin');
    expect(cwdLabel('~')).toBe('~');
    expect(cwdLabel('/root')).toBe('~');
    expect(cwdLabel('/Users/me')).toBe('~');
    expect(cwdLabel('C:\\Users\\me')).toBe('~');
    expect(cwdLabel('C:\\Users\\me\\src\\termwire')).toBe('termwire');
    expect(cwdLabel('/')).toBe('/');
    expect(cwdLabel('C:\\')).toBe('C:\\');
  });
});

describe('programOf', () => {
  it('skips variables and wrappers', () => {
    expect(programOf('npm run dev')).toBe('npm');
    expect(programOf('FOO=1 BAR=2 ./build.sh --fast')).toBe('build.sh');
    expect(programOf('nohup /usr/bin/python3 x.py')).toBe('python3');
    expect(programOf('   ')).toBeNull();
  });
});

describe('retitle', () => {
  const a = term({ id: 'a', title: 'old', workspace: 'w' });
  const b = local({ id: 'b', workspace: 'w' });
  const ws = newWorkspace('w', 'old', insertAt(leaf('a'), 'a', 'right', leaf('b')), 'b');
  const sources = (t: TerminalTab) => (t.protocol === 'local' ? { profile: ps } : { host });

  it('titles terminals and lets a split follow its focused pane', () => {
    const next = retitle([ws, a, b], 'name', sources);
    expect(next.map((t) => t.title)).toEqual(['PowerShell', 'prod-web', 'PowerShell']);
    const focusA = retitle([{ ...ws, focused: 'a' }, a, b], 'name', sources);
    expect(focusA[0]?.title).toBe('prod-web');
  });

  it('keeps a split named after a terminal while an editor beside it has the focus', () => {
    const editor: Tab = { id: 'e', kind: 'editor', title: 'notes.md', root: null, workspace: 'w2' };
    const t = local({ id: 'c', workspace: 'w2' });
    const split = newWorkspace('w2', 'old', insertAt(leaf('c'), 'c', 'right', leaf('e')), 'e');
    expect(retitle([split, t, editor], 'name', sources)[0]?.title).toBe('PowerShell');
  });

  it('leaves a renamed split alone and returns the same list when nothing changes', () => {
    const named: Tab[] = [{ ...ws, title: 'Deploy', customTitle: true }, a, b];
    expect(retitle(named, 'name', sources)[0]?.title).toBe('Deploy');
    const settled = retitle([ws, a, b], 'name', sources);
    expect(retitle(settled, 'name', sources)).toBe(settled);
  });
});

describe('tabTooltip', () => {
  it('adds the shell title or directory to the title', () => {
    const t = local({ shellTitle: SHELL });
    expect(tabTooltip(t, [t], {})).toBe(`PowerShell — ${SHELL}`);
    expect(tabTooltip(local(), [], { t: '/home/me/src' })).toBe('PowerShell — /home/me/src');
    expect(tabTooltip(local(), [], {})).toBe('PowerShell');
  });
});
