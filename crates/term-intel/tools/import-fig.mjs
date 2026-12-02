// SPDX-License-Identifier: GPL-3.0-or-later
//
// Converts Fig autocomplete specs (https://github.com/withfig/autocomplete, MIT) into the
// spec format of `crates/term-intel/specs/commands.json` and writes `specs/fig.json`.
//
//   npm pack @withfig/autocomplete@<version>
//   mkdir fig && tar xzf withfig-autocomplete-<version>.tgz -C fig
//   pnpm install
//   node crates/term-intel/tools/import-fig.mjs fig/package
//
// The commands to import are listed in `specs/fig.txt` (one per line; `name=file` picks a
// file of the package's `build` directory other than `name.js`). Commands that already have
// a hand-written spec in `specs/commands.json` are skipped: those always win.
//
// The package's code is never run: each spec file is parsed with the TypeScript parser and
// only its literal data (objects, arrays, strings, numbers, booleans and the variables that
// hold them) is read. Functions stay unevaluated; their source text is only searched for
// hints. Dynamic `generators` (shell commands) are not kept: the argument becomes the closest
// argument kind (`branch`, `host`, `version`, …) by its name and the command the generator
// would have run, or `text`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const specsDir = path.join(here, '..', 'specs');
const pkgDir = process.argv[2];
if (!pkgDir) {
  console.error('usage: node import-fig.mjs <path to the @withfig/autocomplete package>');
  process.exit(2);
}
const buildDir = path.join(pkgDir, 'build');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));

const MAX_DESC = 120;
const MAX_ENUM = 200;
const MAX_DEPTH = 6;

// Arguments that Fig completes by running a command and that Termwire can read from files
// instead (installed versions of version managers), or that Fig gets wrong. `null` drops
// the arguments (values only a network request would know, such as remote versions).
const OVERRIDES = {
  'deployctl upgrade': null,
  'fvm global': ['version'],
  'fvm install': null,
  'fvm remove': ['version'],
  'fvm use': ['version'],
  'n i': null,
  'n lsr': null,
  'nvm alias': ['text', 'version'],
  'nvm exec': ['version', 'command'],
  'nvm ls': ['version'],
  'nvm reinstall-packages': ['version'],
  'nvm run': ['version'],
  'nvm uninstall': ['version'],
  'nvm use': ['version'],
  'nvm which': ['version'],
  'pyenv global': ['version...'],
  'pyenv local': ['version...'],
  'pyenv shell': ['version...'],
  'pyenv uninstall': ['version...'],
  'rbenv global': ['version'],
  'rbenv local': ['version'],
  'rbenv shell': ['version'],
  'rbenv uninstall': ['version'],
};

// ---------------------------------------------------------------------------------------
// Static reading of a spec file.

const UNKNOWN = Symbol('unknown');

/** A function in the spec: kept as its source text, never called. */
class Fn {
  constructor(text) {
    this.text = text;
  }
}

