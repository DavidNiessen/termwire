// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { MAX_LINE, MAX_PER_LINE, browserUrl, findPorts } from './detect';

const ports = (line: string) => findPorts(line).map((p) => p.port);

describe('findPorts', () => {
  it('finds what dev servers print', () => {
    expect(findPorts('  ➜  Local:   http://localhost:5173/')).toEqual([
      { port: 5173, host: 'localhost', scheme: 'http', path: '/' },
    ]);
    expect(findPorts(' * Running on http://127.0.0.1:5000')).toEqual([
      { port: 5000, host: '127.0.0.1', scheme: 'http', path: '/' },
    ]);
    expect(findPorts('Starting development server at http://127.0.0.1:8000/')[0]?.port).toBe(8000);
    expect(findPorts('* Listening on http://[::1]:3000')).toEqual([
      { port: 3000, host: '::1', scheme: 'http', path: '/' },
    ]);
    expect(findPorts('Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...')).toEqual([
      { port: 8000, host: 'localhost', scheme: 'http', path: '/' },
    ]);
    expect(findPorts('Example app listening on port 3000')).toEqual([
      { port: 3000, host: 'localhost', scheme: 'http', path: '/' },
    ]);
    expect(ports('2026/12/11 10:00:00 Listening on :8080')).toEqual([8080]);
    expect(ports('server listening at 4000.')).toEqual([4000]);
    expect(ports('Server started, PORT: 9000')).toEqual([9000]);
    expect(ports('Server running on :::3000')).toEqual([3000]);
    expect(ports('listening on [::]:4321')).toEqual([4321]);
    expect(ports('0.0.0.0:8080->80/tcp, :::8080->80/tcp')).toEqual([8080]);
  });

  it('keeps the scheme and the path, not the query', () => {
    expect(findPorts('https://localhost:8443/app/index.html?token=secret#x')).toEqual([
      { port: 8443, host: 'localhost', scheme: 'https', path: '/app/index.html' },
    ]);
    expect(findPorts('Jupyter at http://localhost:8888/lab?token=abc')[0]?.path).toBe('/lab');
    expect(findPorts('see http://localhost:3000/docs.')[0]?.path).toBe('/docs');
    expect(findPorts('ws://localhost:24678/hmr')[0]).toMatchObject({ scheme: 'http' });
    expect(findPorts('(http://localhost:3000/a%20b)')[0]?.path).toBe('/a%20b');
    expect(findPorts('http://localhost:3000/a%zz')[0]?.path).toBe('/');
    expect(findPorts(`http://localhost:3000/${'a'.repeat(300)}`)[0]?.path).toBe('/');
    expect(browserUrl({ scheme: 'https', path: '/app' }, 8444)).toBe('https://localhost:8444/app');
  });

  it('leaves out other machines, connection strings and failures', () => {
    for (const line of [
      'Network: http://192.168.1.20:5173/',
      'http://10.127.0.0.1:80',
      'http://notlocalhost:80',
      'http://localhost.example.com:80',
      'postgres://app:pw@localhost:5432/app',
      'redis://localhost:6379',
      'ssh me@localhost:22',
      'DATABASE_URL=localhost:5432',
      'Error: listen EADDRINUSE: address already in use :::3000',
      'Port 3000 is already in use, trying another one...',
      'Failed to connect to localhost port 8080',
      'curl: (7) Could not connect to 127.0.0.1:9000',
      '12:30:45 build done',
      'exported 3 ports',
      'the report: 12',
      'localhost:0',
      'localhost:65536',
      'localhost:123456',
      'localhost:3000abc',
      'localhost:3000.5',
      '127.0.0.256:80',
      '127.0.0:80',
      'listening on 10.0.0.5',
      'port 3000',
    ]) {
      expect(findPorts(line), line).toEqual([]);
    }
  });

  it('counts each port once and bounds what a line gives', () => {
    expect(ports('localhost:3000 and http://127.0.0.1:3000/ on port 3000')).toEqual([3000]);
    const many = Array.from({ length: 50 }, (_, i) => `localhost:${String(3000 + i)}`).join(' ');
    expect(findPorts(many)).toHaveLength(MAX_PER_LINE);
  });

  it('stays linear on long and hostile lines', () => {
    const hostile = [
      ':'.repeat(200_000),
      ':1'.repeat(100_000),
      'localhost:'.repeat(20_000),
      '127.'.repeat(50_000),
      'port '.repeat(40_000),
      'listening on '.repeat(15_000),
      'listen port '.repeat(10_000),
      `http://localhost:1/${'/'.repeat(100_000)}`,
    ];
    const start = performance.now();
    for (const line of hostile) findPorts(line);
    expect(performance.now() - start).toBeLessThan(500);
    // Only the start of a long line is looked at.
    expect(findPorts(`${' '.repeat(MAX_LINE)}localhost:3000`)).toEqual([]);
    expect(ports(`${' '.repeat(MAX_LINE - 20)}localhost:3000`)).toEqual([3000]);
  });

  it('matches letters in any case, without being thrown by other scripts', () => {
    expect(ports('LISTENING ON PORT 3000')).toEqual([3000]);
    expect(ports('HTTP://LOCALHOST:3000/')).toEqual([3000]);
    // `İ` grows when lowered with toLowerCase: the positions must not shift.
    expect(findPorts('İİİİ http://localhost:3000/Path')[0]?.path).toBe('/Path');
  });
});
