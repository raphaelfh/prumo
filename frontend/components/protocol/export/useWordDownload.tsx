/**
 * The request for the Word file: one at a time, and the sentence to show when it fails.
 *
 * It outlives the page that asked: left meanwhile, a file that arrives is still saved and said, and
 * a failure is said in a toast, as the dialog that would have said it is gone.
 */
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {t} from '@/lib/copy';
import {triggerDownload} from '@/lib/download';
import {projectSlug} from '@/lib/protocol/prosperoMarkdown';
import {conflictOf, downloadProtocolWord} from '@/services/protocolService';

export function useWordDownload(
  projectId: string,
  projectName: string,
): {pending: boolean; failure: string | null; start: () => void; clear: () => void} {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // Also between two presses that land before the next render.
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const download = async () => {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setFailure(null);
    const result = await downloadProtocolWord(projectId);
    running.current = false;
    if (mounted.current) setPending(false);
    if (!result.ok) {
      if (!mounted.current) {
        toast.error(t('protocolExport', 'failedTitle'));
        return;
      }
      // Never the server's own message.
      setFailure(t('protocolExport', conflictOf(result.error) === 'PROTOCOL_EMPTY' ? 'emptyBody' : 'failedBody'));
      return;
    }
    // The server's name carries the version only: the page puts the project in front.
    const slug = projectSlug(projectName);
    const {blob, filename} = result.data;
    triggerDownload(blob, slug ? `${slug}-${filename}` : filename);
    toast.success(t('protocolExport', 'wordDone'));
  };

  return {pending, failure, start: () => void download(), clear: () => setFailure(null)};
}