function readModule(file) {
  const text = fs.readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const decls = new Map();
  let defaultExpr = null;
  const collect = (node) => {
    if (ts.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer) decls.set(d.name.text, d.initializer);
      }
    } else if (ts.isExportAssignment(node)) {
      defaultExpr = node.expression;
    } else if (
      ts.isExportDeclaration(node) &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const el of node.exportClause.elements) {
        if (el.name.text === 'default') {
          defaultExpr = ts.factory.createIdentifier((el.propertyName ?? el.name).text);
        }
      }
    }
  };
  sf.statements.forEach(collect);

  const cache = new Map();
  const resolving = new Set();
  function ident(name) {
    if (cache.has(name)) return cache.get(name);
    const init = decls.get(name);
    if (!init || resolving.has(name)) return UNKNOWN;
    resolving.add(name);
    const v = evaluate(init);
    resolving.delete(name);
    cache.set(name, v);
    return v;
  }

  function evaluate(n) {
    if (!n) return UNKNOWN;
    if (ts.isParenthesizedExpression(n)) return evaluate(n.expression);
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return n.text;
    if (ts.isNumericLiteral(n)) return Number(n.text);
    if (n.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (n.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (n.kind === ts.SyntaxKind.NullKeyword) return null;
    if (ts.isVoidExpression(n)) return undefined;
    if (ts.isPrefixUnaryExpression(n)) {
      const v = evaluate(n.operand);
      if (v === UNKNOWN) return UNKNOWN;
      if (n.operator === ts.SyntaxKind.ExclamationToken) return !v;
      if (n.operator === ts.SyntaxKind.MinusToken && typeof v === 'number') return -v;
      return UNKNOWN;
    }
    if (ts.isTemplateExpression(n)) {
      let s = n.head.text;
      for (const span of n.templateSpans) {
        const v = evaluate(span.expression);
        if (typeof v !== 'string' && typeof v !== 'number') return UNKNOWN;
        s += String(v) + span.literal.text;
      }
      return s;
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = evaluate(n.left);
      const b = evaluate(n.right);
      if (
        (typeof a === 'string' || typeof a === 'number') &&
        (typeof b === 'string' || typeof b === 'number')
      )
        return a + b;
      return UNKNOWN;
    }
    if (ts.isIdentifier(n)) {
      if (n.text === 'undefined') return undefined;
      return ident(n.text);
    }
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) return new Fn(n.getText());
    if (ts.isArrayLiteralExpression(n)) {
      const out = [];
      for (const el of n.elements) {
        if (ts.isSpreadElement(el)) {
          const v = evaluate(el.expression);
          if (Array.isArray(v)) out.push(...v);
          continue;
        }
        const v = evaluate(el);
        if (v !== UNKNOWN) out.push(v);
      }
      return out;
    }
    if (ts.isObjectLiteralExpression(n)) {
      const out = {};
      for (const p of n.properties) {
        if (ts.isSpreadAssignment(p)) {
          const v = evaluate(p.expression);
          if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Fn))
            Object.assign(out, v);
          continue;
        }
        const key = propName(p.name);
        if (key == null) continue;
        let v;
        if (ts.isPropertyAssignment(p)) v = evaluate(p.initializer);
        else if (ts.isShorthandPropertyAssignment(p)) v = ident(p.name.text);
        else if (ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p))
          v = new Fn(p.getText());
        else continue;
        if (v !== UNKNOWN) out[key] = v;
      }
      return out;
    }
    if (ts.isPropertyAccessExpression(n)) {
      const o = evaluate(n.expression);
      if (o && typeof o === 'object' && !(o instanceof Fn) && n.name.text in o)
        return o[n.name.text];
      return UNKNOWN;
    }
    if (ts.isElementAccessExpression(n)) {
      const o = evaluate(n.expression);
      const k = evaluate(n.argumentExpression);
      if (
        o &&
        typeof o === 'object' &&
        !(o instanceof Fn) &&
        (typeof k === 'string' || typeof k === 'number') &&
        k in o
      )
        return o[k];
      return UNKNOWN;
    }
    // Calls, conditionals, classes, …: whatever they would produce is left out.
    return UNKNOWN;
  }

  function propName(name) {
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
      return name.text;
    if (ts.isComputedPropertyName(name)) {
      const v = evaluate(name.expression);
      return typeof v === 'string' ? v : null;
    }
    return null;
  }

  return defaultExpr ? evaluate(defaultExpr) : UNKNOWN;
}

const loaded = new Map();
function loadFig(file) {
  if (loaded.has(file)) return loaded.get(file);
  const p = path.join(buildDir, `${file}.js`);
  let spec = null;
  if (fs.existsSync(p)) {
    const v = readModule(p);
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Fn)) spec = v;
  }
  loaded.set(file, spec);
  return spec;
}

// ---------------------------------------------------------------------------------------
// Conversion.

const handWritten = JSON.parse(fs.readFileSync(path.join(specsDir, 'commands.json'), 'utf8'));
const handByName = new Map();
for (const c of handWritten.commands) {
  for (const n of [...c.name.split(/\s+/), ...(c.aliases ?? [])]) handByName.set(n, c);
}

