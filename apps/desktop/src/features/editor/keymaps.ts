// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The code editor's keymaps (Settings → Editor → Key bindings) as tables of keys.
 *
 * The IntelliJ keymap gives the editor IntelliJ IDEA's default keys for the editing and
 * navigation actions Monaco (or Termwire) has: those of its macOS keymap on Apple platforms and
 * of its Windows/Linux keymap elsewhere (`Mac OS X 10.5+.xml` and `$default.xml` in IntelliJ's
 * keymap files). The standard keymap is Monaco's own (VS Code's), with Termwire's navigation
 * commands in place of Monaco's go to definition.
 *
 * One table serves both ends of a key: Monaco runs the command bound to it
 * (`monaco/editorKeymaps.ts`), and, for IntelliJ, the app leaves the key to the code editor
 * instead of running its own shortcut for it (`editorKeeps` in `palette/shortcuts.ts`), so the
 * two cannot drift apart. Keys are written as app bindings are (`Mod` is ⌘ on Apple platforms
 * and Ctrl elsewhere, `Ctrl` is ⌃ on Apple platforms); this module stays free of Monaco so the
 * app's shortcut code can read it without loading the editor.
 *
 * Left out of the IntelliJ keymap: actions without a Monaco or Termwire counterpart (recent
 * files, complete statement, code block start and end, scroll to center…), and keys the system
 * takes (⌘⇧/ searches the Help menu on macOS).
 */

/** The code editor's key bindings (Settings → Editor → Key bindings). */
export type EditorKeymap = 'default' | 'vim' | 'intellij';

/** A key of a keymap and what it does. */
export interface KeymapBinding {
  /** The action's name (IntelliJ's id of it, as in its keymap files): for tests and docs. */
  action: string;
  /** The key, as app bindings are written (see `palette/shortcuts.ts`). */
  keys: string;
  /** The Monaco command it runs (a Termwire editor command for `termwire.…`). */
  command: string;
  /**
   * Where the key runs the command (a Monaco context expression). Keys Monaco's own widgets
   * use (Enter in the suggestions, F12 in the references peek) leave those to them.
   */
  when: string;
}

/** Where most keys act: the text of an editor has the keyboard. */
const TEXT = 'editorTextFocus';
/** Keys that change the text, in an editor that can be changed. */
const EDIT = 'editorTextFocus && !editorReadonly';
/** F12 steps through the references in Monaco's peek and symbol results. */
const NOT_IN_REFERENCES = `${TEXT} && !inReferenceSearchEditor && !referenceSearchVisible && !hasSymbols`;
/** Parameter info is not showing (its signatures page with ⌥↑/↓). */
const NO_HINTS = `${TEXT} && !parameterHintsVisible`;
/** No suggestion list or quick fix menu is showing (Ctrl+↑/↓ move through them). */
const NO_LIST = `${TEXT} && !suggestWidgetVisible && !codeActionMenuVisible`;

interface Entry {
  action: string;
  command: string;
  /** Keys on Apple platforms. */
  apple: string[];
  /** Keys elsewhere. */
  other: string[];
  when: string;
}

const entry = (
  action: string,
  command: string,
  apple: string[],
  other: string[],
  when: string = TEXT,
): Entry => ({ action, command, apple, other, when });

/**
 * Navigation through Termwire's commands in every keymap (IntelliJ's keys for them are in its
 * table): they replace Monaco's go to definition (IntelliJ-like declaration or usages, library
 * sources, waiting for a language server that is still indexing).
 */
const NAVIGATION: Entry[] = [
  entry('GotoDeclaration', 'termwire.gotoDeclaration', ['F12'], ['F12'], NOT_IN_REFERENCES),
];

/** The standard keymap's own keys for Termwire's commands, where VS Code has them. */
const STANDARD: Entry[] = [
  entry('GotoImplementation', 'termwire.gotoImplementation', ['Mod+F12'], ['Ctrl+F12']),
  entry('Back', 'termwire.navigateBack', ['Ctrl+-'], ['Ctrl+-']),
  entry('Forward', 'termwire.navigateForward', ['Ctrl+Shift+-'], ['Ctrl+Shift+-']),
];

