// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { draggedIds, dropAttr, dropTargetFromElement, hostsToMove } from './hostDrag';
import { newGroup, newHost } from './model';

describe('host drag', () => {
  it('carries the multi-selection only when the dragged host is part of it', () => {
    const multi = new Set(['a', 'b']);
    expect(draggedIds('a', multi)).toEqual(['a', 'b']);
    expect(draggedIds('c', multi)).toEqual(['c']);
    expect(draggedIds('a', new Set())).toEqual(['a']);
  });

  it('moves only the hosts that are not in the target group yet', () => {
    const prod = newGroup(null);
    const lab = newGroup(null);
    const web = newHost(prod.id);
    const db = newHost(lab.id);
    const loose = newHost(null);
    const hosts = [web, db, loose];
    expect(hostsToMove(hosts, [web.id, db.id], prod.id)).toEqual([db.id]);
    expect(hostsToMove(hosts, [web.id], prod.id)).toEqual([]);
    expect(hostsToMove(hosts, [web.id, loose.id], null)).toEqual([web.id]);
    expect(hostsToMove(hosts, [loose.id], null)).toEqual([]);
    // Unknown ids (a host deleted meanwhile) are skipped.
    expect(hostsToMove(hosts, ['gone', db.id], prod.id)).toEqual([db.id]);
  });

  it('resolves the drop target from the innermost marked element', () => {
    document.body.innerHTML = `
      <nav><button data-host-drop="${dropAttr(null)}"><span id="all">All hosts</span></button></nav>
      <div data-host-drop="outer"><button data-host-drop="g1"><span id="label">Prod</span></button></div>
      <p id="elsewhere">nothing</p>`;
    const byId = (id: string) => document.getElementById(id);
    expect(dropTargetFromElement(byId('label'))).toEqual({ group: 'g1' });
    expect(dropTargetFromElement(byId('all'))).toEqual({ group: null });
    expect(dropTargetFromElement(byId('elsewhere'))).toBeNull();
    expect(dropTargetFromElement(null)).toBeNull();
  });
});
