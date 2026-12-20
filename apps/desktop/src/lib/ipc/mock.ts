// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * In-memory implementation of the core's commands, used when the UI runs in a plain browser
 * (`pnpm dev` without Tauri, Playwright end-to-end tests and screenshot generation). It is only
 * loaded in development builds or when `VITE_MOCK_IPC=1`.
 */
import { emit as tauriEmit } from '@tauri-apps/api/event';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';

import type {
  AgentApprovalRequest,
  AgentDecision,
  AuditEntry,
  Group,
  Host,
  Identity,
  KeyMeta,
  KnownHost,
  LinkView,
  PairingEvent,
  PairingInfo,
  PlatformInfo,
  PortForwardRule,
  Runbook,
  RunbookRun,
  Snippet,
  SnippetPackage,
  SyncSummary,
  SyncTarget,
  TerminalProfile,
  VaultStatus,
  HostConfig,
  CreateVaultRequest,
  MethodsInfo,
  UnlockRequest,
} from './index';
import type {
  DefaultTerminalStatus_Serialize as DefaultTerminalStatus,
  FileAssociation,
  FileAssociationsStatus_Serialize as FileAssociationsStatus,
  LaunchRequest_Serialize as LaunchRequest,
  OsIntegration,
} from './bindings';
import { emptyConfig } from './index';
import {
  MOCK_COMMAND_NAMES,
  MOCK_HISTORY,
  mockConptyPaints,
  mockOnOutput,
  mockScriptedShell,
  mockSessionClose,
  mockJobStop,
  mockSessionStatusSeen,
  mockHostedDetachAll,
  mockHostedEnd,
  mockHostedEndAll,
  mockHostedList,
  mockSessionOpen,
  slowOpen,
  mockSessionResize,
  mockSessionWrite,
  mockFillPassword,
  mockTermComplete,
} from './mockShell';
import {
  fsHandlers,
  installMockFs,
  mockClone,
  mockCloneCheckout,
  mockPromptRespond,
  mockRepoCode,
} from './mockFs';
import { mockEditorTool, respondMockEditor } from './mockAgentEditor';
import { installMockControl, mockControlOpened, mockLink } from './mockControl';
import { containerHandlers } from './mockContainers';
import { mockPortsHandlers } from './mockPorts';
import { logHandlers } from './mockLogs';
import { lspHandlers } from './mockLsp';
import { mockQuick, quickHandlers } from './mockQuick';
import { isQuickUrl } from '../windowKind';
import { GUIDE_VERSION } from '../../features/guide/store';

type Handler = (args: Record<string, unknown>) => unknown;

interface PairingChannel {
  onmessage: (msg: PairingEvent) => void;
}

/** The running mock pairing offer; `window.__mockPairingPeer()` plays the other device. */
let pairingOffer: { id: string; channel: PairingChannel } | null = null;

const MOCK_QR =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><rect width="21" height="21" fill="#fff"/><path d="M1 1h7v7H1zM13 1h7v7h-7zM1 13h7v7H1zM10 10h2v2h-2zM14 14h3v3h-3z" fill="#000"/></svg>';

/** The guide's settings document for `?guide=…` (see the settings below). */
function guideSeen(param: string | null): [string, unknown][] {
  if (param === null) return [['guide', { seenVersion: GUIDE_VERSION }]];
  if (param === 'news') return [['guide', { seenVersion: 1 }]];
  return [];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The (stand-in) integration script for `shell`, as the loader reads it: base64 lines. */
const mockScript = (shell: string) => [btoa(`# Termwire shell integration for ${shell} (mock)\n`)];

/** Running mock AI generations, by request id: calling one cancels it. */
const aiRequests = new Map<string, () => void>();

/** Answers like the local model: after a moment, or fails as cancelled. */
function mockGeneration<T>(requestId: unknown, value: T, ms = 1200): Promise<T> {
  const id = typeof requestId === 'string' ? requestId : null;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (id) aiRequests.delete(id);
      resolve(value);
    }, ms);
    if (id) {
      aiRequests.set(id, () => {
        clearTimeout(timer);
        aiRequests.delete(id);
        reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }));
      });
    }
  });
}

/** Simulates the other device pairing with the open offer: progress, then done. */
async function mockPairingPeer(wrong = false): Promise<void> {
  const offer = pairingOffer;
  if (!offer) return;
  if (wrong) {
    offer.channel.onmessage({ type: 'wrongCode', remaining: 2 });
    return;
  }
  offer.channel.onmessage({ type: 'authenticated' });
  for (let done = 0; done <= 4; done++) {
    await sleep(300);
    offer.channel.onmessage({ type: 'progress', done: done * 256_000, total: 1_024_000 });
  }
  offer.channel.onmessage({ type: 'done', items: 1342 });
  pairingOffer = null;
}

async function mockAcceptPairing(a: Record<string, unknown>): Promise<null> {
  const channel = a.events as PairingChannel;
  const payload = String(a.payload).trim();
  if (!payload.startsWith('termwire-pair:2:')) {
    throw { code: 'invalid', message: 'not a pairing code' };
  }
  await sleep(400);
  if (payload.includes('unreachable')) {
    throw { code: 'network', message: 'no answer from 192.168.1.20:52814' };
  }
  channel.onmessage({ type: 'connected', address: '192.168.1.20:52814' });
  await sleep(400);
  if (String(a.code).toUpperCase().replace(/[\s-]/g, '') !== 'K7QM2XPA') {
    throw { code: 'authentication', message: 'the pairing code is wrong' };
  }
  channel.onmessage({ type: 'authenticated' });
  for (let done = 1; done <= 4; done++) {
    await sleep(250);
    channel.onmessage({ type: 'progress', done: done * 256_000, total: 1_024_000 });
  }
  channel.onmessage({ type: 'saving' });
  await sleep(300);
  const name = a.name as string;
  db = seed();
  methodsByVault.set(name, { ...NO_METHODS, password: true });
  lastOpened.set(name, Date.now());
  vaultState({ vaults: [...new Set([...vault.vaults, name])].sort(), active: name, locked: false });
  return null;
}

interface MockDb {
  hosts: Map<string, Host>;
  groups: Map<string, Group>;
  identities: Map<string, Identity>;
  keys: Map<string, KeyMeta>;
  snippets: Map<string, Snippet>;
  packages: Map<string, SnippetPackage>;
  runbooks: Map<string, Runbook>;
  runbookRuns: Map<string, RunbookRun>;
  forwards: Map<string, PortForwardRule>;
  knownHosts: Map<string, KnownHost>;
  settings: Map<string, unknown>;
  secrets: Map<string, string>;
  syncTargets: Map<string, SyncTarget>;
}