const INTELLIJ: Entry[] = [
  // Multiple carets and selections.
  entry('SelectNextOccurrence', 'editor.action.addSelectionToNextFindMatch', ['Ctrl+G'], ['Alt+J']),
  // Monaco's "undo the last cursor operation" takes back the occurrence added last.
  entry('UnselectPreviousOccurrence', 'cursorUndo', ['Ctrl+Shift+G'], ['Alt+Shift+J']),
  entry(
    'SelectAllOccurrences',
    'editor.action.selectHighlights',
    ['Mod+Ctrl+G'],
    ['Ctrl+Alt+Shift+J'],
  ),
  // (⌥↑/↓ page through the signatures of parameter info while it shows several.)
  entry('EditorSelectWord', 'editor.action.smartSelect.expand', ['Alt+Up'], ['Ctrl+W'], NO_HINTS),
  entry(
    'EditorUnSelectWord',
    'editor.action.smartSelect.shrink',
    ['Alt+Down'],
    ['Ctrl+Shift+W'],
    NO_HINTS,
  ),
  // Lines. Duplicate copies the selection, or the line without one, as IntelliJ does.
  entry('EditorDuplicate', 'editor.action.duplicateSelection', ['Mod+D'], ['Ctrl+D'], EDIT),
  entry('EditorDeleteLine', 'editor.action.deleteLines', ['Mod+Backspace'], ['Ctrl+Y'], EDIT),
  entry('MoveLineUp', 'editor.action.moveLinesUpAction', ['Alt+Shift+Up'], ['Alt+Shift+Up'], EDIT),
  entry(
    'MoveLineDown',
    'editor.action.moveLinesDownAction',
    ['Alt+Shift+Down'],
    ['Alt+Shift+Down'],
    EDIT,
  ),
  // Monaco knows no statements: the lines of the selection move, as with Move Line.
  entry(
    'MoveStatementUp',
    'editor.action.moveLinesUpAction',
    ['Mod+Shift+Up'],
    ['Ctrl+Shift+Up'],
    EDIT,
  ),
  entry(
    'MoveStatementDown',
    'editor.action.moveLinesDownAction',
    ['Mod+Shift+Down'],
    ['Ctrl+Shift+Down'],
    EDIT,
  ),
  entry(
    'EditorStartNewLine',
    'editor.action.insertLineAfter',
    ['Shift+Enter'],
    ['Shift+Enter'],
    `${EDIT} && !suggestWidgetVisible && !inlineSuggestionVisible`,
  ),
  entry(
    'EditorStartNewLineBefore',
    'editor.action.insertLineBefore',
    ['Mod+Alt+Enter'],
    ['Ctrl+Alt+Enter'],
    EDIT,
  ),
  entry('EditorJoinLines', 'editor.action.joinLines', ['Ctrl+Shift+J'], ['Ctrl+Shift+J'], EDIT),
  entry('EditorToggleCase', 'termwire.toggleCase', ['Mod+Shift+U'], ['Ctrl+Shift+U'], EDIT),
  entry(
    'EditorToggleColumnMode',
    'termwire.toggleColumnSelection',
    ['Mod+Shift+8'],
    ['Alt+Shift+Insert'],
  ),
  // Comments and code. `/` is also the keypad's.
  entry('CommentByLineComment', 'editor.action.commentLine', ['Mod+/'], ['Ctrl+/'], EDIT),
  entry(
    'CommentByBlockComment',
    'editor.action.blockComment',
    ['Mod+Alt+/', 'Ctrl+Shift+/'],
    ['Ctrl+Shift+/'],
    EDIT,
  ),
  // Reformat Code formats the selection if there is one, else the whole file.
  entry(
    'ReformatCode',
    'editor.action.formatSelection',
    ['Mod+Alt+L'],
    ['Ctrl+Alt+L'],
    `${EDIT} && editorHasSelection`,
  ),
  entry(
    'ReformatCode',
    'editor.action.formatDocument',
    ['Mod+Alt+L'],
    ['Ctrl+Alt+L'],
    `${EDIT} && !editorHasSelection`,
  ),
  entry(
    'AutoIndentLines',
    'editor.action.reindentselectedlines',
    ['Ctrl+Alt+I'],
    ['Ctrl+Alt+I'],
    EDIT,
  ),
  entry('OptimizeImports', 'editor.action.organizeImports', ['Ctrl+Alt+O'], ['Ctrl+Alt+O'], EDIT),
  entry('ShowIntentionActions', 'editor.action.quickFix', ['Alt+Enter'], ['Alt+Enter']),
  entry(
    'CodeCompletion',
    'editor.action.triggerSuggest',
    ['Ctrl+Space'],
    ['Ctrl+Space'],
    `${EDIT} && !suggestWidgetVisible`,
  ),
  entry('ParameterInfo', 'editor.action.triggerParameterHints', ['Mod+P'], ['Ctrl+P'], EDIT),
  entry('QuickJavaDoc', 'editor.action.showHover', ['F1', 'Ctrl+J'], ['Ctrl+Q']),
  entry('ShowErrorDescription', 'editor.action.showHover', ['Mod+F1'], ['Ctrl+F1']),
  // Quick Definition: the declaration in a peek at the cursor.
  entry(
    'QuickImplementations',
    'editor.action.peekDefinition',
    ['Alt+Space', 'Mod+Y'],
    ['Ctrl+Shift+I'],
  ),
  // Navigation, through Termwire's commands (the file's language server).
  entry('GotoDeclaration', 'termwire.gotoDeclaration', ['Mod+B'], ['Ctrl+B']),
  entry('GotoImplementation', 'termwire.gotoImplementation', ['Mod+Alt+B'], ['Ctrl+Alt+B']),
  entry(
    'GotoTypeDeclaration',
    'termwire.gotoTypeDeclaration',
    ['Mod+Shift+B', 'Ctrl+Shift+B'],
    ['Ctrl+Shift+B'],
  ),
  entry('ShowUsages', 'termwire.showUsages', ['Mod+Alt+F7'], ['Ctrl+Alt+F7']),
  entry('FindUsages', 'termwire.findUsages', ['Alt+F7'], ['Alt+F7']),
  entry('RenameElement', 'termwire.rename', ['Shift+F6'], ['Shift+F6'], EDIT),
  entry('Back', 'termwire.navigateBack', ['Mod+[', 'Mod+Alt+Left'], ['Ctrl+Alt+Left']),
  entry('Forward', 'termwire.navigateForward', ['Mod+]', 'Mod+Alt+Right'], ['Ctrl+Alt+Right']),
  entry('GotoLine', 'editor.action.gotoLine', ['Mod+L'], ['Ctrl+G']),
  entry('FileStructurePopup', 'editor.action.quickOutline', ['Mod+F12'], ['Ctrl+F12']),
  entry('GotoNextError', 'editor.action.marker.next', ['F2'], ['F2']),
  entry('GotoPreviousError', 'editor.action.marker.prev', ['Shift+F2'], ['Shift+F2']),
  entry('EditorMatchBrace', 'editor.action.jumpToBracket', ['Ctrl+M'], ['Ctrl+Shift+M']),
  // Monaco's own command list, in place of IntelliJ's Find Action (F1 shows documentation).
  entry(
    'GotoAction',
    'editor.action.quickCommand',
    ['Mod+Shift+A'],
    ['Ctrl+Shift+A'],
    'editorFocus',
  ),
  // Find and replace (also from the find widget).
  entry('Find', 'actions.find', ['Mod+F'], ['Ctrl+F'], 'editorFocus'),
  entry('Replace', 'editor.action.startFindReplaceAction', ['Mod+R'], ['Ctrl+R'], 'editorFocus'),
  entry(
    'FindNext',
    'editor.action.nextMatchFindAction',
    ['Mod+G'],
    ['F3', 'Ctrl+L'],
    'editorFocus',
  ),
  entry(
    'FindPrevious',
    'editor.action.previousMatchFindAction',
    ['Mod+Shift+G'],
    ['Shift+F3', 'Ctrl+Shift+L'],
    'editorFocus',
  ),
  // Folding: `+` is the keypad's (and `=` the main keyboard's), `-` both.
  entry('ExpandRegion', 'editor.unfold', ['Mod+=', 'Mod++'], ['Ctrl+=', 'Ctrl++']),
  entry('CollapseRegion', 'editor.fold', ['Mod+-'], ['Ctrl+-']),
  entry(
    'ExpandRegionRecursively',
    'editor.unfoldRecursively',
    ['Mod+Alt+=', 'Mod+Alt++'],
    ['Ctrl+Alt+=', 'Ctrl+Alt++'],
  ),
  entry('CollapseRegionRecursively', 'editor.foldRecursively', ['Mod+Alt+-'], ['Ctrl+Alt+-']),
  entry(
    'ExpandAllRegions',
    'editor.unfoldAll',
    ['Mod+Shift+=', 'Mod+Shift++'],
    ['Ctrl+Shift+=', 'Ctrl+Shift++'],
  ),
  entry('CollapseAllRegions', 'editor.foldAll', ['Mod+Shift+-'], ['Ctrl+Shift+-']),
  // Scrolling without moving the caret (no key in IntelliJ's macOS keymap).
  // (Ctrl+↑/↓ move through the suggestions and quick fixes while they show.)
  entry('EditorScrollUp', 'scrollLineUp', [], ['Ctrl+Up'], NO_LIST),
  entry('EditorScrollDown', 'scrollLineDown', [], ['Ctrl+Down'], NO_LIST),
];

