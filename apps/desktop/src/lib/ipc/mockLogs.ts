// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Session logs for the browser mock: a few recorded sessions (SSH, a local Windows PowerShell
 * recorded through ConPTY, a serial console) that the Logs view lists and the log viewer
 * opens. The PowerShell log is resized while it runs, and ConPTY then paints the whole screen
 * again at absolute positions at the new size, as the real one does.
 */
import type { LogContent, LogInfo } from './index';

type Handler = (args: Record<string, unknown>) => unknown;

interface MockLog {
  info: LogInfo;
  content: Omit<LogContent, 'recording'>;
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

function seed(): Map<string, MockLog> {
  const now = Date.now();
  const logs: MockLog[] = [
    powershellLog(now - HOUR),
    {
      info: {
        id: id(2),
        hostId: null,
        hostLabel: 'deploy@web-1',
        startedAt: now - 26 * HOUR,
        endedAt: now - 25 * HOUR,
        bytes: 12_288,
        bookmarked: true,
        comment: 'nginx upgrade',
        deviceName: 'DESKTOP-MOCK',
        recording: false,
      },
      content: {
        cols: 80,
        rows: 24,
        duration: 3,
        complete: true,
        events: [
          { time: 0.2, kind: 'o', data: 'deploy@web-1:~$ ' },
          {
            time: 1,
            kind: 'o',
            data: 'sudo apt-get install nginx\r\nnginx is already the newest version (1.26.2).\r\n',
          },
          { time: 3, kind: 'o', data: 'deploy@web-1:~$ ' },
        ],
      },
    },
    {
      info: {
        id: id(3),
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
  ];
  return new Map(logs.map((l) => [l.info.id, l]));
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
      return { ...l.content, recording: l.info.recording };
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
    log_export: (a) => `/home/you/Downloads/session-${a.id as string}.cast`,
  };
}