const uuid = (n: number) => `0190f0e0-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

function seed(): MockDb {
  const db: MockDb = {
    hosts: new Map(),
    groups: new Map(),
    identities: new Map(),
    keys: new Map(),
    snippets: new Map(),
    packages: new Map(),
    runbooks: new Map(),
    runbookRuns: new Map(),
    forwards: new Map(),
    knownHosts: new Map(),
    // The offer to install the local AI is answered, except with `?aiOffer` (its own test), and
    // the guide's tour was seen, except with `?guide` (never seen) and `?guide=news` (an earlier
    // version seen, before the chapters it has gained since).
    settings: new Map<string, unknown>([
      ...(new URLSearchParams(window.location.search).has('aiOffer')
        ? []
        : [['ai', { enabled: false, useSelection: true, offerDismissed: true }] as const]),
      ...guideSeen(new URLSearchParams(window.location.search).get('guide')),
    ]),
    secrets: new Map(),
    syncTargets: new Map(),
  };
  const now = Date.now();
  const cfg = (): HostConfig => emptyConfig();
  const groups: Group[] = [
    {
      id: uuid(1),
      label: 'Production',
      parent: null,
      integration: null,
      config: { ...cfg(), terminal: { ...cfg().terminal, theme: 'ember' } },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: uuid(2),
      label: 'Staging',
      parent: null,
      integration: null,
      config: cfg(),
      createdAt: now,
      updatedAt: now,
    },
    {
      id: uuid(3),
      label: 'EU West',
      parent: uuid(1),
      integration: null,
      config: cfg(),
      createdAt: now,
      updatedAt: now,
    },
    {
      id: uuid(4),
      label: 'Home lab',
      parent: null,
      integration: null,
      config: cfg(),
      createdAt: now,
      updatedAt: now,
    },
  ];
  groups.forEach((g) => db.groups.set(g.id, g));
  const mk = (
    n: number,
    label: string,
    address: string,
    group: string | null,
    tags: string[],
    os: Host['os'],
  ): Host => ({
    id: uuid(100 + n),
    label,
    address,
    group,
    tags,
    config: {
      ...cfg(),
      ssh: {
        ...cfg().ssh,
        credential: { type: 'inline', username: 'deploy', password: null, keys: [] },
      },
    },
    notes: null,
    cloudId: null,
    os,
    favorite: n === 1,
    createdAt: now,
    updatedAt: now,
    lastConnectedAt: n < 4 ? now - n * 3_600_000 : null,
  });
  [
    mk(1, 'api-prod-eu-1', '10.20.1.11', uuid(3), ['api', 'k8s'], 'ubuntu'),
    mk(2, 'db-prod-eu-1', '10.20.2.21', uuid(3), ['postgres'], 'debian'),
    mk(3, 'bastion.example.com', 'bastion.example.com', uuid(1), ['jump'], 'alpine'),
    mk(4, 'web-staging', '172.16.0.5', uuid(2), ['web', 'nginx'], 'rocky'),
    mk(5, 'nas', '192.168.1.10', uuid(4), ['storage'], 'truenas'),
    mk(6, 'raspberry-pi', '192.168.1.42', uuid(4), ['iot'], 'raspbian'),
    mk(7, 'router', '192.168.1.1', uuid(4), [], 'openwrt'),
  ].forEach((h) => db.hosts.set(h.id, h));
  db.identities.set(uuid(200), {
    id: uuid(200),
    label: 'Deploy user',
    username: 'deploy',
    password: null,
    keys: [uuid(300)],
    createdAt: now,
    updatedAt: now,
  });
  db.keys.set(uuid(300), {
    id: uuid(300),
    label: 'Work laptop',
    algorithm: 'ed25519',
    publicKey:
      'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq4n0xvYhJ0pZ2c3QeYV4s3r5Qm2vXk9yXh1Lw6aPpB work-laptop',
    fingerprint: 'SHA256:Vb3fB7d0Jx2nQ1mUo4c3YzHq8sKf5tWp9rLe6aD2gXc',
    storage: { type: 'vault', secret: uuid(301) },
    encrypted: true,
    bits: null,
    passphrase: null,
    certificate: null,
    createdAt: now,
    updatedAt: now,
  });
  db.packages.set(uuid(400), { id: uuid(400), label: 'Maintenance', createdAt: now });
  [
    {
      id: uuid(401),
      label: 'Disk usage',
      script: 'df -h && du -sh /var/log/* | sort -h | tail',
      package: uuid(400),
    },
    {
      id: uuid(402),
      label: 'Restart service',
      script: 'sudo systemctl restart {{service:nginx}}',
      package: uuid(400),
    },
    { id: uuid(403), label: 'Tail syslog', script: 'sudo journalctl -f -n 200', package: null },
  ].forEach((s) =>
    db.snippets.set(s.id, {
      ...s,
      tags: [],
      targets: [],
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    }),
  );
  db.runbooks.set(uuid(450), {
    id: uuid(450),
    label: 'Deploy the web app',
    description: 'Pulls the new release, restarts the service and checks that it answers.',
    steps: [
      {
        label: 'Pull the release',
        script: 'cd /srv/app && git pull --ff-only origin {{branch:main}}',
        confirm: false,
        continueOnError: false,
        expect: null,
        timeoutSecs: null,
      },
      {
        label: 'Restart the service',
        script: 'sudo -n systemctl restart {{service:app}}',
        confirm: true,
        continueOnError: false,
        expect: null,
        timeoutSecs: 120,
      },
      {
        label: 'Health check',
        script: 'curl -fsS localhost:8080/health',
        confirm: false,
        continueOnError: false,
        expect: 'ok',
        timeoutSecs: 30,
      },
    ],
    tags: ['deploy'],
    targets: [uuid(101), uuid(104)],
    runCount: 0,
    createdAt: now,
    updatedAt: now,
  });
  db.forwards.set(uuid(500), {
    id: uuid(500),
    label: 'Postgres (prod)',
    kind: 'local',
    host: uuid(103),
    bindAddress: '127.0.0.1',
    bindPort: 5433,
    destHost: '10.20.2.21',
    destPort: 5432,
    autoStart: false,
    createdAt: now,
    updatedAt: now,
  });
  db.knownHosts.set(uuid(600), {
    id: uuid(600),
    pattern: 'bastion.example.com',
    keyType: 'ssh-ed25519',
    publicKey: 'AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl',
    fingerprint: 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU',
    marker: null,
    comment: null,
    addedAt: now,
  });
  return db;
}

let db = seed();

/** Unlock methods per mock vault (the master password of every mock vault is `password`). */
const NO_METHODS: MethodsInfo = {
  password: true,
  canRemovePassword: false,
  twoFactor: false,
  device: false,
  deviceReady: false,
  pin: false,
  sessionPin: false,
  pinReady: false,
  pinAttemptsLeft: 0,
  sessionBound: true,
  autoUnlockReady: false,
  passkeys: [],
  autoUnlock: false,
  recoveryCodes: 0,
};
const methodsByVault = new Map<string, MethodsInfo>([['personal', { ...NO_METHODS }]]);
const mockPins = new Map<string, string>();
/** Unused recovery codes per mock vault, normalized (upper case, no dashes). */
const mockRecovery = new Map<string, string[]>();
const normalizeCode = (c: string) =>
  c.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
const lastOpened = new Map<string, number>();

/** `?firstLaunch`: no vault yet, as on the first start of the app. */
const firstLaunch = new URLSearchParams(window.location.search).has('firstLaunch');

let vault: VaultStatus = {
  vaults: firstLaunch ? [] : ['personal'],
  entries: firstLaunch ? [] : [{ name: 'personal', lastOpened: null }],
  active: firstLaunch ? null : 'personal',
  locked: true,
  methods: { ...NO_METHODS },
  needsNewPassword: false,
  rotationSuggested: false,
  integrityIssues: [],
  capabilities: {
    device: 'windowsHello',
    deviceAvailable: true,
    deviceUnavailable: null,
    passkeyUnavailable: null,
    passkeyNeedsPin: false,
  },
};

/** Mock vaults unlocked since the (mock) app started: PIN and device unlock work for them. */
const unlockedOnce = new Set<string>();
/** Mock vaults locked by hand: no one-click auto-unlock until another method is used. */
const lockedByHand = new Set<string>();

/** The fields the core derives from the slots (the mock device is Windows Hello). */
function withDerived(m: MethodsInfo, name: string): MethodsInfo {
  const opensAfterRestart = m.password || m.twoFactor || m.passkeys.some((p) => !p.twoFactor);
  const allowed = !m.sessionBound || unlockedOnce.has(name) || !opensAfterRestart;
  const sessionPin = m.pin && m.sessionBound;
  return {
    ...m,
    canRemovePassword: m.password && (m.device || m.passkeys.some((p) => !p.twoFactor)),
    deviceReady: m.device && allowed,
    autoUnlockReady: m.autoUnlock && !lockedByHand.has(name),
    sessionPin,
    pinReady: m.pin && m.pinAttemptsLeft > 0 && (sessionPin ? unlockedOnce.has(name) : allowed),
  };
}

/** Recomputes the derived fields of the mock vault status. */
function vaultState(patch: Partial<VaultStatus> = {}): VaultStatus {
  const next = { ...vault, ...patch };
  const active = next.active ?? next.vaults[0] ?? null;
  vault = {
    ...next,
    active,
    entries: next.vaults.map((name) => ({ name, lastOpened: lastOpened.get(name) ?? null })),
    methods: withDerived(methodsByVault.get(active ?? '') ?? NO_METHODS, active ?? ''),
  };
  return vault;
}

function setMethods(patch: Partial<MethodsInfo>): VaultStatus {
  requireUnlocked();
  const name = vault.active ?? '';
  methodsByVault.set(name, { ...(methodsByVault.get(name) ?? NO_METHODS), ...patch });
  return vaultState();
}

function wrongPassword(): never {
  throw {
    code: 'authentication',
    message: 'wrong password or key, or the data has been tampered with',
  };
}

/** Checks proof that the user can open vault `name`, like the core. A recovery code is used up. */
function checkProof(name: string, req: UnlockRequest | null) {
  if (!req) throw { code: 'invalid', message: 'confirm with one of the unlock methods' };
  const m = methodsByVault.get(name) ?? NO_METHODS;
  const codes = mockRecovery.get(name) ?? [];
  const ok =
    req.method === 'password'
      ? m.password && req.password === 'password'
      : req.method === 'twoFactor'
        ? m.twoFactor && req.password === 'password'
        : req.method === 'recoveryCode'
          ? codes.includes(normalizeCode(req.code))
          : req.method === 'pin'
            ? m.pin && req.pin === mockPins.get(name)
            : req.method === 'device'
              ? m.device
              : req.method === 'passkey'
                ? m.passkeys.some((p) => !p.twoFactor)
                : // Auto-unlock never counts as proof.
                  false;
  if (!ok) wrongPassword();
  if (req.method === 'recoveryCode') {
    const left = codes.filter((c) => c !== normalizeCode(req.code));
    mockRecovery.set(name, left);
    methodsByVault.set(name, { ...m, recoveryCodes: left.length });
  }
}

let mockKeyCounter = 0;

function platform(): PlatformInfo {
  const params = new URLSearchParams(window.location.search);
  const forced = params.get('platform') as PlatformInfo['kind'] | null;
  const ua = navigator.userAgent;
  const kind: PlatformInfo['kind'] =
    forced ??
    (ua.includes('iPhone') || ua.includes('iPad')
      ? 'ios'
      : ua.includes('Android')
        ? 'android'
        : ua.includes('Mac')
          ? 'macos'
          : ua.includes('Win')
            ? 'windows'
            : 'linux');
  const mobile = kind === 'ios' || kind === 'android';
  return {
    kind,
    mobile,
    arch: 'x86_64',
    version: '0.1.0',
    decorationLayout: params.get('layout'),
    nativeDecorations: mobile,
    localTerminal: !mobile,
    windowsBuild: kind === 'windows' ? 22631 : null,
  };
}

/**
 * What terminal profile detection finds on a typical computer of each kind. Like the core, it
 * keeps only Windows PowerShell and Command Prompt (the login shell elsewhere) visible.
 */
function mockProfiles(kind: PlatformInfo['kind']): TerminalProfile[] {
  const found = detectedMockProfiles(kind);
  const shown =
    kind === 'windows'
      ? (x: TerminalProfile) => x.id === 'windows-powershell' || x.id === 'cmd'
      : (x: TerminalProfile) => x === found[0];
  return found.map((x) => ({ ...x, hidden: !shown(x) }));
}

function detectedMockProfiles(kind: PlatformInfo['kind']): TerminalProfile[] {
  const p = (
    id: string,
    name: string,
    k: TerminalProfile['kind'],
    program: string,
    args: string[] = [],
  ): TerminalProfile => ({
    id,
    name,
    kind: k,
    program,
    args,
    cwd: null,
    env: [],
    detected: true,
    hidden: false,
    theme: null,
  });
  switch (kind) {
    case 'windows':
      return [
        p(
          'windows-powershell',
          'Windows PowerShell',
          'windowsPowerShell',
          'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          ['-NoLogo'],
        ),
        p('pwsh', 'PowerShell', 'powerShell', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', [
          '-NoLogo',
        ]),
        p('cmd', 'Command Prompt', 'cmd', 'C:\\WINDOWS\\system32\\cmd.exe'),
        p('git-bash', 'Git Bash', 'gitBash', 'C:\\Program Files\\Git\\bin\\bash.exe', [
          '--login',
          '-i',
        ]),
        p('wsl-Ubuntu', 'Ubuntu', 'wsl', 'C:\\WINDOWS\\System32\\wsl.exe', ['-d', 'Ubuntu']),
      ];
    case 'macos':
      return [
        p('shell-zsh', 'Zsh', 'zsh', '/bin/zsh', ['-l']),
        p('shell-bash', 'Bash', 'bash', '/bin/bash', ['-l']),
        p('shell-fish', 'Fish', 'fish', '/opt/homebrew/bin/fish', ['-l']),
      ];
    case 'linux':
      return [
        p('shell-bash', 'Bash', 'bash', '/usr/bin/bash', ['-l']),
        p('shell-zsh', 'Zsh', 'zsh', '/usr/bin/zsh', ['-l']),
      ];
    default:
      return [];
  }
}

function crud<T extends { id: string }>(map: () => Map<string, T>, kind: string) {
  return {
    list: () => [...map().values()],
    save: (args: Record<string, unknown>) => {
      const e = args.entity as T;
      map().set(e.id, e);
      emit(kind);
      return e;
    },
    remove: (args: Record<string, unknown>) => {
      const ok = map().delete(args.id as string);
      emit(kind);
      return ok;
    },
  };
}

function emit(kind: string, name?: string) {
  void tauriEmit('vault://changed', name === undefined ? { kind } : { kind, name });
}

function requireUnlocked() {
  if (vault.locked) throw { code: 'locked', message: 'the vault is locked' };
}

const hosts = crud(() => db.hosts, 'host');
const groups = crud(() => db.groups, 'group');
const identities = crud(() => db.identities, 'identity');
const keys = crud(() => db.keys, 'key');
const snippets = crud(() => db.snippets, 'snippet');
const packages = crud(() => db.packages, 'package');
const forwards = crud(() => db.forwards, 'forward');
const knownHosts = crud(() => db.knownHosts, 'knownHost');

const runbooks = crud(() => db.runbooks, 'runbook');

/** Decisions and stop requests of the mock runs in progress. */
const mockRuns = new Map<string, { decide?: (go: boolean) => void; stopped: boolean }>();

function pushRun(run: RunbookRun) {
  db.runbookRuns.set(run.id, structuredClone(run));
  void tauriEmit('runbook://run', { run: structuredClone(run) });
}

/** Plays a run: steps whose script contains `false` or `exit 1`…`exit 9` fail. */
async function playRun(run: RunbookRun, rb: Runbook, values: Record<string, string>) {
  const ctl = mockRuns.get(run.id) ?? { stopped: false };
  // Changed by runbook_cancel while this function awaits.
  const stopped = () => ctl.stopped;
  const render = (script: string) =>
    script.replace(
      /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?::([^}]*))?\}\}/g,
      (all, name: string, def?: string) => {
        const v = values[name];
        // Fields left empty fall back to the default, as in the core.
        if (v !== undefined && v !== '') return v;
        return def?.trim() ?? all;
      },
    );
  const alive = run.hosts.map(() => true);
  for (const [si, step] of rb.steps.entries()) {
    if (stopped() || !alive.some(Boolean)) break;
    if (step.confirm) {
      run.status = 'waiting';
      run.waitingStep = si;
      pushRun(run);
      const go = await new Promise<boolean>((resolve) => {
        ctl.decide = resolve;
      });
      ctl.decide = undefined;
      run.status = 'running';
      run.waitingStep = null;
      if (!go) {
        ctl.stopped = true;
        break;
      }
    }
    run.hosts.forEach((h, hi) => {
      const s = h.steps[si];
      if (alive[hi] && s) {
        s.status = 'running';
        s.startedAt = Date.now();
      }
    });
    pushRun(run);
    await sleep(400);
    if (stopped()) break;
    const script = render(step.script);
    const fails = /\bfalse\b|\bexit [1-9]/.test(script);
    run.hosts.forEach((h, hi) => {
      const s = h.steps[si];
      if (!alive[hi] || !s) return;
      const output = fails ? `${h.label}: command failed\n` : `${step.expect ?? 'done'}\n`;
      s.status = fails ? 'failed' : 'succeeded';
      s.exitStatus = fails ? 1 : 0;
      s.output = `$ ${script}\n${output}`;
      s.finishedAt = Date.now();
      if (fails && !step.continueOnError) {
        alive[hi] = false;
        for (const rest of h.steps.slice(si + 1)) {
          rest.status = 'skipped';
          rest.note = 'an earlier step failed';
        }
      }
    });
    pushRun(run);
  }
  for (const h of run.hosts)
    for (const s of h.steps)
      if (s.status === 'pending' || s.status === 'running') {
        s.status = 'skipped';
        s.note = stopped() ? 'stopped' : 'not run';
      }
  const failed = run.hosts.some((h) => h.steps.some((s) => s.status === 'failed'));
  run.status = stopped() ? 'cancelled' : failed ? 'failed' : 'succeeded';
  run.finishedAt = Date.now();
  mockRuns.delete(run.id);
  pushRun(run);
  const saved = db.runbooks.get(rb.id);
  if (saved) {
    db.runbooks.set(rb.id, {
      ...saved,
      runCount: saved.runCount + 1,
      targets: run.hosts.map((h) => h.host),
    });
    emit('runbook');
  }
}

/** Commands removed from the mock history (`history_remove`). */
const removedHistory = new Set<string>();

/** The trusted folders (the language servers' settings). */
function trustedFolders(): string[] {
  return (db.settings.get('editor-lsp') as { trusted?: string[] } | undefined)?.trusted ?? [];
}

const handlers: Record<string, Handler> = {
  ...fsHandlers,
  ...containerHandlers,
  ...mockPortsHandlers((id) => db.forwards.get(id)),
  ...logHandlers(emit),
  platform_info: () => platform(),
  vault_status: () => vaultState(),
  vault_startup: () => vaultState(),
  vault_select: (a) => {
    const name = a.name as string;
    if (!vault.vaults.includes(name)) throw { code: 'notFound', message: `no vault named ${name}` };
    if (name !== vault.active) db = seed();
    return vaultState({ active: name, locked: name === vault.active ? vault.locked : true });
  },
  vault_create: (a) => {
    const req = a.request as CreateVaultRequest;
    if (vault.vaults.includes(req.name))
      throw { code: 'invalid', message: 'a vault with this name already exists' };
    db = seed();
    // `?guide=new`: a new vault starts empty, as a real one does (the guide's tour test).
    if (new URLSearchParams(window.location.search).get('guide') === 'new') db.hosts.clear();
    methodsByVault.set(req.name, {
      ...NO_METHODS,
      password: Boolean(req.password),
      device: req.deviceUnlock,
    });
    lastOpened.set(req.name, Date.now());
    unlockedOnce.add(req.name);
    return vaultState({
      vaults: [...vault.vaults, req.name].sort(),
      active: req.name,
      locked: false,
    });
  },
  vault_unlock: (a) => {
    const name = a.name as string;
    const req = a.request as UnlockRequest;
    const m = methodsByVault.get(name) ?? NO_METHODS;
    const ready = withDerived(m, name);
    if (
      (req.method === 'device' && !ready.deviceReady) ||
      (req.method === 'pin' && !ready.pinReady)
    )
      throw {
        code: 'authentication',
        message:
          'unlock with your master password or a security key first: PIN and device unlock work again after that, until Termwire exits',
      };
    if (req.method === 'autoUnlock') {
      if (!m.autoUnlock || lockedByHand.has(name))
        throw {
          code: 'authentication',
          message: 'this vault was locked by hand: unlock it with another method',
        };
      return vaultState({ active: name, locked: false });
    }
    switch (req.method) {
      case 'password':
        if (!m.password || req.password !== 'password') wrongPassword();
        break;
      case 'twoFactor':
        if (!m.twoFactor || req.password !== 'password') wrongPassword();
        break;
      case 'device':
        if (!m.device) wrongPassword();
        break;
      case 'passkey':
        if (!m.passkeys.some((p) => !p.twoFactor)) wrongPassword();
        break;
      case 'pin': {
        if (!m.pin) wrongPassword();
        if (req.pin !== mockPins.get(name)) {
          const left = m.pinAttemptsLeft - 1;
          methodsByVault.set(name, { ...m, pin: left > 0, pinAttemptsLeft: Math.max(left, 0) });
          vaultState({ active: name });
          if (left <= 0)
            throw {
              code: 'authentication',
              message: 'too many wrong PINs: PIN unlock was removed, use another unlock method',
            };
          wrongPassword();
        }
        methodsByVault.set(name, { ...m, pinAttemptsLeft: 5 });
        break;
      }
      case 'recoveryCode': {
        const codes = mockRecovery.get(name) ?? [];
        const code = normalizeCode(req.code);
        if (!codes.includes(code))
          throw {
            code: 'authentication',
            message: 'this recovery code is not valid for this vault, or it was used already',
          };
        const left = codes.filter((c) => c !== code);
        mockRecovery.set(name, left);
        methodsByVault.set(name, { ...m, recoveryCodes: left.length });
        lastOpened.set(name, Date.now());
        unlockedOnce.add(name);
        return vaultState({ active: name, locked: false, needsNewPassword: true });
      }
    }
    lastOpened.set(name, Date.now());
    unlockedOnce.add(name);
    lockedByHand.delete(name);
    return vaultState({ active: name, locked: false });
  },
  vault_lock: (a) => {
    if (a.reason === 'manual' && vault.active) lockedByHand.add(vault.active);
    // As the core: terminals in the session host keep running, detached.
    mockHostedDetachAll();
    return vaultState({ locked: true, needsNewPassword: false });
  },
  vault_delete: (a) => {
    const name = a.name as string;
    checkProof(name, a.request as UnlockRequest);
    methodsByVault.delete(name);
    mockRecovery.delete(name);
    mockPins.delete(name);
    const vaults = vault.vaults.filter((v) => v !== name);
    return vaultState({
      vaults,
      active: vaults[0] ?? null,
      locked: true,
      needsNewPassword: false,
    });
  },
  vault_set_password: (a) => {
    const recovering = vault.needsNewPassword;
    if (!recovering) checkProof(vault.active ?? '', a.proof as UnlockRequest | null);
    vaultState({ needsNewPassword: false });
    if (!recovering) return setMethods({ password: true });
    // After a recovery the new password replaces two-factor unlock.
    return setMethods({
      password: true,
      twoFactor: false,
      passkeys: vault.methods.passkeys.filter((p) => !p.twoFactor),
    });
  },
  vault_save_recovery_codes: () => true,
  vault_new_recovery_codes: (a) => {
    requireUnlocked();
    checkProof(vault.active ?? '', a.proof as UnlockRequest);
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const codes = Array.from({ length: 8 }, () => {
      const bytes = crypto.getRandomValues(new Uint8Array(20));
      return [...bytes]
        .map((b) => alphabet[b & 31])
        .join('')
        .replace(/(.{4})(?=.)/g, '$1-');
    });
    mockRecovery.set(vault.active ?? '', codes.map(normalizeCode));
    setMethods({ recoveryCodes: codes.length });
    return codes;
  },
  vault_remove_recovery_codes: () => {
    mockRecovery.delete(vault.active ?? '');
    return setMethods({ recoveryCodes: 0 });
  },
  vault_remove_password: () => setMethods({ password: false }),
  vault_set_device_unlock: (a) => {
    if (a.enabled) checkProof(vault.active ?? '', a.proof as UnlockRequest | null);
    return setMethods({ device: Boolean(a.enabled) });
  },
  vault_set_pin: (a) => {
    const pin = a.pin as string | null;
    if (pin !== null && pin.length < 4)
      throw { code: 'invalid', message: 'the PIN must have 4 to 64 characters' };
    if (pin !== null) checkProof(vault.active ?? '', a.proof as UnlockRequest | null);
    if (pin === null) mockPins.delete(vault.active ?? '');
    else mockPins.set(vault.active ?? '', pin);
    return setMethods({ pin: pin !== null, pinAttemptsLeft: pin === null ? 0 : 5 });
  },
  vault_rotate_key: (a) => {
    requireUnlocked();
    const name = vault.active ?? '';
    const m = methodsByVault.get(name) ?? NO_METHODS;
    if (!m.password)
      throw { code: 'invalid', message: 'rotating the vault key needs a master password' };
    if (a.password !== 'password') wrongPassword();
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const codes =
      m.recoveryCodes > 0
        ? Array.from({ length: 8 }, () =>
            [...crypto.getRandomValues(new Uint8Array(20))]
              .map((b) => alphabet[b & 31])
              .join('')
              .replace(/(.{4})(?=.)/g, '$1-'),
          )
        : [];
    mockRecovery.set(name, codes.map(normalizeCode));
    const keepPin = m.pin && m.sessionBound;
    if (!keepPin) mockPins.delete(name);
    const status = setMethods({
      device: false,
      passkeys: [],
      pin: keepPin,
      pinAttemptsLeft: keepPin ? 5 : 0,
      recoveryCodes: codes.length,
    });
    vault = { ...status, rotationSuggested: false };
    return { status: vault, recoveryCodes: codes, logsLost: 0 };
  },
  vault_set_session_unlock: (a) => {
    if (!a.enabled) checkProof(vault.active ?? '', a.proof as UnlockRequest | null);
    mockPins.delete(vault.active ?? '');
    return setMethods({ sessionBound: Boolean(a.enabled), pin: false, pinAttemptsLeft: 0 });
  },
  vault_add_passkey: (a) => {
    checkProof(vault.active ?? '', a.proof as UnlockRequest);
    mockKeyCounter += 1;
    const passkeys = [
      ...vault.methods.passkeys,
      {
        id: `mock-key-${String(mockKeyCounter)}`,
        label: (a.label as string) || 'Security key',
        createdAt: Date.now(),
        twoFactor: false,
      },
    ];
    return setMethods({ passkeys });
  },
  vault_remove_unlock_method: (a) =>
    setMethods({ passkeys: vault.methods.passkeys.filter((p) => p.id !== a.id) }),
  vault_set_two_factor: (a) => {
    // Like the core: proof unless a password-only slot checks the password.
    if (!(a.enabled && vault.methods.password))
      checkProof(vault.active ?? '', a.proof as UnlockRequest | null);
    if (a.enabled) {
      mockKeyCounter += 1;
      return setMethods({
        password: false,
        twoFactor: true,
        passkeys: [
          ...vault.methods.passkeys,
          {
            id: `mock-key-${String(mockKeyCounter)}`,
            label: (a.label as string) || 'Security key',
            createdAt: Date.now(),
            twoFactor: true,
          },
        ],
      });
    }
    return setMethods({
      password: true,
      twoFactor: false,
      passkeys: vault.methods.passkeys.filter((p) => !p.twoFactor),
    });
  },
  vault_set_auto_unlock: (a) => {
    if (a.enabled) checkProof(vault.active ?? '', a.proof as UnlockRequest | null);
    return setMethods({ autoUnlock: Boolean(a.enabled) });
  },
  list_hosts: hosts.list,
  save_host: hosts.save,
  delete_host: hosts.remove,
  resolve_host: (a) => {
    const h = db.hosts.get(a.id as string);
    if (!h) throw { code: 'notFound', message: 'host not found' };
    return {
      host: h.id,
      address: h.address,
      config: { ...h.config, ssh: { ...h.config.ssh, port: h.config.ssh.port ?? 22 } },
      ancestry: [],
    };
  },
  list_groups: groups.list,
  save_group: groups.save,
  delete_group: groups.remove,
  list_identities: identities.list,
  save_identity: identities.save,
  delete_identity: identities.remove,
  list_keys: keys.list,
  save_key_meta: keys.save,
  delete_key_meta: keys.remove,
  // Simulates one resident ed25519-sk key on the security key.
  key_import_fido2_resident: (a) => {
    const id = uuid(310);
    if (db.keys.has(id)) return { imported: 0, skipped: 1 };
    const now = Date.now();
    db.keys.set(id, {
      id,
      label: a.label as string,
      algorithm: 'skEd25519',
      publicKey:
        'sk-ssh-ed25519@openssh.com AAAAGnNrLXNzaC1lZDI1NTE5QG9wZW5zc2guY29tAAAAINSoElFleH+nN83FoLqqepJjN+y7Gs5lrn7qXjBqQZyuAAAABHNzaDo= security-key',
      fingerprint: 'SHA256:mock-resident-security-key',
      storage: {
        type: 'fido2',
        secret: uuid(311),
        application: 'ssh:',
        require_pin: false,
        require_presence: true,
      },
      encrypted: false,
      bits: null,
      passphrase: null,
      certificate: null,
      createdAt: now,
      updatedAt: now,
    });
    emit('key');
    return { imported: 1, skipped: 0 };
  },
  list_snippets: snippets.list,
  save_snippet: snippets.save,
  delete_snippet: snippets.remove,
  list_runbooks: runbooks.list,
  save_runbook: runbooks.save,
  delete_runbook: (a) => {
    for (const [id, r] of db.runbookRuns) if (r.runbook === a.id) db.runbookRuns.delete(id);
    emit('runbookRun');
    return runbooks.remove(a);
  },
  list_runbook_runs: (a) =>
    [...db.runbookRuns.values()]
      .filter((r) => !a.runbookId || r.runbook === a.runbookId)
      .sort((x, y) => (y.startedAt ?? 0) - (x.startedAt ?? 0)),
  delete_runbook_run: (a) => {
    const ok = db.runbookRuns.delete(a.id as string);
    emit('runbookRun');
    return ok;
  },
  runbook_start: (a) => {
    const rb = db.runbooks.get(a.runbookId as string);
    if (!rb) throw { code: 'notFound', message: 'runbook not found' };
    const ids = a.hostIds as string[];
    if (ids.length === 0) throw { code: 'invalid', message: 'choose at least one host' };
    const values = Object.fromEntries(
      (a.values as { name: string; value: string }[]).map((v) => [v.name, v.value]),
    );
    const run: RunbookRun = {
      id: crypto.randomUUID(),
      runbook: rb.id,
      label: rb.label,
      stepLabels: rb.steps.map((s) => s.label),
      status: 'running',
      waitingStep: null,
      hosts: ids.map((id) => ({
        host: id,
        label: db.hosts.get(id)?.label ?? id,
        steps: rb.steps.map(() => ({
          status: 'pending' as const,
          exitStatus: null,
          output: '',
          note: null,
          startedAt: null,
          finishedAt: null,
        })),
      })),
      startedAt: Date.now(),
      finishedAt: null,
    };
    mockRuns.set(run.id, { stopped: false });
    pushRun(run);
    void playRun(run, rb, values);
    return structuredClone(run);
  },
  runbook_respond: (a) => {
    const ctl = mockRuns.get(a.runId as string);
    if (!ctl?.decide) throw { code: 'notFound', message: 'this run is not waiting' };
    ctl.decide(a.proceed as boolean);
    return null;
  },
  runbook_cancel: (a) => {
    const ctl = mockRuns.get(a.runId as string);
    if (!ctl) throw { code: 'notFound', message: 'this run has ended' };
    ctl.stopped = true;
    ctl.decide?.(false);
    return null;
  },
  list_packages: packages.list,
  save_package: packages.save,
  delete_package: (args: Record<string, unknown>) => {
    // Like the core: the package's snippets stay, without a package.
    for (const s of db.snippets.values()) {
      if (s.package === args.id) s.package = null;
    }
    emit('snippet');
    return packages.remove(args);
  },
  list_forwards: forwards.list,
  save_forward: forwards.save,
  delete_forward: forwards.remove,
  list_known_hosts: knownHosts.list,
  save_known_host: knownHosts.save,
  delete_known_host: knownHosts.remove,
  store_secret: (a) => {
    const id = (a.existing as string | null) ?? crypto.randomUUID();
    db.secrets.set(id, a.value as string);
    return id;
  },
  delete_secret: (a) => db.secrets.delete(a.id as string),
  session_open: (a) => {
    const id = mockSessionOpen(
      a,
      (id) => db.hosts.get(id)?.label,
      (id) => db.hosts.get(id)?.config.ssh.shellIntegration,
      // Termwire draws the prompt with `?prompt=termwire` in the page's address (the mock's
      // other tests read the shell's prompt), unless the setting says the shell's.
      () =>
        new URLSearchParams(window.location.search).get('prompt') === 'termwire' &&
        (db.settings.get('terminal') as { prompt?: string } | undefined)?.prompt !== 'shell',
      () => platform().kind === 'windows',
      // As the core: with "Reopen tabs on start" and "Resume programs" on, unless the host
      // (or its group) says no.
      (hostId) => {
        const t = db.settings.get('terminal') as
          { restoreTabs?: boolean; resumePrograms?: boolean } | undefined;
        const host = hostId === null ? null : db.hosts.get(hostId);
        const groupMode = host?.group ? db.groups.get(host.group)?.config.ssh.resumePrograms : null;
        const mode = host?.config.ssh.resumePrograms ?? groupMode;
        return t?.restoreTabs === true && t.resumePrograms !== false && mode !== 'off';
      },
      (hostId) => {
        const host = db.hosts.get(hostId);
        const groupMode = host?.group ? db.groups.get(host.group)?.config.ssh.resumePrograms : null;
        return host?.config.ssh.resumePrograms ?? groupMode;
      },
      // As the core: local terminals run in the session host with "Reopen tabs on start" and
      // "Keep local terminals running" on.
      {
        owner: () => vault.active ?? '',
        keep: () => {
          const t = db.settings.get('terminal') as
            { restoreTabs?: boolean; keepRunning?: boolean } | undefined;
          return t?.restoreTabs === true && t.keepRunning !== false;
        },
      },
    );
    mockControlOpened((a.request as { control?: string | null }).control, id);
    // `?slowOpen=1`: the id comes only after the shell started (see `slowOpen`).
    return slowOpen() ? new Promise<string>((done) => setTimeout(() => done(id), 1200)) : id;
  },
  session_write: mockSessionWrite,
  // Its output is never held back.
  session_ack: () => undefined,
  session_has_password: () => true,
  session_fill_password: mockFillPassword,
  session_resize: mockSessionResize,
  session_close: mockSessionClose,
  job_stop: mockJobStop,
  session_status_seen: mockSessionStatusSeen,
  session_host_list: () => {
    if (!vault.active || vault.locked) throw { code: 'locked', message: 'the vault is locked' };
    return mockHostedList(vault.active);
  },
  session_host_end: (a) => {
    if (!vault.active || vault.locked) throw { code: 'locked', message: 'the vault is locked' };
    return mockHostedEnd(vault.active, a.id as string);
  },
  session_respond: () => null,
  serial_list_ports: () => [{ path: '/dev/ttyUSB0', description: 'FTDI USB Serial' }],
  terminal_profiles_detect: () => mockProfiles(platform().kind),
  system_fonts: () => [
    { family: 'DejaVu Sans', monospace: false },
    { family: 'DejaVu Sans Mono', monospace: true },
    { family: 'Fira Code', monospace: true },
    { family: 'Inter', monospace: false },
    { family: 'JetBrains Mono', monospace: true },
    { family: 'Noto Serif', monospace: false },
  ],
  prompt_respond: (a) => {
    mockPromptRespond(a.promptId as string, a.response);
    return null;
  },
  sync_list_targets: () => [...db.syncTargets.values()],
  sync_add_target: (a) => {
    const target = {
      id: crypto.randomUUID(),
      label: a.label as string,
      config: a.config,
      secret: null,
      lastSyncAt: null,
      lastError: null,
    } as SyncTarget;
    db.syncTargets.set(target.id, target);
    return target;
  },
  sync_remove_target: (a) => db.syncTargets.delete(a.id as string),
  sync_start_pairing: (a): PairingInfo => {
    checkProof(vault.active ?? '', a.proof as UnlockRequest | null);
    const id = crypto.randomUUID();
    pairingOffer = { id, channel: a.events as PairingChannel };
    const target = [...db.syncTargets.values()][0];
    return {
      id,
      qrSvg: MOCK_QR,
      payload: 'termwire-pair:2:eyJ2ZXJzaW9uIjoyLCJtb2NrIjp0cnVlfQ',
      code: 'K7QM-2XPA',
      addresses: ['192.168.1.20:52814', '[fd12::20]:52814'],
      target: target?.label ?? null,
    };
  },
  sync_cancel_pairing: (a) => {
    if (pairingOffer?.id === a.id) pairingOffer = null;
    return null;
  },
  sync_accept_pairing: mockAcceptPairing,
  // Like the core: a backup becomes a new vault with the file's passphrase, and only while no
  // vault is unlocked (the UI locks the open one first).
  sync_import_file: (a) => {
    if (!vault.locked) throw { code: 'invalid', message: 'lock the open vault first' };
    const name = a.name as string;
    if (vault.vaults.includes(name))
      throw { code: 'invalid', message: 'a vault with this name already exists' };
    db = seed();
    methodsByVault.set(name, { ...NO_METHODS, password: true });
    lastOpened.set(name, Date.now());
    unlockedOnce.add(name);
    vaultState({ vaults: [...vault.vaults, name].sort(), active: name, locked: false });
    return 1342;
  },
  sync_now: (a): SyncSummary => {
    const target = db.syncTargets.get(a.id as string);
    if (target) target.lastSyncAt = Date.now();
    return { uploaded: 0, applied: 0, issues: [] };
  },
  history_list: (a) => {
    const now = Math.floor(Date.now() / 1000);
    // `?history=N`: as many older commands besides (a long history).
    const older = Number(new URLSearchParams(window.location.search).get('history') ?? 0);
    return [
      ...MOCK_HISTORY.map((command, i) => ({
        command,
        count: 12 - i * 3,
        // Two hours, a day, three days and two weeks ago.
        lastUsed: now - ([2, 24, 72, 336][i] ?? 1) * 3600,
      })),
      ...Array.from({ length: older }, (_, i) => ({
        command: `echo older ${String(i + 1)}`,
        count: 1,
        lastUsed: now - (400 + i) * 3600,
      })),
    ]
      .filter((h) => !removedHistory.has(h.command))
      .slice(0, a.limit as number);
  },
  history_remove: (a) => {
    removedHistory.add(a.command as string);
    return null;
  },
  term_complete: mockTermComplete,
  term_context: () => ({ gitHead: 'main' }),
  term_assess_risk: (a) => mockRisk(a.command as string),
  term_vitals: () => ({
    load: 0.42,
    cpus: 4,
    cpuPercent: 12.5,
    memoryTotal: 8 * 1024 ** 3,
    memoryAvailable: 4.6 * 1024 ** 3,
    diskTotal: 80 * 1024 ** 3,
    diskAvailable: 31 * 1024 ** 3,
    uptime: 12 * 86_400,
  }),
  term_commands: () => ({ names: MOCK_COMMAND_NAMES, complete: true }),
  term_command_shapes: () => {
    const leaf = { subcommands: {}, valueOptions: [] };
    const git = {
      subcommands: Object.fromEntries(
        ['add', 'checkout', 'commit', 'diff', 'log', 'pull', 'push', 'status'].map((s) => [
          s,
          s === 'commit' ? { subcommands: {}, valueOptions: ['-m', '--message'] } : leaf,
        ]),
      ),
      valueOptions: ['-C', '-c'],
    };
    return { git };
  },
  // The core sends the script (with the session's key for `tw` and its resume token): the mock
  // shell reads it.
  term_integration_send: (a) => {
    mockSessionWrite({
      id: a.sessionId,
      data: `${btoa('# Termwire shell integration (mock)\n')}\n.\n`,
    });
    return ['bash', 'zsh', 'fish', 'powershell'].includes(a.shell as string);
  },
  term_integration_bootstrap: () => ({
    start: ' true\r',
    powershellStart: ' $null\r',
    cmd: ' rem\r',
    ready: 'TermwireReady',
    bash: mockScript('bash'),
    zsh: mockScript('zsh'),
    fish: mockScript('fish'),
    powershell: mockScript('PowerShell'),
  }),
  // Generation takes a moment, like the real model, and can be cancelled by its request id.
  ai_generate_command: (a) =>
    mockGeneration(a.requestId, {
      command: /delete|remove|wipe/i.test(String(a.prompt))
        ? 'rm -rf ./build'
        : 'find . -type f -size +100M -exec ls -lh {} +',
      explanation: /delete|remove|wipe/i.test(String(a.prompt))
        ? 'Deletes the build folder and everything in it.'
        : 'Lists files larger than 100 MB below the current directory.',
      risk: /delete|remove|wipe/i.test(String(a.prompt)) ? 'high' : 'low',
    }),
  ai_fix_command: (a) =>
    mockGeneration(a.requestId, {
      command: 'git push --set-upstream origin main',
      explanation: 'The branch has no upstream yet; set it while pushing.',
      risk: 'low',
    }),
  ai_cancel_request: (a) => {
    aiRequests.get(a.requestId as string)?.();
    return null;
  },
  // Canned code for the editor: a fix drops stray commas (the e2e file's JSON error), any
  // other instruction upper-cases the selection, and nothing selected inserts a comment.
  ai_edit_code: (a) => {
    const r = a.request as { instruction: string; selection: string };
    const fix = /^fix/i.test(r.instruction);
    return mockGeneration(a.requestId, {
      code: fix
        ? r.selection.replace(/,(\s*[}\]])/g, '$1').replace(/,{2,}/g, ',')
        : r.selection
          ? r.selection.toUpperCase()
          : `// ${r.instruction}`,
      explanation: fix
        ? 'Removes the stray comma.'
        : r.selection
          ? 'Upper-cases the selected code.'
          : 'Adds a comment.',
    });
  },
  ai_explain_code: (a) =>
    mockGeneration(
      a.requestId,
      `This ${String(a.languageId)} code has ${String(String(a.code).split('\n').length)} line(s). It is a mock explanation.`,
    ),
  ai_install: () => null,
  // The model counts as downloaded once the AI is switched on.
  ai_status: () => ({
    state: (db.settings.get('ai') as { enabled?: boolean } | undefined)?.enabled
      ? 'installed'
      : 'notInstalled',
    modelName: 'Qwen2.5-Coder-1.5B-Instruct (Q4_K_M)',
    license: 'Apache-2.0',
    downloaded: 0,
    total: 1117320768,
    error: null,
  }),
  default_ssh_config_path: () => null,
  agent_status: () => agentStatus(),
  agent_save_settings: (a) => {
    agent.settings = { ...agent.settings, ...(a.settings as typeof agent.settings) };
    return agentStatus();
  },
  agent_respond: (a) => {
    const id = a.id as string;
    const pending = agent.pending.get(id);
    if (!pending) throw { code: 'notFound', message: 'the request is no longer pending' };
    agent.pending.delete(id);
    agent.waiters.get(id)?.(a.decision as AgentDecision);
    agent.waiters.delete(id);
    agent.audit.unshift({
      id: crypto.randomUUID(),
      at: Date.now(),
      client: pending.client,
      tool: pending.tool,
      host: pending.host,
      summary: pending.details,
      outcome: a.decision === 'deny' ? 'denied' : 'ok',
      message: null,
    });
    void tauriEmit('agent://audit', agent.audit[0]);
    return null;
  },
  agent_audit_log: () => [...agent.audit],
  agent_rotate_token: () => agentStatus(),
  agent_disconnect_all: () => null,
  agent_editor_respond: respondMockEditor,
  agent_run_terminal_failed: () => null,
  launch_take_pending: () => (vault.locked ? [] : launchQueue.splice(0)),
  default_terminal_status: () => defaultTerminalStatus(),
  default_terminal_set: (a) => {
    integrations.set(a.integration as OsIntegration, Boolean(a.enabled));
    return defaultTerminalStatus();
  },
  default_terminal_open_settings: () => null,
  ...quickHandlers(() => {
    const p = platform();
    return {
      mobile: p.mobile,
      apple: p.kind === 'macos' || p.kind === 'ios',
      windows: p.kind === 'windows',
    };
  }),
  file_associations_status: () => fileAssociationsStatus(),
  file_associations_set: (a) => {
    fileAssociations.set(a.association as FileAssociation, Boolean(a.enabled));
    return fileAssociationsStatus();
  },
  get_settings: (a) => db.settings.get(a.name as string) ?? null,
  // Language servers: see mockLsp.ts.
  ...lspHandlers(() => db.settings.get('editor-lsp') ?? {}),
  git_repo_code: (a) => mockRepoCode(a, trustedFolders()),
  git_clone: (a) => mockClone(a, trustedFolders()),
  git_clone_checkout: (a) => mockCloneCheckout(a, trustedFolders()),
  save_settings: (a) => {
    // Like the core: a settings document is an object.
    if (typeof a.value !== 'object' || a.value === null || Array.isArray(a.value)) {
      throw { code: 'invalid', message: 'settings must be an object' };
    }
    db.settings.set(a.name as string, a.value);
    emit('settings', a.name as string);
    return null;
  },
  delete_settings: (a) => {
    if (db.settings.delete(a.name as string)) emit('settings', a.name as string);
    return null;
  },
  list_settings: (a) =>
    [...db.settings.keys()].filter((name) => name.startsWith(a.prefix as string)).sort(),
};