/**
 * Clone Caret Above and Below in the IntelliJ keymap: the modifier pressed twice and held, then
 * ↑ or ↓ (⌥⌥↑ on macOS, Ctrl Ctrl ↑ elsewhere). Monaco cannot bind a double press, so
 * `monaco/cloneCaret.ts` watches for it.
 */
export const CLONE_CARET_MODIFIER = { apple: 'Alt', other: 'Ctrl' } as const;

/**
 * Monaco's own keys (VS Code's) that a keymap gives to another action, or that run a Monaco
 * command the keymap replaced: removed while the keymap is on, so neither a context the
 * keymap's binding leaves out (a read-only file) nor Monaco's command list (which shows a
 * command's key) gives them their old meaning. A removal of a key Monaco does not have on this
 * platform does nothing. As `[keys, command]`.
 */
type Removal = [keys: string, command: string];

const NAVIGATION_REMOVALS: Removal[] = [['F12', 'editor.action.revealDefinition']];

/** Monaco has go to definition on Mod+F12 too in a browser (a webview is one). */
const STANDARD_REMOVALS: Removal[] = [
  ['Mod+F12', 'editor.action.goToImplementation'],
  ['Mod+F12', 'editor.action.revealDefinition'],
];

const INTELLIJ_REMOVALS: { apple: Removal[]; other: Removal[] } = {
  apple: [
    ...STANDARD_REMOVALS,
    ['Mod+D', 'editor.action.addSelectionToNextFindMatch'],
    ['Mod+Backspace', 'deleteAllLeft'],
    ['Ctrl+G', 'editor.action.gotoLine'],
    ['Mod+L', 'expandLineSelection'],
    ['Ctrl+J', 'editor.action.joinLines'],
    ['F1', 'editor.action.quickCommand'],
    ['F2', 'editor.action.rename'],
    ['Alt+Up', 'editor.action.moveLinesUpAction'],
    ['Alt+Down', 'editor.action.moveLinesDownAction'],
    ['Alt+Shift+Up', 'editor.action.copyLinesUpAction'],
    ['Alt+Shift+Down', 'editor.action.copyLinesDownAction'],
    ['Mod+Shift+Up', 'cursorTopSelect'],
    ['Mod+Shift+Down', 'cursorBottomSelect'],
    ['Mod+[', 'editor.action.outdentLines'],
    ['Mod+]', 'editor.action.indentLines'],
  ],
  other: [
    ...STANDARD_REMOVALS,
    ['Ctrl+D', 'editor.action.addSelectionToNextFindMatch'],
    ['Ctrl+Y', 'redo'],
    ['Ctrl+L', 'expandLineSelection'],
    ['F2', 'editor.action.rename'],
    ['Alt+Shift+Up', 'editor.action.copyLinesUpAction'],
    ['Alt+Shift+Down', 'editor.action.copyLinesDownAction'],
    ['Alt+Shift+Up', 'editor.action.insertCursorAbove'],
    ['Alt+Shift+Down', 'editor.action.insertCursorBelow'],
    ['Ctrl+Shift+Up', 'editor.action.insertCursorAbove'],
    ['Ctrl+Shift+Down', 'editor.action.insertCursorBelow'],
    ['Ctrl+Shift+L', 'editor.action.selectHighlights'],
    ['Ctrl+Shift+I', 'editor.action.formatDocument'],
    ['Ctrl+Shift+A', 'editor.action.blockComment'],
  ],
};

