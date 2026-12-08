// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { findProjectRoot } from './projectRoot';

/** A file system of folders and the names in them. */
function folders(tree: Record<string, string[]>) {
  return (dir: string) => Promise.resolve(tree[dir] ?? []);
}

describe('findProjectRoot', () => {
  it('takes the closest folder with a marker of the language', async () => {
    const list = folders({
      '/home/you/app/src': ['main.rs'],
      '/home/you/app': ['Cargo.toml', '.git'],
    });
    expect(await findProjectRoot('/home/you/app/src/main.rs', 'rust', null, list)).toBe(
      '/home/you/app',
    );
  });

  it("starts JVM servers at the Gradle build's root, above the module", async () => {
    const list = folders({
      '/w/shop/orders/src/test/kotlin': ['RedirectChainRunTest.kt'],
      '/w/shop/orders/src/test': ['kotlin'],
      '/w/shop/orders/src': ['main', 'test'],
      '/w/shop/orders': ['build.gradle.kts', 'src'],
      '/w/shop': ['settings.gradle.kts', 'build.gradle.kts', 'orders', '.git'],
    });
    const file = '/w/shop/orders/src/test/kotlin/RedirectChainRunTest.kt';
    expect(await findProjectRoot(file, 'kotlin', null, list)).toBe('/w/shop');
    expect(await findProjectRoot(file.replace('.kt', '.java'), 'java', null, list)).toBe('/w/shop');
  });

  it('takes the outermost module of a Maven build', async () => {
    const list = folders({
      '/w/shop/orders/src': ['main'],
      '/w/shop/orders': ['pom.xml', 'src'],
      '/w/shop': ['pom.xml', 'orders', '.git'],
      '/w': ['notes.txt'],
    });
    expect(await findProjectRoot('/w/shop/orders/src/Main.kt', 'kotlin', null, list)).toBe(
      '/w/shop',
    );
  });

  it('keeps a single module where there is no build above it', async () => {
    const list = folders({
      '/w/tool': ['build.gradle.kts', '.git'],
    });
    expect(await findProjectRoot('/w/tool/Main.kt', 'kotlin', null, list)).toBe('/w/tool');
  });

  it("stays inside the editor tab's folder", async () => {
    const list = folders({
      '/w/shop/orders': ['build.gradle.kts'],
      '/w/shop': ['settings.gradle.kts'],
    });
    expect(await findProjectRoot('/w/shop/orders/Main.kt', 'kotlin', '/w/shop/orders', list)).toBe(
      '/w/shop/orders',
    );
  });

  it("falls back to the tab's folder, else the file's", async () => {
    const list = folders({});
    expect(await findProjectRoot('/w/a/b.kt', 'kotlin', '/w', list)).toBe('/w');
    expect(await findProjectRoot('/w/a/notes.txt', 'plaintext', null, list)).toBe('/w/a');
  });
});