const agent = {
  settings: {
    enabled: false,
    approval: 'always' as 'always' | 'changesOnly',
    readOnly: false,
    redactSecrets: true,
    terminalControl: true,
    openLinks: true,
    setBrowser: true,
    linkHosts: [] as string[],
    allHosts: true,
    hosts: [] as string[],
  },
  pending: new Map<string, AgentApprovalRequest>(),
  /** Requests whose answer something waits for (`tw` in a mock shell), by id. */
  waiters: new Map<string, (decision: AgentDecision) => void>(),
  audit: [] as AuditEntry[],
};

function agentStatus() {
  const command = '/usr/bin/termwire';
  const desktop = JSON.stringify({ mcpServers: { termwire: { command, args: ['mcp'] } } }, null, 2);
  return {
    supported: true,
    settings: agent.settings,
    listening: agent.settings.enabled,
    error: null,
    clients: [],
    command,
    configs: [
      {
        client: 'claude-code',
        kind: 'shell',
        location: null,
        text: `claude mcp add --scope user termwire -- ${command} mcp`,
      },
      {
        client: 'claude-desktop',
        kind: 'json',
        location: 'claude_desktop_config.json',
        text: desktop,
      },
      { client: 'generic', kind: 'shell', location: null, text: `${command} mcp` },
    ],
  };
}

