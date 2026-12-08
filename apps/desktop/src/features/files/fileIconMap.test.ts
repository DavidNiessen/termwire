// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from 'vitest';

import { allIconIds, fileIconId, folderIconId, themedIconId } from './fileIconMap';

describe('fileIconId', () => {
  it('maps common extensions', () => {
    const cases: Record<string, string> = {
      'main.ts': 'typescript',
      'App.tsx': 'react_ts',
      'index.js': 'javascript',
      'vite.mjs': 'javascript',
      'server.cjs': 'javascript',
      'Button.jsx': 'react',
      'data.json': 'json',
      'settings.jsonc': 'json',
      'ci.yaml': 'yaml',
      'config.toml': 'toml',
      'pom2.xml': 'xml',
      'index.html': 'html',
      'site.css': 'css',
      'theme.scss': 'sass',
      'theme.less': 'less',
      'notes.md': 'markdown',
      'post.mdx': 'mdx',
      'app.py': 'python',
      'main.rs': 'rust',
      'main.go': 'go',
      'Main.java': 'java',
      'Main.kt': 'kotlin',
      'App.swift': 'swift',
      'util.c': 'c',
      'util.h': 'h',
      'util.cpp': 'cpp',
      'Program.cs': 'csharp',
      'index.php': 'php',
      'app.rb': 'ruby',
      'init.lua': 'lua',
      'deploy.sh': 'console',
      'config.fish': 'console',
      'setup.ps1': 'powershell',
      'query.sql': 'database',
      'schema.graphql': 'graphql',
      'App.vue': 'vue',
      'App.svelte': 'svelte',
      'index.astro': 'astro',
      'main.tf': 'terraform',
      'flake.nix': 'nix',
      'main.dart': 'dart',
      'app.ex': 'elixir',
      'Main.hs': 'haskell',
      'Main.scala': 'scala',
      'plot.r': 'r',
      'main.zig': 'zig',
      'app.gleam': 'gleam',
      'photo.jpg': 'image',
      'logo.svg': 'svg',
      'favicon.ico': 'favicon',
      'demo.mp4': 'video',
      'theme.mp3': 'audio',
      'guide.pdf': 'pdf',
      'site.zip': 'zip',
      'logs.tar.gz': 'zip',
      'backup.7z': 'zip',
      'Inter.woff2': 'font',
      'data.csv': 'table',
      'data.tsv': 'table',
      'app.sqlite': 'database',
      'error.log': 'log',
      'server.pem': 'certificate',
      'server.crt': 'certificate',
      'server.key': 'key',
      'deploy.pub': 'key',
      'setup.exe': 'exe',
      'Termwire.AppImage': 'exe',
      'libssl.so': 'dll',
      'libssl.dylib': 'dll',
      'report.ipynb': 'jupyter',
      'fix.patch': 'diff',
      'notes.txt': 'document',
      'Build.kts': 'kotlin',
      'module.iml': 'xml',
      'Layout.fxml': 'xml',
      'index.jsp': 'java',
      'view.pug': 'pug',
      'config.hjson': 'hjson',
      'messages.po': 'i18n',
      'login.feature': 'cucumber',
      'solver.f90': 'fortran',
      'init.el': 'lisp',
      'player.gd': 'godot',
      'main.tofu': 'opentofu',
      'photo.jxl': 'image',
      'Classes.dex': 'android',
    };
    for (const [name, id] of Object.entries(cases)) expect(fileIconId(name), name).toBe(id);
  });

  it('lets well-known names win over extensions', () => {
    expect(fileIconId('package.json')).toBe('nodejs');
    expect(fileIconId('tsconfig.json')).toBe('tsconfig');
    expect(fileIconId('tsconfig.node.json')).toBe('tsconfig');
    expect(fileIconId('README.md')).toBe('readme');
    expect(fileIconId('CHANGELOG.md')).toBe('changelog');
    expect(fileIconId('LICENSE')).toBe('license');
    expect(fileIconId('LICENSE-MIT.txt')).toBe('license');
    expect(fileIconId('Dockerfile')).toBe('docker');
    expect(fileIconId('Dockerfile.dev')).toBe('docker');
    expect(fileIconId('docker-compose.yml')).toBe('docker');
    expect(fileIconId('compose.prod.yaml')).toBe('docker');
    expect(fileIconId('Makefile')).toBe('makefile');
    expect(fileIconId('CMakeLists.txt')).toBe('cmake');
    expect(fileIconId('Cargo.toml')).toBe('rust');
    expect(fileIconId('Cargo.lock')).toBe('lock');
    expect(fileIconId('package-lock.json')).toBe('lock');
    expect(fileIconId('pnpm-lock.yaml')).toBe('pnpm');
    expect(fileIconId('yarn.lock')).toBe('yarn');
    expect(fileIconId('go.mod')).toBe('go-mod');
    expect(fileIconId('requirements.txt')).toBe('python-misc');
    expect(fileIconId('requirements-dev.txt')).toBe('python-misc');
    expect(fileIconId('pyproject.toml')).toBe('python-misc');
    expect(fileIconId('Gemfile')).toBe('gemfile');
    expect(fileIconId('Procfile')).toBe('heroku');
    expect(fileIconId('vite.config.ts')).toBe('vite');
    expect(fileIconId('vitest.config.ts')).toBe('vitest');
    expect(fileIconId('tailwind.config.js')).toBe('tailwindcss');
    expect(fileIconId('next.config.mjs')).toBe('next');
    expect(fileIconId('eslint.config.js')).toBe('eslint');
    expect(fileIconId('.eslintrc.json')).toBe('eslint');
    expect(fileIconId('.prettierrc')).toBe('prettier');
    expect(fileIconId('prettier.config.mjs')).toBe('prettier');
    expect(fileIconId('.editorconfig')).toBe('editorconfig');
    expect(fileIconId('.gitignore')).toBe('git');
    expect(fileIconId('.gitattributes')).toBe('git');
    expect(fileIconId('.gitmodules')).toBe('git');
    expect(fileIconId('id_ed25519')).toBe('key');
    expect(fileIconId('id_ed25519.pub')).toBe('key');
    expect(fileIconId('.bashrc')).toBe('console');
    expect(fileIconId('pom.xml')).toBe('maven');
    expect(fileIconId('mvnw')).toBe('maven');
    expect(fileIconId('gradlew.bat')).toBe('gradle');
    expect(fileIconId('settings.gradle.kts')).toBe('gradle');
    expect(fileIconId('AndroidManifest.xml')).toBe('android');
    expect(fileIconId('Jenkinsfile')).toBe('jenkins');
    expect(fileIconId('Chart.yaml')).toBe('helm');
    expect(fileIconId('Caddyfile')).toBe('caddy');
  });

  it('matches names and extensions case-insensitively', () => {
    expect(fileIconId('PHOTO.JPG')).toBe('image');
    expect(fileIconId('Main.TS')).toBe('typescript');
    expect(fileIconId('readme.MD')).toBe('readme');
    expect(fileIconId('PACKAGE.JSON')).toBe('nodejs');
    expect(fileIconId('DOCKERFILE')).toBe('docker');
  });

  it('prefers the longest extension', () => {
    expect(fileIconId('types.d.ts')).toBe('typescript-def');
    expect(fileIconId('util.test.ts')).toBe('test-ts');
    expect(fileIconId('util.spec.ts')).toBe('test-ts');
    expect(fileIconId('App.test.tsx')).toBe('test-jsx');
    expect(fileIconId('api.spec.js')).toBe('test-js');
    expect(fileIconId('app.js.map')).toBe('javascript-map');
    expect(fileIconId('config.schema.json')).toBe('json_schema');
    expect(fileIconId('my.app.config.ts')).toBe('typescript');
  });

  it('knows env files', () => {
    expect(fileIconId('.env')).toBe('tune');
    expect(fileIconId('.env.local')).toBe('tune');
    expect(fileIconId('.env.production.local')).toBe('tune');
    expect(fileIconId('prod.env')).toBe('tune');
  });

  it('uses the path for GitHub workflows', () => {
    expect(fileIconId('/repo/.github/workflows/ci.yml')).toBe('github-actions-workflow');
    expect(fileIconId('C:\\repo\\.github\\workflows\\release.yaml')).toBe(
      'github-actions-workflow',
    );
    expect(fileIconId('ci.yml')).toBe('yaml');
    expect(fileIconId('/repo/.github/dependabot.yml')).toBe('dependabot');
  });

  it('falls back to the editor language, then the generic icon', () => {
    expect(fileIconId('.zshenv')).toBe('console');
    expect(fileIconId('notes')).toBe('file');
    expect(fileIconId('data.unknownext')).toBe('file');
  });
});

