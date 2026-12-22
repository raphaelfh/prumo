/**
 * ArticleFormHeader — chrome pieces extracted out of ArticleForm.tsx to keep
 * that file under the file-size fitness cap (`scripts/fitness/check_file_size.py`):
 * the shared Cancel/Save action pair and the loading placeholder. ArticleForm
 * keeps its own compact action-only strip and renders ArticleFormActions
 * inside it.
 */

import {Loader2, Save} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {RunFormSkeleton} from '@/components/runs/RunScreenSkeleton';

export function ArticleFormLoadingState() {
    return (
        <div className="p-4">
            <RunFormSkeleton label={t('articles', 'loadingArticle')}/>
        </div>
    );
}

interface ArticleFormActionsProps {
    mode: 'add' | 'edit';
    saving: boolean;
    disabled: boolean;
    onCancel: () => void;
    onSave: () => void;
}

/** Cancel/Save action pair rendered in the panel's compact action strip. */
export function ArticleFormActions({mode, saving, disabled, onCancel, onSave}: ArticleFormActionsProps) {
    return (
        <div className="flex items-center gap-2" data-testid="article-form-actions">
            <Button variant="outline" size="sm" onClick={onCancel}>
                {t('common', 'cancel')}
            </Button>
            <Button
                size="sm"
                className="font-medium"
                onClick={onSave}
                disabled={disabled}
            >
                {saving ? (
                    <>
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin"/>
                        {t('articles', 'saving')}
                    </>
                ) : (
                    <>
                        <Save className="mr-1.5 h-3.5 w-3.5"/>
                        {mode === 'add' ? t('articles', 'createArticle') : t('common', 'save')}
                    </>
                )}
            </Button>
        </div>
    );
}
