// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Plays an AI agent calling the editor tools in the browser mock (dev and end-to-end tests):
 * `window.__mockEditorTool('read_editor_file', { file })` sends the same requests to the editor
 * as the core does (`src-tauri/src/agent/tools/editor.rs`) and resolves with a result shaped
 * like the tool's. Scoping, approvals and secret masking are the core's and are tested there;
 * files are on this computer unless `host` names a host id.
 */
import { emit } from '@tauri-apps/api/event';

import type {
  AgentEditorRequest,
  AgentEditorResponse,
  EditorDocInfo_Deserialize,
  EditorFile_Serialize as EditorFile,
  EditorOp_Serialize,
} from './bindings';

const waiting = new Map<string, (r: AgentEditorResponse) => void>();

/** `agent_editor_respond`: the editor's answer. */
export function respondMockEditor(a: Record<string, unknown>): null {
  const id = a.id as string;
  const answer = waiting.get(id);
  if (!answer) throw { code: 'notFound', message: 'the request is no longer pending' };
  waiting.delete(id);
  answer(a.response as AgentEditorResponse);
  return null;
}

function ask(op: EditorOp_Serialize): Promise<AgentEditorResponse> {
  const id = crypto.randomUUID();
  const request: AgentEditorRequest = { id, client: 'Claude Code 2.1', op };
  return new Promise<AgentEditorResponse>((resolve) => {
    waiting.set(id, resolve);
    void emit('agent://editor', request);
  }).then((r) => {
    void emit('agent://editor-done', id);
    if (r.kind === 'error') throw new Error(r.message);
    return r;
  });
}

interface Args {
  file?: string;
  host?: string;
  start_line?: number;
  end_line?: number;
  line?: number;
  column?: number;
  content?: string;
  edits?: { search: string; replace: string }[];
  description?: string;
}

function fileOf(a: Args): EditorFile {
  const local = !a.host || a.host === 'local' || a.host === 'this computer';
  return {
    source: local ? { type: 'local' } : { type: 'remote', hostId: a.host ?? '' },
    path: a.file ?? '',
  };
}

function hostOf(d: { source: { type: string } }): string {
  return d.source.type === 'local' ? 'this computer' : JSON.stringify(d.source);
}

async function text(file: EditorFile, load: boolean) {
  const r = await ask({ kind: 'read', file, load });
  if (r.kind !== 'text') throw new Error('unexpected answer');
  return r.text;
}

function applyEdits(current: string, a: Args): string {
  if (a.content !== undefined) return a.content;
  let next = current;
  for (const [i, e] of (a.edits ?? []).entries()) {
    const count = next.split(e.search).length - 1;
    if (count !== 1) throw new Error(`edit ${String(i + 1)}: found ${String(count)} times`);
    next = next.replace(e.search, () => e.replace);
  }
  return next;
}

/** Runs editor tool `tool` with `args` as an agent would. */
export async function mockEditorTool(tool: string, args: Args = {}): Promise<unknown> {
  switch (tool) {
    case 'list_editor_files': {
      const r = await ask({ kind: 'list' });
      if (r.kind !== 'docs') throw new Error('unexpected answer');
      return {
        files: r.docs.map((d: EditorDocInfo_Deserialize) => ({
          file: d.path,
          host: hostOf(d),
          language: d.language,
          unsaved_changes: d.dirty,
          active: d.active,
          cursor_line: d.cursorLine,
        })),
      };
    }
    case 'read_editor_file': {
      const t = await text(fileOf(args), false);
      const lines = t.text.split('\n');
      const start = args.start_line ?? 1;
      const end = Math.min(args.end_line ?? lines.length, lines.length);
      return {
        file: args.file,
        language: t.language,
        unsaved_changes: t.dirty,
        total_lines: lines.length,
        start_line: start,
        end_line: end,
        cursor: t.cursor,
        selection: t.selection,
        text: lines.slice(start - 1, end).join('\n'),
      };
    }
    case 'open_in_editor':
      await ask({
        kind: 'open',
        file: fileOf(args),
        line: args.line ?? null,
        column: args.column ?? null,
      });
      return { opened: args.file };
    case 'propose_edit': {
      const file = fileOf(args);
      const current = await text(file, true);
      const next = applyEdits(current.text, args);
      const r = await ask({
        kind: 'propose',
        file,
        text: next,
        description: args.description ?? null,
      });
      if (r.kind !== 'proposal') throw new Error('unexpected answer');
      return { result: r.outcome, saved: r.saved };
    }
    case 'get_diagnostics': {
      const r = await ask({ kind: 'diagnostics' });
      if (r.kind !== 'diagnostics') throw new Error('unexpected answer');
      return {
        problems: r.files
          .filter((f) => !args.file || f.file.path === args.file)
          .flatMap((f) =>
            f.problems.map((p) => ({ file: f.file.path, host: hostOf(f.file), ...p })),
          ),
      };
    }
    default:
      throw new Error(`mock: ${tool} is not an editor tool`);
  }
}