/** Tabs "other programs" asked for (see `__mockLaunch`). */
const launchQueue: LaunchRequest[] = [];
const integrations = new Map<OsIntegration, boolean>();

function defaultTerminalStatus(): DefaultTerminalStatus {
  const kind = platform().kind;
  const ids: OsIntegration[] =
    kind === 'windows'
      ? ['contextMenu', 'sshLinks', 'appPaths']
      : kind === 'macos'
        ? ['sshLinks', 'scriptFiles']
        : kind === 'linux'
          ? ['defaultTerminal', 'sshLinks']
          : [];
  return {
    integrations: ids.map((id) => {
      const enabled = integrations.get(id) ?? false;
      // Pretend another app is still the Windows default for ssh:// links.
      return {
        id,
        enabled,
        isDefault: kind === 'windows' && id === 'sshLinks' && enabled ? false : null,
      };
    }),
    hasOsSettings: kind === 'windows',
  };
}

const fileAssociations = new Map<FileAssociation, boolean>();

function fileAssociationsStatus(): FileAssociationsStatus {
  const kind = platform().kind;
  const groups: FileAssociation[] = ['text', 'markdown', 'data', 'images', 'media', 'pdf'];
  const ids: FileAssociation[] =
    kind === 'windows'
      ? [...groups, 'openWithMenu']
      : kind === 'macos' || kind === 'linux'
        ? groups
        : [];
  return {
    associations: ids.map((id) => {
      const enabled = fileAssociations.get(id) ?? false;
      // On Windows only the user picks the default: pretend Markdown was picked, nothing else.
      const isDefault =
        kind === 'windows' && enabled && id !== 'openWithMenu' ? id === 'markdown' : null;
      return { id, enabled, isDefault };
    }),
    hasOsSettings: kind === 'windows',
  };
}