const wanted = fs
  .readFileSync(path.join(specsDir, 'fig.txt'), 'utf8')
  .split('\n')
  .map((l) => l.replace(/#.*/, '').trim())
  .filter(Boolean)
  .map((l) => {
    const [name, file] = l.split('=');
    return { name, file: file ?? name };
  });

const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

function desc(d) {
  if (typeof d !== 'string') return '';
  let s = d.split('\n')[0].replace(/\s+/g, ' ').trim();
  if (s.length > MAX_DESC) s = `${s.slice(0, MAX_DESC - 1).trimEnd()}…`;
  return s;
}

// Spaces or control characters: not a word that can be typed.
const unwordy = (n) => /\s/.test(n) || [...n].some((c) => c.charCodeAt(0) < 32);

// Spellings usable on a command line: no spaces, no control characters.
const spellings = (name) =>
  asArray(name).filter((n) => typeof n === 'string' && /^[\w@.+:/-]/.test(n) && !unwordy(n));

function text(v) {
  if (v instanceof Fn) return v.text;
  if (Array.isArray(v)) return v.map(text).join(' ');
  if (v && typeof v === 'object') return Object.values(v).map(text).join(' ');
  return typeof v === 'string' ? v : '';
}

// The argument kind of a Fig argument, by its templates, generators and name.
function argKind(arg, root) {
  const templates = [
    ...asArray(arg.template),
    ...asArray(arg.generators).flatMap((g) => asArray(g?.template)),
  ];
  if (arg.isCommand) return 'command';
  const name = String(arg.name ?? '').toLowerCase();
  const gen = text(arg.generators).toLowerCase();
  const hay = `${name} ${gen}`;
  if (templates.includes('filepaths') && templates.includes('folders')) return 'path';
  if (templates.includes('folders')) return 'directory';
  if (templates.includes('filepaths')) return /dir|folder/.test(name) ? 'directory' : 'file';
  if (arg.isScript) return 'script';
  if (/\bbranch/.test(hay) && !/^remote/.test(name)) return 'branch';
  if (/^(ref|commit|revision|tag)\b/.test(name) || /git (tag|log|rev-parse)/.test(gen))
    return 'ref';
  if (/^remote\b/.test(name) || /git remote/.test(gen)) return 'remote';
  if (
    /tmuxinator list|ng config projects/.test(gen) ||
    (/^projects?$/.test(name) && /^(ng|nx)$/.test(root))
  )
    return 'project';
  if (/^(script|task)s?$/.test(name) || /package\.json/.test(gen)) return 'script';
  if (
    /\b(pyenv|rbenv|nodenv|goenv) versions|\b(fnm|tfenv|fvm) list(?![\w-])|\bnvm ls(?![\w-])/.test(
      gen,
    )
  )
    return 'version';
  if (/^pods?\b/.test(name)) return 'pod';
  if (/namespace/.test(name) && /kube/.test(`${root} ${gen}`)) return 'kube_namespace';
  if (/container/.test(name) || /docker (ps|container)/.test(gen)) return 'container';
  if (/^images?\b/.test(name) || /docker images/.test(gen)) return 'image';
  if (
    /version/.test(name) &&
    arg.generators &&
    !/remote|releases|install -l|--list|available|-l\b/.test(gen)
  )
    return 'version';
  if (/^(host|hostname|server)s?\b/.test(name) || /ssh_config|known_hosts/.test(gen)) return 'host';
  if (/^(user|username)s?$/.test(name)) return 'user';
  if (/^group$/.test(name)) return 'group';
  if (/^(pid|process)/.test(name)) return 'process';
  if (/^signal/.test(name)) return 'signal';
  if (/^ports?$/.test(name)) return 'port';
  if (/^(url|uri|endpoint)s?$/.test(name)) return 'url';
  if (/^(dir|directory|folder)\b/.test(name)) return 'directory';
  if (/^(file|path|filename|filepath)s?\b/.test(name)) return 'path';
  if (/^(command|cmd)$/.test(name)) return 'command';
  if (
    /^(package|pkg|module|dependency|dependencies)s?\b/.test(name) &&
    /npm|yarn|pnpm|package/.test(`${root} ${gen}`)
  )
    return 'package';
  if (/^(number|count|n|num|seconds|timeout|size|limit|depth|lines)$/.test(name)) return 'number';
  return 'text';
}

function suggestionNames(arg) {
  const out = [];
  for (const s of asArray(arg.suggestions)) {
    const names =
      typeof s === 'string' ? [s] : s && typeof s === 'object' && !s.hidden ? asArray(s.name) : [];
    for (const n of names) {
      if (typeof n === 'string' && n && !n.includes(',') && !unwordy(n)) out.push(n);
    }
  }
  return [...new Set(out)].slice(0, MAX_ENUM);
}

function argSpec(arg, root) {
  if (!arg || typeof arg !== 'object' || arg instanceof Fn) return 'text';
  const values = suggestionNames(arg);
  const kind = argKind(arg, root);
  // Fixed values make an enum where no dynamic kind was found for the argument.
  if (values.length > 0 && kind === 'text') return `enum:${values.join(',')}`;
  return kind + (arg.isVariadic && kind !== 'command' ? '...' : '');
}

function convertOption(o, root) {
  if (!o || typeof o !== 'object' || o.hidden) return null;
  const names = spellings(o.name);
  if (names.length === 0) return null;
  // Short spellings first, as in commands.json (`-m --message`).
  names.sort((a, b) => a.length - b.length);
  const out = { name: names.join(' ') };
  const d = desc(o.description);
  if (d) out.desc = d;
  const args = asArray(o.args);
  if (args.length > 0) out.arg = argSpec(args[0], root).replace(/\.\.\.$/, '');
  if (o.isRepeatable) out.repeat = true;
  return out;
}

function inlineLoad(target, depth, seen) {
  if (typeof target !== 'string' || seen.has(target)) return null;
  const hand = handByName.get(target);
  if (hand) return hand;
  const fig = loadFig(target);
  if (!fig) return null;
  return convert(fig, target, depth, new Set([...seen, target]));
}

// Adds entries whose spellings are not taken yet (Fig lists some twice).
function addUnique(list, taken, entry) {
  const ns = entry.name.split(' ').filter((n) => !taken.has(n));
  if (ns.length === 0) return;
  ns.forEach((n) => taken.add(n));
  list.push({ ...entry, name: ns.join(' ') });
}

function convert(spec, root, depth = 0, seen = new Set([root]), parent = '') {
  // Hidden commands (`noglob`) are still specced; hidden subcommands are left out.
  if (!spec || typeof spec !== 'object' || (depth > 0 && spec.hidden)) return null;
  const names = spellings(spec.name);
  if (names.length === 0) return null;
  const out = { name: names.join(' ') };
  const d = desc(spec.description);
  if (d) out.desc = d;
  const at = parent ? `${parent} ${names[0]}` : root;
  const opts = [];
  const subs = [];
  let args = [];
  let wrapper = false;
  const takenOpts = new Set();
  const takenSubs = new Set();
  // `loadSpec: "git"` (as in `pass git …`): the other command's spec is inlined.
  if (typeof spec.loadSpec === 'string' && depth < MAX_DEPTH) {
    const l = inlineLoad(spec.loadSpec, depth + 1, seen);
    if (l) {
      (l.opts ?? []).forEach((o) => addUnique(opts, takenOpts, o));
      (l.subs ?? []).forEach((s) => addUnique(subs, takenSubs, s));
      args = [...(l.args ?? [])];
      wrapper = !!l.wrapper;
    }
  }
  for (const o of asArray(spec.options)) {
    const c = convertOption(o, root);
    if (c) addUnique(opts, takenOpts, c);
  }
  if (depth < MAX_DEPTH) {
    for (const s of asArray(spec.subcommands)) {
      const c = convert(s, root, depth + 1, seen, at);
      if (c) addUnique(subs, takenSubs, c);
    }
  }
  const figArgs = asArray(spec.args).filter((a) => a && typeof a === 'object');
  if (figArgs.length > 0) {
    args = figArgs.map((a) => argSpec(a, root));
    // Only the last argument may be variadic.
    args = args.map((a, i) => (i < args.length - 1 ? a.replace(/\.\.\.$/, '') : a));
    // Trailing free text adds nothing to complete.
    while (args.length > 0 && /^text(\.\.\.)?$/.test(args[args.length - 1])) args.pop();
    if (args.includes('command')) wrapper = true;
  }
  if (at in OVERRIDES) args = OVERRIDES[at] ?? [];
  if (opts.length) out.opts = opts;
  if (args.length) out.args = args;
  if (subs.length) out.subs = subs;
  if (wrapper) out.wrapper = true;
  return out;
}

const commands = [];
const skipped = [];
const missing = [];
for (const { name, file } of wanted) {
  if (handByName.has(name)) {
    skipped.push(name);
    continue;
  }
  const c = convert(loadFig(file), name);
  if (!c) {
    missing.push(name);
    continue;
  }
  // The listed name is canonical; Fig's other spellings become aliases unless taken.
  const aliases = c.name.split(' ').filter((n) => n !== name && !handByName.has(n));
  delete c.name;
  commands.push({ name, ...(aliases.length ? { aliases } : {}), ...c });
}
commands.sort((a, b) => a.name.localeCompare(b.name));

const json = `{
  "version": 1,
  "source": "@withfig/autocomplete ${pkg.version}",
  "commands": [
${commands.map((c) => `    ${JSON.stringify(c)}`).join(',\n')}
  ]
}
`;
fs.writeFileSync(path.join(specsDir, 'fig.json'), json);
console.log(
  `wrote ${commands.length} commands to specs/fig.json (${(json.length / 1024).toFixed(0)} KiB)`,
);
if (skipped.length) console.log(`hand-written, skipped: ${skipped.join(' ')}`);
if (missing.length) console.log(`no usable Fig spec: ${missing.join(' ')}`);
