// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Session logs for the browser mock: a few recorded sessions (SSH, Mosh, Telnet, a local
 * Windows PowerShell recorded through ConPTY, a serial console) that the Logs view lists and
 * the log viewer opens. The PowerShell log is resized while it runs, and ConPTY then paints the whole screen
 * again at absolute positions at the new size, as the real one does.
 */
import type { LogContent, LogEventDto, LogInfo, LogReadEvent } from './index';

type Handler = (args: Record<string, unknown>) => unknown;

interface MockLog {
  info: LogInfo;
  content: Omit<LogContent, 'recording'> & { events: LogEventDto[] };
}

const HOUR = 3_600_000;
const id = (n: number) => `0190f0e0-1000-7000-8000-${n.toString(16).padStart(12, '0')}`;

const PS_PROMPT = 'PS C:\\Users\\you> ';
const DIR_OUTPUT = [
  '',
  '    Directory: C:\\Users\\you',
  '',
  'Mode                 LastWriteTime         Length Name',
  '----                 -------------         ------ ----',
  'd-----        05.12.2026     09:12                Documents',
  'd-----        05.12.2026     09:12                Downloads',
  '-a----        05.12.2026     09:14           1024 notes.txt',
  '',
];

/** ConPTY's repaint after a resize: every row of the screen at an absolute position. */
function repaint(rows: string[], height: number): string {
  let out = '\x1b[?25l\x1b[H';
  for (let y = 0; y < height; y++) {
    out += `\x1b[${String(y + 1)};1H${rows[y] ?? ''}\x1b[K`;
  }
  return `${out}\x1b[${String(rows.length)};${String((rows.at(-1) ?? '').length + 1)}H\x1b[?25h`;
}

function powershellLog(start: number): MockLog {
  const screen = [PS_PROMPT + 'Get-ChildItem', ...DIR_OUTPUT, PS_PROMPT + 'Write-Output "done"'];
  const wide = 'Long output line that only fits after the terminal was made wider: '.padEnd(
    110,
    '=',
  );
  const events = [
    { time: 0.1, kind: 'o', data: '\x1b[?9001h\x1b[?1004h\x1b[H\x1b[2J' + PS_PROMPT },
    { time: 1.2, kind: 'o', data: 'Get-ChildItem\r\n' + DIR_OUTPUT.join('\r\n') + '\r\n' },
    { time: 1.3, kind: 'o', data: PS_PROMPT },
    { time: 2.5, kind: 'o', data: 'Write-Output "done"\r\ndone\r\n' + PS_PROMPT },
    { time: 3.0, kind: 'r', data: '120x30' },
    { time: 3.0, kind: 'o', data: repaint([...screen, 'done', PS_PROMPT], 30) },
    { time: 4.0, kind: 'o', data: 'Write-Output $wide\r\n' + wide + '\r\n' + PS_PROMPT },
  ];
  return {
    info: {
      id: id(1),
      kind: 'local',
      hostId: null,
      hostLabel: 'Windows PowerShell',
      startedAt: start,
      endedAt: start + 5_000,
      bytes: 4_096,
      bookmarked: false,
      comment: null,
      deviceName: 'DESKTOP-MOCK',
      recording: false,
    },
    content: { cols: 80, rows: 24, duration: 4, complete: true, events },
  };
}

/** A saved host of the mock (`mock.ts` gives host `n` the id `uuid(100 + n)`). */
const hostId = (n: number) => `0190f0e0-0000-7000-8000-${(100 + n).toString(16).padStart(12, '0')}`;

/** A log of `lines` printed one per second after `prompt`. */
function simple(
  n: number,
  info: Partial<LogInfo> & Pick<LogInfo, 'hostLabel' | 'startedAt'>,
  prompt: string,
  lines: string[],
): MockLog {
  const events = [
    { time: 0.2, kind: 'o', data: prompt },
    ...lines.map((line, i) => ({ time: i + 1, kind: 'o', data: `${line}\r\n` })),
    { time: lines.length + 1, kind: 'o', data: prompt },
  ];
  return {
    info: {
      id: id(n),
      kind: 'ssh',
      hostId: null,
      endedAt: info.recording ? null : (info.startedAt ?? 0) + (lines.length + 2) * 1000,
      bytes: 2_048 * (lines.length + 1),
      bookmarked: false,
      comment: null,
      deviceName: 'DESKTOP-MOCK',
      recording: false,
      ...info,
    },
    content: { cols: 80, rows: 24, duration: lines.length + 1, complete: !info.recording, events },
  };
}

