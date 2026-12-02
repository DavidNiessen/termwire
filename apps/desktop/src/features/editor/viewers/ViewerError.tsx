// SPDX-License-Identifier: GPL-3.0-or-later
/** What a viewer shows when it cannot show the file: why, and other ways to open it. */
import { FileWarning, FolderInput, Binary } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/misc';

import { openWithSystem } from '../../files/actions';
import { switchViewer } from '../documents';
import type { EditorDoc } from '../store';

export function ViewerError({ doc, message }: { doc: EditorDoc; message: string }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-6">
      <EmptyState
        icon={<FileWarning />}
        title={t('viewer.cannotShow', { name: doc.name })}
        description={message}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {doc.ref ? (
              <Button
                variant="secondary"
                onClick={() => {
                  if (doc.ref) openWithSystem(doc.ref);
                }}
              >
                <FolderInput className="size-4" />
                {t('files.openWithSystem')}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => switchViewer(doc.id, 'hex')}>
              <Binary className="size-4" />
              {t('viewer.showHex')}
            </Button>
          </div>
        }
      />
    </div>
  );
}