/** Simulates `termwire -e …` or an ssh:// link (dev and end-to-end tests). */
function mockLaunch(req: LaunchRequest): void {
  launchQueue.push(req);
  void tauriEmit('launch://request', null);
}

/** Simulates an agent asking for approval (dev and end-to-end tests). */
function mockAgentRequest(details = 'systemctl restart nginx'): string {
  const req: AgentApprovalRequest = {
    id: crypto.randomUUID(),
    client: 'Claude Code 2.1',
    tool: 'run_command',
    title: 'Run command',
    host: 'web-01',
    details,
    destructive: true,
    origin: null,
    link: null,
  };
  agent.pending.set(req.id, req);
  void tauriEmit('agent://approval', req);
  return req.id;
}

/**
 * Simulates links a server asks to open (`tw open URL` or `$BROWSER` there), without a shell:
 * for the dialog on phones (dev and end-to-end tests). `host: null`: an ad-hoc connection.
 */
function mockLinkRequest(urls: string[], host: string | null = 'web-01'): string {
  const links = urls.map(mockLink).filter((l): l is LinkView => typeof l !== 'string');
  const req: AgentApprovalRequest = {
    id: crypto.randomUUID(),
    client: 'tw',
    tool: 'open_link',
    title: 'Open link',
    host,
    details: links.map((l) => l.url).join('\n'),
    destructive: false,
    origin: { sessionId: 'mock-session', terminal: host ?? 'deploy@203.0.113.7', host },
    link: { links, remote: true, canAlways: host !== null },
  };
  agent.pending.set(req.id, req);
  void tauriEmit('agent://approval', req);
  return req.id;
}

