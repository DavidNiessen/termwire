// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * What a file is: which viewer shows it (text editor, markdown, image, video, audio, PDF,
 * table, archive, hex, Jupyter notebook) and, for text, which language highlights it (and whether the
 * editor offers a data tree). Decided from the file name first (extension, well-known names such
 * as `Dockerfile`), then from the first line (`#!` shebangs, editor modelines) once the content
 * is known.
 */

export type ViewerKind =
  | 'text'
  | 'markdown'
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'table'
  | 'archive'
  | 'hex'
  | 'log'
  | 'notebook';

/** Viewers that show the file's text (read into an editor model). */
export function isTextual(viewer: ViewerKind | 'diff' | 'merge' | 'pull' | 'newPull'): boolean {
  return viewer === 'text' || viewer === 'markdown' || viewer === 'table' || viewer === 'notebook';
}

/** How the text editor's data tree reads a file (`null`: no tree). */
export type DataFlavour = 'json' | 'json5' | 'jsonl' | 'yaml';

/** File-name extensions (lower case, without the dot) per language id. */
const LANGUAGE_EXTENSIONS: Record<string, string[]> = {
  typescript: ['ts', 'tsx', 'cts', 'mts'],
  javascript: ['js', 'jsx', 'mjs', 'cjs', 'es6'],
  json: [
    'json',
    'jsonc',
    'json5',
    'jsonl',
    'ndjson',
    'har',
    'webmanifest',
    'code-workspace',
    'ipynb',
  ],
  html: ['html', 'htm', 'xhtml', 'shtml'],
  css: ['css'],
  scss: ['scss', 'sass'],
  less: ['less'],
  markdown: ['md', 'markdown', 'mdown', 'mkd', 'mkdn', 'mdwn', 'mdtext'],
  mdx: ['mdx'],
  python: ['py', 'pyw', 'pyi', 'rpy', 'gyp', 'gypi'],
  rust: ['rs'],
  go: ['go'],
  java: ['java'],
  kotlin: ['kt', 'kts'],
  scala: ['scala', 'sc', 'sbt'],
  swift: ['swift'],
  c: ['c', 'h'],
  cpp: ['cpp', 'cc', 'cxx', 'c++', 'hpp', 'hh', 'hxx', 'h++', 'ino', 'ipp', 'inl'],
  'objective-c': ['m', 'mm'],
  csharp: ['cs', 'csx', 'cake'],
  fsharp: ['fs', 'fsi', 'fsx', 'fsscript'],
  vb: ['vb'],
  php: ['php', 'php4', 'php5', 'phtml'],
  ruby: ['rb', 'rbx', 'gemspec', 'rake', 'ru'],
  perl: ['pl', 'pm', 't'],
  lua: ['lua'],
  r: ['r', 'rmd'],
  julia: ['jl'],
  dart: ['dart'],
  elixir: ['ex', 'exs'],
  clojure: ['clj', 'cljs', 'cljc', 'edn'],
  scheme: ['scm', 'ss', 'rkt'],
  shell: ['sh', 'bash', 'zsh', 'ksh', 'fish', 'command', 'bashrc', 'zshrc', 'profile'],
  powershell: ['ps1', 'psm1', 'psd1'],
  bat: ['bat', 'cmd'],
  sql: ['sql', 'ddl', 'dml'],
  graphql: ['graphql', 'gql'],
  yaml: ['yaml', 'yml'],
  toml: ['toml'],
  ini: [
    'ini',
    'cfg',
    'conf',
    'cnf',
    'properties',
    'gitconfig',
    'desktop',
    'service',
    'socket',
    'timer',
    'mount',
    'target',
    'network',
    'container',
  ],
  dotenv: ['env'],
  xml: [
    'xml',
    'xsd',
    'xsl',
    'xslt',
    'dtd',
    'plist',
    'csproj',
    'fsproj',
    'vbproj',
    'props',
    'targets',
    'xaml',
    'svg',
    'svgz',
    'opf',
    'rss',
    'atom',
    'wsdl',
    'storyboard',
    'xib',
    'resx',
  ],
  dockerfile: ['dockerfile', 'containerfile'],
  hcl: ['tf', 'tfvars', 'hcl', 'nomad'],
  proto: ['proto'],
  makefile: ['mk', 'mak', 'make'],
  diff: ['diff', 'patch', 'rej'],
  log: ['log', 'out'],
  nginx: ['nginx'],
  ignore: ['gitignore', 'dockerignore', 'npmignore', 'prettierignore', 'eslintignore', 'hgignore'],
  tcl: ['tcl'],
  pascal: ['pas', 'pp'],
  coffeescript: ['coffee'],
  pug: ['pug', 'jade'],
  handlebars: ['hbs', 'handlebars'],
  twig: ['twig'],
  liquid: ['liquid'],
  razor: ['cshtml'],
  restructuredtext: ['rst'],
  sol: ['sol'],
  systemverilog: ['sv', 'svh'],
  verilog: ['v', 'vh'],
  wgsl: ['wgsl'],
  bicep: ['bicep'],
  apex: ['cls', 'trigger'],
  abap: ['abap'],
  redis: ['redis'],
  cypher: ['cypher', 'cyp'],
  sparql: ['rq', 'sparql'],
  plaintext: ['txt', 'text', 'nfo', 'asc', 'license'],
};

