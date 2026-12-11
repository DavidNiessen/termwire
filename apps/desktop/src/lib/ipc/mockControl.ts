// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The app's side of `tw` in the browser mock: `tw run`, `tw capture` and `tw ls` typed in a
 * mock shell ask for approval like the core does (the dialog names the terminal), open the new
 * terminal through `agent://run-terminal` and type the command once its prompt shows. `tw open
 * URL` asks as the core does for a server's links (a local shell does not ask) and records the
 * links it would open in `window.__mockOpenedLinks`. Enough for developing the UI and for
 * end-to-end tests; never part of the Tauri runtime path.
 */
import { emit as tauriEmit } from '@tauri-apps/api/event';

import type { AgentApprovalRequest, AgentDecision, LinkView, RunTerminalRequest } from './index';
import { mockAtPrompt, mockTranscript, setMockControl, type MockControlCall } from './mockShell';

interface Deps {
  /** Shows the approval dialog; resolves with the user's answer. */
  ask: (req: AgentApprovalRequest) => Promise<AgentDecision>;
  /** Terminal control is on, and read-only mode; links. */
  settings: () => {
    terminalControl: boolean;
    readOnly: boolean;
    openLinks: boolean;
    linkHosts: string[];
  };
  /** Keeps links of saved host `id` allowed ("Always"). */
  allowLinksAlways: (id: string) => void;
}

/** The links the mock "opened" in the browser, oldest first (`window.__mockOpenedLinks`). */
const openedLinks: string[] = [];
(globalThis as unknown as { __mockOpenedLinks: string[] }).__mockOpenedLinks = openedLinks;

/**
 * A link as the core checks it (`term_intel::link`), close enough for the mock: http, https
 * and mailto only, no spaces, controls or credentials; the browser's URL parser gives the
 * ASCII form (punycode hosts).
 */
export function mockLink(raw: string): LinkView | string {
  // eslint-disable-next-line no-control-regex -- control characters are what is refused
  if (/[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/.test(raw)) {
    return 'the link has spaces, control or invisible characters (encode them as %XX)';
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return `'${raw.slice(0, 80)}' is not a link`;
  }
  const scheme = u.protocol.slice(0, -1);
  if (!['http', 'https', 'mailto'].includes(scheme)) {
    return `only http, https and mailto links open in the browser, not ${scheme}: links`;
  }
  if (u.username || u.password) return 'links with a user name or password in them are not opened';
  if (scheme !== 'mailto' && !u.hostname) return 'the link names no site';
  const host = u.hostname;
  return {
    url: u.href,
    site: scheme === 'mailto' ? u.pathname : u.host,
    scheme,
    idn: host.split('.').some((l) => l.startsWith('xn--')),
    loopback:
      /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0)$/.test(host) ||
      host.endsWith('.localhost'),
  };
}

/** Terminals `tw run` opened, by session id: their label. */
const labels = new Map<string, string>();
/** Terminals being opened, by request id. */
const opening = new Map<string, (session: string) => void>();
/** "Allow for this session" answers: calling terminal, tool and target. */
const grants = new Set<string>();

/** Called by the mock's `session_open`: the terminal of a `tw run` request opened. */
export function mockControlOpened(requestId: string | null | undefined, session: string): void {
  if (!requestId) return;
  opening.get(requestId)?.(session);
  opening.delete(requestId);
}

/** The terminal `needle` names (a `tw run` label, or an id or its start), if open. */
function resolve(needle: string): string | null {
  for (const [id, label] of labels)
    if (label === needle && mockTranscript(id, 1) !== null) return id;
  if (needle.length >= 4) {
    for (const id of labels.keys()) if (id.startsWith(needle)) return id;
  }
  return null;
}

const until = async (ok: () => boolean, ms: number) => {
  const start = Date.now();
  while (!ok() && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 50));
  return ok();
};

