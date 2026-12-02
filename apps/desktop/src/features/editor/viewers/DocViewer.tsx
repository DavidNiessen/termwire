// SPDX-License-Identifier: GPL-3.0-or-later
/** Shows a document in the viewer that fits it. */
import { FileWarning, RefreshCw } from 'lucide-react';
import { lazy, Suspense, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/controls';
import { EmptyState } from '@/components/ui/misc';

import { CodeEditor } from '../CodeEditor';
import { ensureLoaded, reloadDoc } from '../documents';
import { dataFlavour } from '../fileTypes';
import type { EditorDoc } from '../store';
import { ArchiveViewer } from './ArchiveViewer';
import { DataView } from './DataView';
import { DiffViewer } from './DiffViewer';
import { HexViewer } from './HexViewer';
import { LogViewer } from './LogViewer';
import { ImageViewer } from './ImageViewer';
import { MarkdownView } from './MarkdownView';
import { MediaViewer } from './MediaViewer';
import { NotebookView } from './NotebookView';
import { TableView } from './TableView';

// pdf.js is large: loaded with the first PDF.
const PdfViewer = lazy(() => import('./PdfViewer').then((m) => ({ default: m.PdfViewer })));

interface Props {
  tabId: string;
  groupId: string;
  doc: EditorDoc;
  visible: boolean;
}

export function DocViewer({ tabId, groupId, doc, visible }: Props) {
  const { t } = useTranslation();
  // Restored documents are read when they are first shown.
  useEffect(() => ensureLoaded(doc.id), [doc.id]);
  if (doc.state === 'error') {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <EmptyState
          icon={<FileWarning />}
          title={t('editor.openFailed', { name: doc.name })}
          description={doc.error ?? ''}
          action={
            <Button variant="secondary" onClick={() => void reloadDoc(doc.id)}>
              <RefreshCw className="size-4" />
              {t('editor.retry')}
            </Button>
          }
        />
      </div>
    );
  }
  switch (doc.viewer) {
    case 'diff':
      return <DiffViewer doc={doc} />;
    case 'markdown':
      return <MarkdownView tabId={tabId} groupId={groupId} doc={doc} visible={visible} />;
    case 'image':
      return <ImageViewer doc={doc} />;
    case 'video':
    case 'audio':
      return <MediaViewer doc={doc} kind={doc.viewer} visible={visible} />;
    case 'pdf':
      return (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <PdfViewer doc={doc} />
        </Suspense>
      );
    case 'table':
      return <TableView doc={doc} />;
    case 'archive':
      return <ArchiveViewer tabId={tabId} doc={doc} />;
    case 'hex':
      return <HexViewer doc={doc} />;
    case 'log':
      return <LogViewer doc={doc} />;
    case 'notebook':
      return <NotebookView tabId={tabId} groupId={groupId} doc={doc} visible={visible} />;
    case 'text': {
      // JSON and YAML: the editor with its data tree.
      const flavour = dataFlavour(doc.name, doc.language);
      if (flavour)
        return (
          <DataView tabId={tabId} groupId={groupId} doc={doc} visible={visible} flavour={flavour} />
        );
      return <CodeEditor tabId={tabId} groupId={groupId} docId={doc.id} visible={visible} />;
    }
  }
}