/** Languages of well-known file names (compared case-insensitively). */
const FILE_NAMES: Record<string, string> = {
  dockerfile: 'dockerfile',
  containerfile: 'dockerfile',
  makefile: 'makefile',
  gnumakefile: 'makefile',
  'cmakelists.txt': 'makefile',
  justfile: 'makefile',
  rakefile: 'ruby',
  gemfile: 'ruby',
  podfile: 'ruby',
  vagrantfile: 'ruby',
  brewfile: 'ruby',
  jenkinsfile: 'java',
  '.bashrc': 'shell',
  '.bash_profile': 'shell',
  '.bash_aliases': 'shell',
  '.bash_logout': 'shell',
  '.profile': 'shell',
  '.zshrc': 'shell',
  '.zshenv': 'shell',
  '.zprofile': 'shell',
  '.zlogin': 'shell',
  '.envrc': 'shell',
  '.env': 'dotenv',
  '.editorconfig': 'ini',
  '.gitconfig': 'ini',
  '.gitattributes': 'ini',
  '.gitmodules': 'ini',
  '.npmrc': 'ini',
  '.yarnrc': 'yaml',
  '.prettierrc': 'json',
  '.eslintrc': 'json',
  '.babelrc': 'json',
  'tsconfig.json': 'json',
  'jsconfig.json': 'json',
  '.gitignore': 'ignore',
  '.dockerignore': 'ignore',
  authorized_keys: 'plaintext',
  known_hosts: 'plaintext',
  ssh_config: 'ini',
  sshd_config: 'ini',
  config: 'ini',
  hosts: 'plaintext',
  'nginx.conf': 'nginx',
  'cargo.lock': 'toml',
  'poetry.lock': 'toml',
  pipfile: 'toml',
  'go.mod': 'go',
  'go.sum': 'plaintext',
  license: 'plaintext',
  readme: 'markdown',
  changelog: 'markdown',
};

const IMAGE = [
  'png',
  'jpg',
  'jpeg',
  'jfif',
  'pjpeg',
  'pjp',
  'gif',
  'webp',
  'avif',
  'bmp',
  'ico',
  'cur',
  'apng',
  'svg',
  'svgz',
];
const VIDEO = ['mp4', 'm4v', 'webm', 'mov', 'ogv', 'mkv'];
const AUDIO = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'weba'];
const TABLE = ['csv', 'tsv', 'tab', 'psv'];
/**
 * Archives the archive viewer lists: zip and the packages built on it (Java, Android, iOS,
 * Python wheels, NuGet, VS Code and Firefox extensions, EPUB), tar, gzip-compressed tar
 * (also Rust's `.crate`) and single gzip files. The core checks the content, not the name.
 */
const ARCHIVE = [
  'zip',
  'jar',
  'war',
  'ear',
  'aar',
  'apk',
  'aab',
  'ipa',
  'whl',
  'nupkg',
  'vsix',
  'xpi',
  'epub',
  'tar',
  'tgz',
  'gz',
  'crate',
];
/** Known binary formats: shown in the hex view straight away (no point reading them as text). */
const BINARY = [
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'o',
  'a',
  'lib',
  'obj',
  'class',
  'pyc',
  'wasm',
  'bz2',
  'xz',
  'zst',
  '7z',
  'rar',
  'iso',
  'dmg',
  'img',
  'deb',
  'rpm',
  'msi',
  'pkg',
  'sqlite',
  'db',
  'mdb',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'psd',
  'ai',
  'sketch',
  'fig',
  'xlsx',
  'xls',
  'docx',
  'doc',
  'pptx',
  'ppt',
  'odt',
  'ods',
  'odp',
  'heic',
  'heif',
  'tif',
  'tiff',
  'raw',
  'cr2',
  'nef',
  'dng',
  'avi',
  'wmv',
  'flv',
  'mpg',
  'mpeg',
  '3gp',
  'mid',
  'midi',
  'aiff',
  'wma',
  'parquet',
  'pcap',
  'core',
];

const EXTENSION_LANGUAGE = new Map<string, string>();
for (const [lang, exts] of Object.entries(LANGUAGE_EXTENSIONS))
  for (const e of exts) if (!EXTENSION_LANGUAGE.has(e)) EXTENSION_LANGUAGE.set(e, lang);

