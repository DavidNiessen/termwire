// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { localTitle, pickHost, type HostCandidate } from './launch';

const host = (over: Partial<HostCandidate>): HostCandidate => ({
  id: 'h',
  address: 'example.com',
  port: 22,
  username: null,
  lastConnectedAt: null,
  ...over,
});

describe('pickHost', () => {
  it('matches address and port, ignoring case and brackets', () => {
    const hosts = [host({ id: 'a', address: 'Example.COM' }), host({ id: 'b', port: 2222 })];
    expect(pickHost(hosts, { host: 'example.com', port: null, username: null })).toBe('a');
    expect(pickHost(hosts, { host: 'example.com.', port: 22, username: null })).toBe('a');
    expect(pickHost(hosts, { host: 'example.com', port: 2222, username: null })).toBe('b');
    expect(pickHost(hosts, { host: 'example.com', port: 2200, username: null })).toBeNull();
    expect(
      pickHost([host({ id: 'v6', address: 'fd00::1' })], {
        host: '[FD00::1]',
        port: null,
        username: null,
      }),
    ).toBe('v6');
  });

  it('needs the same user when the link names one', () => {
    const hosts = [
      host({ id: 'root', username: 'root' }),
      host({ id: 'deploy', username: 'deploy' }),
      host({ id: 'nobody' }),
    ];
    expect(pickHost(hosts, { host: 'example.com', port: null, username: 'deploy' })).toBe('deploy');
    // A saved host with another (or no) user is not used for someone else: quick connect.
    expect(pickHost(hosts, { host: 'example.com', port: null, username: 'admin' })).toBeNull();
  });

  it('prefers the most recently used host', () => {
    const hosts = [
      host({ id: 'old', lastConnectedAt: 1 }),
      host({ id: 'new', lastConnectedAt: 5 }),
      host({ id: 'never' }),
    ];
    expect(pickHost(hosts, { host: 'example.com', port: null, username: null })).toBe('new');
  });

  it('does not match other hosts', () => {
    expect(pickHost([host({})], { host: 'example.org', port: null, username: null })).toBeNull();
    expect(pickHost([], { host: 'example.com', port: null, username: null })).toBeNull();
  });
});

describe('localTitle', () => {
  it('uses the title, else the program name', () => {
    expect(localTitle({ title: 'Logs', program: 'tail' })).toBe('Logs');
    expect(localTitle({ title: null, program: '/usr/bin/htop' })).toBe('htop');
    expect(localTitle({ title: null, program: 'C:\\Tools\\Far.EXE' })).toBe('Far');
    expect(localTitle({ title: null, program: null })).toBe('Local');
  });
});