describe('folderIconId', () => {
  it('maps well-known folders, open and closed', () => {
    expect(folderIconId('src')).toBe('folder-src');
    expect(folderIconId('src', true)).toBe('folder-src-open');
    expect(folderIconId('Tests')).toBe('folder-test');
    expect(folderIconId('docs')).toBe('folder-docs');
    expect(folderIconId('.git')).toBe('folder-git');
    expect(folderIconId('.github')).toBe('folder-github');
    expect(folderIconId('node_modules')).toBe('folder-node');
    expect(folderIconId('dist')).toBe('folder-dist');
    expect(folderIconId('build')).toBe('folder-dist');
    expect(folderIconId('public')).toBe('folder-public');
    expect(folderIconId('assets')).toBe('folder-resource');
    expect(folderIconId('scripts')).toBe('folder-scripts');
    expect(folderIconId('config')).toBe('folder-config');
    expect(folderIconId('.vscode')).toBe('folder-vscode');
    expect(folderIconId('components')).toBe('folder-components');
    expect(folderIconId('/home/you/Projects/site/src')).toBe('folder-src');
  });

  it('uses the generic folder for other names', () => {
    expect(folderIconId('Projects')).toBe('folder');
    expect(folderIconId('Projects', true)).toBe('folder-open');
  });
});

