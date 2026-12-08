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

// Each viewer is loaded with the first file it shows: most sessions only ever need the code
// editor, and pdf.js, the markdown renderer and the YAML parser are large.
const ArchiveViewer = lazy(() =>
  import('./ArchiveViewer').then((m) => ({ default: m.ArchiveViewer })),
);
const DataView = lazy(() => import('./DataView').then((m) => ({ default: m.DataView })));
const DiffViewer = lazy(() => import('./DiffViewer').then((m) => ({ default: m.DiffViewer })));
const HexViewer = lazy(() => import('./HexViewer').then((m) => ({ default: m.HexViewer })));
const MergeViewer = lazy(() => import('./MergeViewer').then((m) => ({ default: m.MergeViewer })));
const PullViewer = lazy(() => import('./PullViewer').then((m) => ({ default: m.PullViewer })));
const NewPullViewer = lazy(() =>
  import('./NewPullViewer').then((m) => ({ default: m.NewPullViewer })),
);
const LogViewer = lazy(() => import('./LogViewer').then((m) => ({ default: m.LogViewer })));
const ImageViewer = lazy(() => import('./ImageViewer').then((m) => ({ default: m.ImageViewer })));
const MarkdownView = lazy(() =>
  import('./MarkdownView').then((m) => ({ default: m.MarkdownView })),
);
const MediaViewer = lazy(() => import('./MediaViewer').then((m) => ({ default: m.MediaViewer })));
const NotebookView = lazy(() =>
  import('./NotebookView').then((m) => ({ default: m.NotebookView })),
);
const PdfViewer = lazy(() => import('./PdfViewer').then((m) => ({ default: m.PdfViewer })));
const TableView = lazy(() => import('./TableView').then((m) => ({ default: m.TableView })));

interface Props {
  paneId: string;
  doc: EditorDoc;
  visible: boolean;
}

export function DocViewer(props: Props) {
  return (
    <Suspense
      fallback={
        <div className="flex h-full items-center justify-center">
          <Spinner />
        </div>
      }
    >
      <Viewer {...props} />
    </Suspense>
  );
}

function Viewer({ paneId, doc, visible }: Props) {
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
    case 'merge':
      return <MergeViewer doc={doc} />;
    case 'pull':
      return <PullViewer paneId={paneId} doc={doc} />;
    case 'newPull':
      return <NewPullViewer paneId={paneId} doc={doc} />;
    case 'markdown':
      return <MarkdownView paneId={paneId} doc={doc} visible={visible} />;
    case 'image':
      return <ImageViewer doc={doc} />;
    case 'video':
    case 'audio':
      return <MediaViewer doc={doc} kind={doc.viewer} visible={visible} />;
    case 'pdf':
      return <PdfViewer doc={doc} />;
    case 'table':
      return <TableView doc={doc} />;
    case 'archive':
      return <ArchiveViewer paneId={paneId} doc={doc} />;
    case 'hex':
      return <HexViewer doc={doc} />;
    case 'log':
      return <LogViewer doc={doc} />;
    case 'notebook':
      return <NotebookView paneId={paneId} doc={doc} visible={visible} />;
    case 'text': {
      // JSON and YAML: the editor with its data tree.
      const flavour = dataFlavour(doc.name, doc.language);
      if (flavour)
        return <DataView paneId={paneId} doc={doc} visible={visible} flavour={flavour} />;
      return <CodeEditor paneId={paneId} docId={doc.id} visible={visible} />;
    }
  }
}