export function installMockControl(deps: Deps): void {
  const approve = async (
    call: MockControlCall,
    tool: string,
    title: string,
    target: string,
    details: string,
    destructive: boolean,
  ): Promise<boolean> => {
    const key = `${call.session}\n${tool}\n${target}`;
    if (grants.has(key)) return true;
    const local = call.host === 'localhost';
    const decision = await deps.ask({
      id: crypto.randomUUID(),
      client: 'tw',
      tool,
      title,
      host: local ? null : call.host,
      details,
      destructive,
      origin: {
        sessionId: call.session,
        terminal: labels.get(call.session) ?? (local ? 'Local' : call.host),
        host: local ? null : call.host,
      },
      link: null,
    });
    if (decision === 'allowSession') grants.add(key);
    return decision !== 'deny';
  };

  setMockControl(async (call) => {
    const [sub, ...rest] = call.argv;
    const { terminalControl, readOnly, openLinks, linkHosts } = deps.settings();
    const fail = (message: string) => {
      call.write(`tw: ${message}\n`);
      return 1;
    };
    if (sub === 'open') {
      if (!openLinks) {
        return fail(
          'opening links from terminals was turned off by the user (Settings → AI agents)',
        );
      }
      const links: LinkView[] = [];
      for (const raw of rest.filter((a) => a !== '--json')) {
        const l = mockLink(raw);
        if (typeof l === 'string') {
          call.write(`tw: tw open: ${l}\n`);
          return 2;
        }
        links.push(l);
      }
      const local = call.host === 'localhost';
      const grant = `${call.hostId ?? call.session}\nopen_link`;
      const always = call.hostId !== null && linkHosts.includes(call.hostId);
      if (!(local || always || grants.has(grant))) {
        const decision = await deps.ask({
          id: crypto.randomUUID(),
          client: 'tw',
          tool: 'open_link',
          title: links.length === 1 ? 'Open link' : `Open ${String(links.length)} links`,
          host: call.hostId ? call.host : null,
          details: links.map((l) => l.url).join('\n'),
          destructive: false,
          origin: {
            sessionId: call.session,
            terminal: labels.get(call.session) ?? call.host,
            host: call.hostId ? call.host : null,
          },
          link: { links, remote: true, canAlways: call.hostId !== null },
        });
        if (decision === 'deny') {
          return fail('The link was not opened: the user cancelled it in Termwire.');
        }
        if (decision === 'allowSession' || decision === 'allowAlways') grants.add(grant);
        if (decision === 'allowAlways' && call.hostId) deps.allowLinksAlways(call.hostId);
      }
      openedLinks.push(...links.map((l) => l.url));
      // As the core records it: the settings and the activity list read again.
      await tauriEmit('agent://audit', {
        id: crypto.randomUUID(),
        at: Date.now(),
        client: 'tw',
        tool: 'open_link',
        host: call.host,
        summary: links.map((l) => l.url).join(' '),
        outcome: 'ok',
        message: null,
      });
      return 0;
    }
    if (!terminalControl) {
      return fail('terminal control with tw was turned off by the user (Settings → AI agents)');
    }
    const opt = (name: string) => {
      const i = rest.indexOf(name);
      return i >= 0 ? (rest[i + 1] ?? '') : null;
    };
    switch (sub) {
      case 'ls': {
        for (const [id, label] of labels) call.write(`${id.slice(0, 8)}   ${label}\n`);
        return 0;
      }
      case 'capture': {
        const t = opt('-t') ?? opt('--target');
        const id = t ? resolve(t) : call.session;
        if (!id) return fail(`no open terminal is named “${t ?? ''}”`);
        const label = labels.get(id) ?? id.slice(0, 8);
        const ok = await approve(
          call,
          'read_terminal',
          'Read terminal output',
          id,
          `Read the output of the terminal “${label}”`,
          false,
        );
        if (!ok) return fail('The user denied this in Termwire.');
        const lines = Number.parseInt(opt('--lines') ?? '50', 10) || 50;
        call.write(`${mockTranscript(id, lines) ?? ''}\n`);
        return 0;
      }
      case 'run': {
        if (readOnly) {
          return fail(
            'Termwire only allows tw to read terminals (read-only mode in Settings → AI agents)',
          );
        }
        const dash = rest.indexOf('--');
        const command = (dash >= 0 ? rest.slice(dash + 1) : rest.filter((a) => !a.startsWith('-')))
          .join(' ')
          .trim();
        if (!command) return fail('usage: tw run [OPTIONS] -- COMMAND...');
        const split = opt('--split');
        const label = opt('--label');
        const anchorLabel = labels.get(call.session) ?? 'Local';
        const where = split
          ? `A new pane ${split} of it, like the terminal “${anchorLabel}”`
          : `A new tab, like the terminal “${anchorLabel}”`;
        const ok = await approve(
          call,
          'run_in_terminal',
          'Run in new terminal',
          call.host,
          `${where}, runs:\n\n${command}\n\nThe terminal stays open afterwards.`,
          true,
        );
        if (!ok) return fail('The user denied this in Termwire.');
        const requestId = crypto.randomUUID();
        const opened = new Promise<string>((done) => opening.set(requestId, done));
        const req: RunTerminalRequest = {
          requestId,
          anchor: call.session,
          hostId: null,
          split,
          label,
          cwd: null,
          focus: !rest.includes('--no-focus'),
        };
        await tauriEmit('agent://run-terminal', req);
        const session = await Promise.race([
          opened,
          new Promise<null>((r) => setTimeout(() => r(null), 10_000)),
        ]);
        if (!session) return fail('the terminal did not open in time');
        if (label) labels.set(session, label);
        if (!(await until(() => mockAtPrompt(session), 10_000))) {
          return fail('the new terminal never showed a prompt');
        }
        // As the core does where the app edits the command line: typed through the UI.
        await tauriEmit('agent://type-at-prompt', { sessionId: session, text: command, run: true });
        call.write(`${session}\n`);
        return 0;
      }
      default:
        return fail(`tw ${sub ?? ''} is not part of the mock`);
    }
  });
}