describe('icon variants', () => {
  it('uses the light variant of icons that have one', () => {
    expect(themedIconId('toml', true)).toBe('toml_light');
    expect(themedIconId('toml', false)).toBe('toml');
    expect(themedIconId('typescript', true)).toBe('typescript');
  });

  it('has a vendored SVG for every icon it can return', () => {
    const files = new Set(
      Object.keys(import.meta.glob('../../assets/file-icons/*.svg')).map((p) =>
        p.slice(p.lastIndexOf('/') + 1, -'.svg'.length),
      ),
    );
    const missing = allIconIds().filter((id) => !files.has(id));
    expect(missing).toEqual([]);
    // …and vendors no SVG it cannot return.
    const unused = [...files].filter((id) => !allIconIds().includes(id));
    expect(unused).toEqual([]);
  });

  it('vendors only SVGs whose gradients and other references resolve', () => {
    // An SVG that paints with `url(#a)` but lost the element with `id="a"` (an optimizer that
    // drops `<defs>`) loads without an error and draws nothing.
    const svgs = import.meta.glob<string>('../../assets/file-icons/*.svg', {
      eager: true,
      query: '?raw',
      import: 'default',
    });
    const broken: string[] = [];
    for (const [path, svg] of Object.entries(svgs)) {
      const ids = new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
      const refs = [
        ...[...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]),
        ...[...svg.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]),
      ];
      for (const ref of refs) if (!ids.has(ref)) broken.push(`${path}: #${String(ref)}`);
    }
    expect(broken).toEqual([]);
  });
});
