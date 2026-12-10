// SPDX-License-Identifier: GPL-3.0-or-later
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Card, Heading, SubHeadings } from './misc';
import { Dialog } from './overlay';

const level = (name: string) => screen.getByRole('heading', { name }).tagName;

describe('headings', () => {
  it('are sections of a page (h2) for its cards, their own sections one below', () => {
    render(
      <>
        <h1>Settings</h1>
        <Card title="General">
          <Card title="Startup">x</Card>
        </Card>
        <Card>
          <Heading>Graphite</Heading>
        </Card>
      </>,
    );
    expect(level('General')).toBe('H2');
    expect(level('Startup')).toBe('H3');
    // A card without a title adds no level.
    expect(level('Graphite')).toBe('H2');
  });

  it('follow a heading that groups them, and a dialog’s title', () => {
    const { unmount } = render(
      <>
        <h2>Security</h2>
        <SubHeadings>
          <Card title="Unlock methods">x</Card>
        </SubHeadings>
      </>,
    );
    expect(level('Unlock methods')).toBe('H3');
    unmount();
    render(
      <Dialog open onOpenChange={() => undefined} title="Edit host">
        <Card title="Connection">x</Card>
      </Dialog>,
    );
    expect(level('Edit host')).toBe('H2');
    expect(level('Connection')).toBe('H3');
  });
});