const UNLOCKED_ONLY =
  /^(list_|save_|delete_|resolve_|store_|get_settings|sync_(?!accept_pairing|import_file)|history_)/;

/** Registers an additional mock handler (used by feature modules, e.g. terminal sessions). */
export function registerMockHandler(cmd: string, handler: Handler): void {
  handlers[cmd] = handler;
}

let mockClipboard = '';

export function installMockIpc(): void {
  (window as unknown as { __termwireMockIpc: boolean }).__termwireMockIpc = true;
  // The quick terminal's page (`?window=quick`) is its own window, as in the app.
  mockWindows(isQuickUrl(window.location.search) ? 'quick' : 'main');
  installMockFs();
  installMockControl({
    ask: (req) =>
      new Promise((done) => {
        agent.pending.set(req.id, req);
        agent.waiters.set(req.id, done);
        void tauriEmit('agent://approval', req);
      }),
    settings: () => agent.settings,
    allowLinksAlways: (id) => {
      if (!agent.settings.linkHosts.includes(id)) {
        agent.settings = { ...agent.settings, linkHosts: [...agent.settings.linkHosts, id] };
      }
    },
  });
  (window as unknown as { __mockAgentRequest: typeof mockAgentRequest }).__mockAgentRequest =
    mockAgentRequest;
  (window as unknown as { __mockLinkRequest: typeof mockLinkRequest }).__mockLinkRequest =
    mockLinkRequest;
  (window as unknown as { __mockEditorTool: typeof mockEditorTool }).__mockEditorTool =
    mockEditorTool;
  (window as unknown as { __mockPairingPeer: typeof mockPairingPeer }).__mockPairingPeer =
    mockPairingPeer;
  (window as unknown as { __mockLaunch: typeof mockLaunch }).__mockLaunch = mockLaunch;
  (window as unknown as { __mockQuick: typeof mockQuick }).__mockQuick = mockQuick;
  (window as unknown as { __mockConptyPaints: typeof mockConptyPaints }).__mockConptyPaints =
    mockConptyPaints;
  (window as unknown as { __mockOnOutput: typeof mockOnOutput }).__mockOnOutput = mockOnOutput;
  (window as unknown as { __mockScriptedShell: typeof mockScriptedShell }).__mockScriptedShell =
    mockScriptedShell;
  // The session host's terminals end (their shells exit, or the computer restarted).
  (window as unknown as { __mockHostedEndAll: typeof mockHostedEndAll }).__mockHostedEndAll =
    mockHostedEndAll;
  mockIPC(
    (cmd, payload) => {
      const args = (payload ?? {}) as Record<string, unknown>;
      // The clipboard, in memory (the system's needs permissions the tests do not have).
      if (cmd === 'plugin:clipboard-manager|write_text') {
        mockClipboard = typeof args.text === 'string' ? args.text : '';
        return null;
      }
      if (cmd === 'plugin:clipboard-manager|read_text') return mockClipboard;
      // The native open dialog picks `window.__mockOpenPath` (set by a test), else nothing.
      if (cmd === 'plugin:dialog|open') {
        return (window as unknown as { __mockOpenPath?: string }).__mockOpenPath ?? null;
      }
      // Pages opened in the browser, for tests to look at (`window.__openedUrls`).
      if (cmd === 'plugin:opener|open_url') {
        const w = window as unknown as { __openedUrls?: string[] };
        (w.__openedUrls ??= []).push(String(args.url));
        return null;
      }
      if (cmd.startsWith('plugin:')) return null;
      const h = handlers[cmd];
      if (!h) throw { code: 'unsupported', message: `mock: ${cmd} is not implemented` };
      if (UNLOCKED_ONLY.test(cmd)) requireUnlocked();
      return h(args);
    },
    { shouldMockEvents: true },
  );
}

/** A few of the core's risk rules, enough to show the paste guard in the mock UI. */
function mockRisk(command: string): { level: string; reasons: string[] } {
  const rules: [RegExp, string, string][] = [
    [
      /\brm\s+-[a-z]*r[a-z]*f?\b.*(\s\/|~)/,
      'critical',
      'Recursive delete of a top-level directory',
    ],
    [/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, 'high', 'Runs a downloaded script'],
    [/\bmkfs(\.\w+)?\b|\bdd\b.*\bof=\/dev\//, 'critical', 'Writes to a disk device'],
    [/\bgit\s+push\b.*(--force|-f)\b/, 'high', 'Force push'],
  ];
  const hits = rules.filter(([re]) => re.test(command));
  const order = ['low', 'medium', 'high', 'critical'];
  const level = hits.reduce((l, [, lv]) => (order.indexOf(lv) > order.indexOf(l) ? lv : l), 'low');
  return { level, reasons: hits.map(([, , r]) => r) };
}