/** The last path component. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Lower-case extension without the dot (`''` for none; `.bashrc` has none). */
export function extensionOf(name: string): string {
  const base = fileName(name);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Which viewer shows a file, from its name. */
export function viewerFor(name: string): ViewerKind {
  const ext = extensionOf(name);
  if (ext === 'svg' || ext === 'svgz') return 'image';
  if (IMAGE.includes(ext)) return 'image';
  if (VIDEO.includes(ext)) return 'video';
  if (AUDIO.includes(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (TABLE.includes(ext)) return 'table';
  if (ext === 'ipynb') return 'notebook';
  if (ARCHIVE.includes(ext)) return 'archive';
  if (BINARY.includes(ext)) return 'hex';
  if (languageFor(name) === 'markdown' || languageFor(name) === 'mdx') return 'markdown';
  return 'text';
}

/** Whether a file shown by `viewer` can also be opened as text (source of an SVG, a CSV…). */
export function hasSource(name: string, viewer: ViewerKind): boolean {
  if (isTextual(viewer) || viewer === 'log') return true;
  const ext = extensionOf(name);
  return ext === 'svg';
}

/** Whether (and how) the text editor shows a file in `language` as a data tree. */
export function dataFlavour(name: string, language: string): DataFlavour | null {
  if (language === 'yaml') return 'yaml';
  if (language !== 'json') return null;
  const ext = extensionOf(name);
  if (ext === 'jsonl' || ext === 'ndjson') return 'jsonl';
  return ext === 'json5' ? 'json5' : 'json';
}

/** The highlighting language for a file name (`plaintext` if unknown). */
export function languageFor(name: string): string {
  const base = fileName(name).toLowerCase();
  const known = FILE_NAMES[base];
  if (known) return known;
  if (base.startsWith('dockerfile.') || base.endsWith('.dockerfile')) return 'dockerfile';
  if (base.startsWith('.env.')) return 'dotenv';
  if (/^(readme|changelog|contributing|license)(\.|$)/.test(base) && !extensionOf(base))
    return base.startsWith('readme') || base.startsWith('changelog') ? 'markdown' : 'plaintext';
  return EXTENSION_LANGUAGE.get(extensionOf(base)) ?? 'plaintext';
}

const SHEBANGS: [RegExp, string][] = [
  [/\b(ba|z|k|da|fi)?sh\b/, 'shell'],
  [/\bpython[\d.]*\b/, 'python'],
  [/\bnode\b|\bdeno\b|\bbun\b/, 'javascript'],
  [/\bruby\b/, 'ruby'],
  [/\bperl\b/, 'perl'],
  [/\bphp\b/, 'php'],
  [/\blua\b/, 'lua'],
  [/\bpwsh\b|\bpowershell\b/, 'powershell'],
  [/\bRscript\b/, 'r'],
  [/\bmake\b/, 'makefile'],
];

const MODELINE_ALIASES: Record<string, string> = {
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  rb: 'ruby',
  yml: 'yaml',
  md: 'markdown',
  dosini: 'ini',
  conf: 'ini',
  make: 'makefile',
};

/**
 * Refines `languageFor` with the content: a `#!` line or a vim/Emacs modeline wins over an
 * unknown or generic (`plaintext`) language.
 */
export function detectLanguage(name: string, text: string, known: Set<string>): string {
  const byName = languageFor(name);
  if (byName !== 'plaintext' && byName !== 'ini') return byName;
  const head = text.slice(0, 2000);
  const first = head.split('\n', 1)[0] ?? '';
  if (first.startsWith('#!')) {
    for (const [re, lang] of SHEBANGS) if (re.test(first)) return lang;
  }
  const mode =
    /(?:vim?|ex):\s*(?:set?\s+)?(?:.*\s)?(?:ft|filetype|syntax)=([\w+-]+)/.exec(head)?.[1] ??
    /-\*-.*mode:\s*([\w+-]+).*-\*-/.exec(head)?.[1] ??
    /-\*-\s*([\w+-]+)\s*-\*-/.exec(head)?.[1];
  if (mode) {
    const lang = MODELINE_ALIASES[mode.toLowerCase()] ?? mode.toLowerCase();
    if (known.has(lang)) return lang;
  }
  if (byName === 'plaintext' && /^\s*[{[]/.test(head)) {
    try {
      JSON.parse(text);
      return 'json';
    } catch {
      // Not JSON.
    }
  }
  return byName;
}

/** Column separator of a table file. */
export function tableSeparator(name: string, firstLine: string): string {
  const ext = extensionOf(name);
  if (ext === 'tsv' || ext === 'tab') return '\t';
  if (ext === 'psv') return '|';
  const counts = [',', ';', '\t', '|'].map((c) => [c, firstLine.split(c).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0]?.[1] ? counts[0][0] : ',';
}
