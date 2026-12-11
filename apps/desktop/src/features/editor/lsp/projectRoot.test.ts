// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { findProjectRoot, type RootBounds } from './projectRoot';

/** A file system of folders (the names in them) and files (their text). */
function files(tree: Record<string, string[]>, texts: Record<string, string> = {}) {
  const read: string[] = [];
  return {
    list: (dir: string) => Promise.resolve(tree[dir] ?? []),
    read: (path: string) => {
      read.push(path);
      return Promise.resolve(texts[path] ?? null);
    },
    reads: read,
  };
}

const NONE: RootBounds = { tab: null, home: null };
const HOME: RootBounds = { tab: null, home: '/home/you' };

describe('findProjectRoot', () => {
  it('takes the closest folder with a marker of the language', async () => {
    const fs = files({
      '/home/you/app/src': ['main.rs'],
      '/home/you/app': ['Cargo.toml', '.git'],
    });
    expect(await findProjectRoot('/home/you/app/src/main.rs', 'rust', HOME, fs)).toBe(
      '/home/you/app',
    );
  });

  it("starts rust-analyzer at the Cargo workspace's root, above the crate", async () => {
    const fs = files(
      {
        '/w/mono/crates/core/src': ['lib.rs'],
        '/w/mono/crates/core': ['Cargo.toml', 'src'],
        '/w/mono/crates': ['core', 'cli'],
        '/w/mono': ['Cargo.toml', 'crates', '.git'],
      },
      {
        '/w/mono/crates/core/Cargo.toml': '[package]\nname = "core"\n',
        '/w/mono/Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n',
      },
    );
    expect(await findProjectRoot('/w/mono/crates/core/src/lib.rs', 'rust', NONE, fs)).toBe(
      '/w/mono',
    );
  });

  it('knows a workspace from its tables alone, and keeps crates it leaves out apart', async () => {
    const tree = {
      '/w/mono/tools/gen': ['Cargo.toml', 'main.rs'],
      '/w/mono/tools': ['gen'],
      '/w/mono/core': ['Cargo.toml', 'lib.rs'],
      '/w/mono': ['Cargo.toml', '.git'],
    };
    const crate = { '/w/mono/tools/gen/Cargo.toml': '[package]\nname = "gen"\n' };
    const deps = '[workspace.dependencies]\nserde = "1"\n';
    const fs = files(tree, { ...crate, '/w/mono/Cargo.toml': deps });
    expect(await findProjectRoot('/w/mono/tools/gen/main.rs', 'rust', NONE, fs)).toBe('/w/mono');

    const excluding =
      '[workspace]\nmembers = ["core"]\nexclude = [\n  "tools/gen",\n]\n\n[profile.release]\n';
    const apart = files(tree, { ...crate, '/w/mono/Cargo.toml': excluding });
    expect(await findProjectRoot('/w/mono/tools/gen/main.rs', 'rust', NONE, apart)).toBe(
      '/w/mono/tools/gen',
    );
    expect(await findProjectRoot('/w/mono/core/lib.rs', 'rust', NONE, apart)).toBe('/w/mono');
  });

  it("starts the TypeScript server at a monorepo's top, above the package", async () => {
    const fs = files({
      '/w/mono/packages/ui/src': ['button.tsx'],
      '/w/mono/packages/ui': ['package.json', 'tsconfig.json', 'src'],
      '/w/mono/packages': ['ui', 'api'],
      '/w/mono': ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.git'],
    });
    const file = '/w/mono/packages/ui/src/button.tsx';
    expect(await findProjectRoot(file, 'typescript', NONE, fs)).toBe('/w/mono');
    expect(await findProjectRoot(file.replace('.tsx', '.jsx'), 'javascript', NONE, fs)).toBe(
      '/w/mono',
    );
  });

  it("knows an npm workspace's top from its package.json", async () => {
    const fs = files(
      {
        '/w/mono/apps/web': ['package.json', 'index.ts'],
        '/w/mono/apps': ['web'],
        '/w/mono': ['package.json', '.git'],
      },
      {
        '/w/mono/apps/web/package.json': '{"name":"web"}',
        '/w/mono/package.json': '{"private":true,"workspaces":["apps/*"]}',
      },
    );
    expect(await findProjectRoot('/w/mono/apps/web/index.ts', 'typescript', NONE, fs)).toBe(
      '/w/mono',
    );
  });

  it('keeps a package with an install of its own apart from the repository around it', async () => {
    const fs = files({
      '/w/site/docs': ['package.json', 'package-lock.json', 'index.js'],
      '/w/site': ['package.json', 'pnpm-lock.yaml', '.git'],
    });
    expect(await findProjectRoot('/w/site/docs/index.js', 'javascript', NONE, fs)).toBe(
      '/w/site/docs',
    );
  });

  it('starts gopls at the go.work above the module', async () => {
    const fs = files({
      '/w/svc/api': ['go.mod', 'main.go'],
      '/w/svc': ['go.work', 'api', 'lib', '.git'],
    });
    expect(await findProjectRoot('/w/svc/api/main.go', 'go', NONE, fs)).toBe('/w/svc');
  });

  it("starts C# servers at the solution's folder, above the project", async () => {
    const fs = files({
      '/w/shop/Orders': ['Orders.csproj', 'Order.cs'],
      '/w/shop': ['Shop.sln', 'Orders', '.git'],
    });
    expect(await findProjectRoot('/w/shop/Orders/Order.cs', 'csharp', NONE, fs)).toBe('/w/shop');
  });

  it('takes the outermost CMake folder of a chain of subdirectories', async () => {
    const fs = files({
      '/w/eng/src/net': ['CMakeLists.txt', 'socket.cpp'],
      '/w/eng/src': ['CMakeLists.txt', 'net'],
      '/w/eng': ['CMakeLists.txt', 'src', '.git'],
    });
    expect(await findProjectRoot('/w/eng/src/net/socket.cpp', 'cpp', NONE, fs)).toBe('/w/eng');
  });

  it("starts JVM servers at the Gradle build's root, above the module", async () => {
    const fs = files({
      '/w/shop/orders/src/test/kotlin': ['RedirectChainRunTest.kt'],
      '/w/shop/orders/src/test': ['kotlin'],
      '/w/shop/orders/src': ['main', 'test'],
      '/w/shop/orders': ['build.gradle.kts', 'src'],
      '/w/shop': ['settings.gradle.kts', 'build.gradle.kts', 'orders', '.git'],
    });
    const file = '/w/shop/orders/src/test/kotlin/RedirectChainRunTest.kt';
    expect(await findProjectRoot(file, 'kotlin', NONE, fs)).toBe('/w/shop');
    expect(await findProjectRoot(file.replace('.kt', '.java'), 'java', NONE, fs)).toBe('/w/shop');
  });

  it('takes the outermost module of a Maven build', async () => {
    const fs = files({
      '/w/shop/orders/src': ['main'],
      '/w/shop/orders': ['pom.xml', 'src'],
      '/w/shop': ['pom.xml', 'orders', '.git'],
      '/w': ['pom.xml'],
    });
    expect(await findProjectRoot('/w/shop/orders/src/Main.kt', 'kotlin', NONE, fs)).toBe('/w/shop');
  });

  it('keeps a single module where there is no build above it', async () => {
    const fs = files({
      '/w/tool': ['build.gradle.kts', '.git'],
    });
    expect(await findProjectRoot('/w/tool/Main.kt', 'kotlin', NONE, fs)).toBe('/w/tool');
  });

  it("looks above the editor tab's folder within its repository", async () => {
    const fs = files({
      '/w/shop/orders': ['build.gradle.kts'],
      '/w/shop': ['settings.gradle.kts', '.git'],
    });
    const tab = { tab: '/w/shop/orders', home: null };
    expect(await findProjectRoot('/w/shop/orders/Main.kt', 'kotlin', tab, fs)).toBe('/w/shop');
  });

  it("stays inside the editor tab's folder outside a repository", async () => {
    const fs = files({
      '/w/shop/orders': ['build.gradle.kts'],
      '/w/shop': ['settings.gradle.kts'],
    });
    const tab = { tab: '/w/shop/orders', home: null };
    expect(await findProjectRoot('/w/shop/orders/Main.kt', 'kotlin', tab, fs)).toBe(
      '/w/shop/orders',
    );
  });

  it('never takes the home folder or what is above it', async () => {
    const fs = files({
      '/home/you/notes/js': ['a.js'],
      '/home/you': ['package.json', 'package-lock.json', 'Cargo.toml'],
      '/home': ['package.json'],
    });
    expect(await findProjectRoot('/home/you/notes/js/a.js', 'javascript', HOME, fs)).toBe(
      '/home/you/notes/js',
    );
    // A home folder that is a repository (dotfiles) is no project either.
    const dotfiles = files({ '/home/you/notes': ['a.sh'], '/home/you': ['.git'] });
    expect(await findProjectRoot('/home/you/notes/a.sh', 'shell', HOME, dotfiles)).toBe(
      '/home/you/notes',
    );
  });

  it("falls back to the repository's top, else the tab's folder, else the file's", async () => {
    const repo = files({ '/w/app/scripts': ['deploy.sh'], '/w/app': ['.git'] });
    expect(await findProjectRoot('/w/app/scripts/deploy.sh', 'shell', NONE, repo)).toBe('/w/app');
    const fs = files({});
    expect(await findProjectRoot('/w/a/b.kt', 'kotlin', { tab: '/w', home: null }, fs)).toBe('/w');
    expect(await findProjectRoot('/w/a/notes.txt', 'plaintext', NONE, fs)).toBe('/w/a');
  });

  it('reads a manifest only where its name is there', async () => {
    const fs = files({ '/w/x/src': ['lib.rs'], '/w/x': ['Cargo.toml', '.git'] });
    await findProjectRoot('/w/x/src/lib.rs', 'rust', NONE, fs);
    expect(fs.reads).toEqual(['/w/x/Cargo.toml']);
  });
});