function seed(): Map<string, MockLog> {
  const now = Date.now();
  const logs: MockLog[] = [
    powershellLog(now - HOUR),
    simple(
      2,
      {
        kind: 'local',
        hostLabel: 'Windows PowerShell',
        startedAt: now - 10 * 60_000,
        recording: true,
      },
      PS_PROMPT,
      ['Get-Process pwsh', '    214      48    112344     98112       3,52  10244   1 pwsh'],
    ),
    simple(
      3,
      {
        hostId: hostId(4),
        hostLabel: 'web-staging',
        startedAt: now - 26 * HOUR,
        bookmarked: true,
        comment: 'nginx upgrade',
      },
      'deploy@web-staging:~$ ',
      ['sudo apt-get install nginx', 'nginx is already the newest version (1.26.2).'],
    ),
    simple(
      4,
      { hostId: hostId(4), hostLabel: 'web-staging', startedAt: now - 3 * HOUR },
      'deploy@web-staging:~$ ',
      [
        'sudo nginx -t',
        'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok',
        'nginx: configuration file /etc/nginx/nginx.conf test is successful',
      ],
    ),
    simple(
      5,
      { hostId: hostId(1), hostLabel: 'api-prod-eu-1', startedAt: now - 50 * HOUR },
      'deploy@api-prod-eu-1:~$ ',
      [
        'kubectl get pods',
        'NAME                   READY   STATUS    RESTARTS   AGE',
        'api-7d9f8b6c5-x2kqp    1/1     Running   0          3d',
      ],
    ),
    simple(
      9,
      { kind: 'mosh', hostId: hostId(1), hostLabel: 'api-prod-eu-1', startedAt: now - 30 * HOUR },
      'deploy@api-prod-eu-1:~$ ',
      ['uptime', ' 14:02:11 up 41 days,  3:12,  1 user,  load average: 0.08, 0.12, 0.10'],
    ),
    simple(
      6,
      { kind: 'telnet', hostId: hostId(7), hostLabel: 'router', startedAt: now - 5 * 24 * HOUR },
      'router> ',
      ['show interfaces', 'eth0 is up, line protocol is up'],
    ),
    {
      info: {
        id: id(7),
        kind: 'serial',
        hostId: null,
        hostLabel: '/dev/ttyUSB0',
        startedAt: now - 72 * HOUR,
        endedAt: now - 71 * HOUR,
        bytes: 2_048,
        bookmarked: false,
        comment: null,
        deviceName: 'laptop',
        recording: false,
      },
      content: {
        cols: 80,
        rows: 24,
        duration: 2,
        complete: false,
        events: [
          { time: 0.5, kind: 'o', data: 'U-Boot 2024.01\r\nHit any key to stop autoboot:  0\r\n' },
        ],
      },
    },
    // Recorded before logs stored their kind.
    simple(
      8,
      { kind: null, hostLabel: 'zsh', deviceName: 'laptop', startedAt: now - 20 * 24 * HOUR },
      '% ',
      ['git status', 'On branch main'],
    ),
  ];
  return new Map(logs.map((l) => [l.info.id, l]));
}

/** Output text of a log as lines, without escape sequences. */
function outputLines(l: MockLog): string[] {
  const text = l.content.events
    .filter((e) => e.kind === 'o')
    .map((e) => e.data)
    .join('')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[=>]/g, '');
  return text.split(/\r?\n|\r/).map((line) => line.trim());
}

let logs = seed();

/** Logs back to the seeded ones (for tests). */
export function resetMockLogs(): void {
  logs = seed();
}

const notFound = () => ({ code: 'notFound', message: 'log not found' });

export function logHandlers(emit: (kind: string) => void): Record<string, Handler> {
  return {
    list_logs: () =>
      [...logs.values()].map((l) => l.info).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0)),
    log_read: (a) => {
      const l = logs.get(a.id as string);
      if (!l) throw { code: 'notFound', message: 'the log file is missing' };
      const channel = a.events as { onmessage: (m: LogReadEvent) => void };
      const { events, ...summary } = l.content;
      channel.onmessage({ type: 'events', events });
      channel.onmessage({ type: 'end', content: { ...summary, recording: l.info.recording } });
      return null;
    },
    log_bookmark: (a) => {
      const l = logs.get(a.id as string);
      if (!l) throw notFound();
      const comment = (a.comment as string | null | undefined) ?? null;
      const bookmarked = a.bookmarked as boolean;
      const text = comment?.trim() ?? '';
      l.info = {
        ...l.info,
        bookmarked,
        comment: comment !== null || !bookmarked ? text || null : l.info.comment,
      };
      emit('log');
      return null;
    },
    log_delete: (a) => {
      const l = logs.get(a.id as string);
      if (l?.info.bookmarked) {
        throw { code: 'invalid', message: 'remove the bookmark before deleting this log' };
      }
      logs.delete(a.id as string);
      emit('log');
      return null;
    },
    log_delete_all: () => {
      let deleted = 0;
      for (const [key, l] of logs) {
        if (l.info.bookmarked || l.info.recording) continue;
        logs.delete(key);
        deleted++;
      }
      if (deleted > 0) emit('log');
      return deleted;
    },
    logs_search: (a) => {
      const query = (a.query as string).trim().toLowerCase();
      if (!query) return [];
      return (a.ids as string[]).flatMap((logId) => {
        const l = logs.get(logId);
        if (!l) return [];
        const found = outputLines(l).filter((line) => line.toLowerCase().includes(query));
        if (found.length === 0) return [];
        return [
          {
            id: logId,
            total: found.length,
            matches: found.slice(0, 20).map((line) => ({ time: 0, line })),
          },
        ];
      });
    },
    log_export: (a) => `/home/you/Downloads/session-${a.id as string}.cast`,
  };
}