const flatten = (entries: Entry[], apple: boolean): KeymapBinding[] =>
  entries.flatMap(({ action, command, when, ...keys }) =>
    (apple ? keys.apple : keys.other).map((k) => ({ action, keys: k, command, when })),
  );

/** The keys of `keymap` on an Apple (`apple`) or other platform, as Monaco gets them. */
export function keymapBindings(keymap: EditorKeymap, apple: boolean): KeymapBinding[] {
  if (keymap === 'intellij') return flatten([...NAVIGATION, ...INTELLIJ], apple);
  return flatten([...NAVIGATION, ...STANDARD], apple);
}

/** Monaco's default keys `keymap` removes, as `[keys, command]`. */
export function keymapRemovals(keymap: EditorKeymap, apple: boolean): Removal[] {
  if (keymap === 'intellij') {
    return [...NAVIGATION_REMOVALS, ...INTELLIJ_REMOVALS[apple ? 'apple' : 'other']];
  }
  return [...NAVIGATION_REMOVALS, ...STANDARD_REMOVALS];
}

/**
 * Every key of the IntelliJ keymap, the caret cloning arrows included: the code editor keeps
 * them while the keymap is on, although app shortcuts use some of them (see `editorKeeps`).
 */
export function intellijKeys(apple: boolean): string[] {
  const clone = CLONE_CARET_MODIFIER[apple ? 'apple' : 'other'];
  return [
    ...new Set([...flatten(INTELLIJ, apple).map((b) => b.keys), `${clone}+Up`, `${clone}+Down`]),
  ];
}
