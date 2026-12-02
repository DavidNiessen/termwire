// SPDX-License-Identifier: GPL-3.0-or-later
/** Shows a document in the viewer that fits it. */
import { FileWarning, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/misc';

import { CodeEditor } from '../CodeEditor';
import { reloadDoc } from '../documents';
import type { EditorDoc } from '../store';
import { DiffViewer } from './DiffViewer';

interface Props {
  tabId: string;
  groupId: string;
  doc: EditorDoc;
  visible: boolean;
}

export function DocViewer({ tabId, groupId, doc, visible }: Props) {
  const { t } = useTranslation();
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
    default:
      return <CodeEditor tabId={tabId} groupId={groupId} docId={doc.id} visible={visible} />;
  }
}
