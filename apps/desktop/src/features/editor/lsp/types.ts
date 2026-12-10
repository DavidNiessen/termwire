// SPDX-License-Identifier: GPL-3.0-or-later
/** The parts of the Language Server Protocol the editor uses (positions are UTF-16 based). */

export interface Position {
  line: number;
  character: number;
}
export interface Range {
  start: Position;
  end: Position;
}
export interface Location {
  uri: string;
  range: Range;
}
export interface LocationLink {
  /** The span at the origin the link applies to (the whole name under the mouse). */
  originSelectionRange?: Range;
  targetUri: string;
  targetRange: Range;
  targetSelectionRange: Range;
}
export interface TextEdit {
  range: Range;
  newText: string;
}
export interface MarkupContent {
  kind: 'markdown' | 'plaintext';
  value: string;
}
export interface MarkedString {
  language: string;
  value: string;
}

export interface Diagnostic {
  range: Range;
  severity?: 1 | 2 | 3 | 4;
  code?: string | number;
  source?: string;
  message: string;
  tags?: (1 | 2)[];
}

export interface Command {
  title: string;
  command: string;
  arguments?: unknown[];
}

export interface CompletionItem {
  label: string;
  labelDetails?: { detail?: string; description?: string };
  kind?: number;
  tags?: number[];
  detail?: string;
  documentation?: string | MarkupContent;
  deprecated?: boolean;
  preselect?: boolean;
  sortText?: string;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: 1 | 2;
  textEdit?: TextEdit | { newText: string; insert: Range; replace: Range };
  additionalTextEdits?: TextEdit[];
  commitCharacters?: string[];
  command?: Command;
  data?: unknown;
}
export interface CompletionList {
  isIncomplete: boolean;
  items: CompletionItem[];
}

export interface Hover {
  contents: MarkupContent | MarkedString | string | (MarkedString | string)[];
  range?: Range;
}

export interface SignatureHelp {
  signatures: {
    label: string;
    documentation?: string | MarkupContent;
    parameters?: { label: string | [number, number]; documentation?: string | MarkupContent }[];
  }[];
  activeSignature?: number;
  activeParameter?: number;
}

export interface DocumentHighlight {
  range: Range;
  kind?: 1 | 2 | 3;
}

export interface DocumentSymbol {
  name: string;
  detail?: string;
  kind: number;
  deprecated?: boolean;
  range: Range;
  selectionRange: Range;
  children?: DocumentSymbol[];
}
export interface SymbolInformation {
  name: string;
  kind: number;
  location: Location;
  containerName?: string;
}

export interface TextDocumentEdit {
  textDocument: { uri: string; version?: number | null };
  edits: TextEdit[];
}
export interface FileOptions {
  overwrite?: boolean;
  ignoreIfExists?: boolean;
}
export interface CreateFile {
  kind: 'create';
  uri: string;
  options?: FileOptions;
}
export interface RenameFile {
  kind: 'rename';
  oldUri: string;
  newUri: string;
  options?: FileOptions;
}
export interface DeleteFile {
  kind: 'delete';
  uri: string;
  options?: { recursive?: boolean; ignoreIfNotExists?: boolean };
}
export interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: (TextDocumentEdit | CreateFile | RenameFile | DeleteFile)[];
}

export interface CodeAction {
  title: string;
  kind?: string;
  diagnostics?: Diagnostic[];
  isPreferred?: boolean;
  disabled?: { reason: string };
  edit?: WorkspaceEdit;
  command?: Command;
}

export interface InlayHint {
  position: Position;
  label: string | { value: string }[];
  kind?: 1 | 2;
  paddingLeft?: boolean;
  paddingRight?: boolean;
}

type Opt<T = object> = boolean | T | undefined;

export interface ServerCapabilities {
  textDocumentSync?:
    number | { openClose?: boolean; change?: number; save?: boolean | { includeText?: boolean } };
  completionProvider?: { triggerCharacters?: string[]; resolveProvider?: boolean };
  hoverProvider?: Opt;
  signatureHelpProvider?: { triggerCharacters?: string[]; retriggerCharacters?: string[] };
  definitionProvider?: Opt;
  declarationProvider?: Opt;
  typeDefinitionProvider?: Opt;
  implementationProvider?: Opt;
  referencesProvider?: Opt;
  documentHighlightProvider?: Opt;
  documentSymbolProvider?: Opt;
  renameProvider?: Opt<{ prepareProvider?: boolean }>;
  documentFormattingProvider?: Opt;
  documentRangeFormattingProvider?: Opt;
  codeActionProvider?: Opt;
  inlayHintProvider?: Opt;
  executeCommandProvider?: { commands: string[] };
  workspace?: {
    /**
     * URI schemes whose documents the server serves itself (`workspace/textDocumentContent`,
     * LSP 3.18): sources and decompiled classes in libraries (`jar:`, `jrt:`).
     */
    textDocumentContent?: { schemes?: string[] };
  };
}
