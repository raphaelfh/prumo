/**
 * ArticleForm — add/edit article with settings-style cards, continuous scroll in the main column,
 * and a section nav that syncs with scroll (IntersectionObserver). Use variant "panel" inside a Sheet.
 */

import {useEffect, useImperativeHandle, useRef, useState, type Ref} from "react";
import {useQueryClient} from "@tanstack/react-query";
import {toast} from "sonner";
import {
  BookOpen,
  FileText,
  Hash,
  Tag,
  Upload
} from "lucide-react";
import {useFormDirty} from '@/hooks/articles/useFormDirty';
import {useIsBelowDesktop} from '@/hooks/use-mobile';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import type {SaveOutcome} from '@/stores/leaveGuard';
import {canEditArticles} from '@/types/project';
import {ArticleFileUploadDialogNew} from './ArticleFileUploadDialogNew';
import {type StagedArticleFile} from './ArticleFilesSection';
import {dateFieldError, type DateField} from './dateFieldError';
import {ArticleFormSteps, type ArticleFormStep, type FormStep} from './ArticleFormSteps';
import {ArticleFormActions, ArticleFormLoadingState} from './ArticleFormHeader';
import {isScrolledToBottom, resolveActiveStep} from '@/lib/articleFormScrollspy';
import {BasicInfoSection} from './sections/BasicInfoSection';
import {PublicationSection} from './sections/PublicationSection';
import {IdentifiersSection} from './sections/IdentifiersSection';
import {AdditionalInfoSection} from './sections/AdditionalInfoSection';
import {FilesSection} from './sections/FilesSection';
import {t, tn} from '@/lib/copy';
import {articleKeys} from '@/lib/query-keys';
import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {triggerDownload} from '@/lib/download';
import {
    fetchArticle,
    fetchArticleFiles,
    insertArticle,
    updateArticle,
    uploadArticleFile,
    downloadFileBlob,
    deleteArticleFile,
    type ArticleFileRecord,
} from '@/services/articlesService';
import {generateStorageKey} from '@/lib/file-validation';
import {FILE_ROLES} from '@/lib/file-constants';
import {authorsFromRows, newAuthorRow, rowsFromAuthorsArray, type AuthorFormRow} from '@/lib/articleAuthors';
import {
    ARTICLE_FIELD_LABELS,
    EMPTY_FORM,
    changesOf,
    columnsOf,
    formOf,
    type ArticleColumns,
    type ArticleField,
    type ArticleFormData,
} from '@/lib/articleColumns';
import {failureText, isNoConnection} from '@/lib/error-utils';
import {ErrorState} from '@/components/patterns/ErrorState';
import {focusStaleFields, StaleFieldsBanner} from '@/components/patterns/StaleFieldsBanner';
import {
    ITEM_TYPE_CUSTOM_SELECT_VALUE,
    ITEM_TYPE_NONE_SELECT_VALUE,
    isKnownZoteroItemType,
} from '@/lib/zoteroItemTypes';

// Re-use the service type (same shape)
type ArticleFile = ArticleFileRecord;

export interface ArticleFormHandle {
  /** What Save and Create do. */
  save: () => Promise<SaveOutcome>;
}

interface ArticleFormProps {
  formRef?: Ref<ArticleFormHandle>;
  mode: 'add' | 'edit';
  projectId: string;
  articleId?: string;
  /** Everything is saved: nothing of the form is left to do. */
  onComplete?: () => void;
    /** Cancel. */
    onDismiss: () => void;
    /** Reports whether the form holds unsaved edits, so a host panel can guard
     *  navigation away from it. Fires on every transition of the flag. */
    onDirtyChange?: (dirty: boolean) => void;
    /** Fired once when add mode's insert succeeds, with the new article's id.
     *  The form deliberately does NOT put this in the URL — that would remount
     *  the tree and destroy the staged File objects (see the note at the
     *  createdArticleId declaration) — so a host panel learns the id here. */
    onArticleCreated?: (articleId: string) => void;
}


const fingerprintOf = (form: ArticleFormData, authors: AuthorFormRow[]) =>
  JSON.stringify({form, authors: authorsFromRows(authors)});

const STEPS: ArticleFormStep[] = [
  {
    id: 'basic',
      label: t('articles', 'basicInfo'),
    icon: FileText,
      description: t('articles', 'basicInfoDesc'),
  },
  {
    id: 'publication',
      label: t('articles', 'publication'),
    icon: BookOpen,
      description: t('articles', 'publicationDesc'),
  },
  {
    id: 'identifiers',
      label: t('articles', 'identifiersLabel'),
    icon: Hash,
      description: t('articles', 'identifiersDesc'),
  },
  {
    id: 'additional',
      label: t('articles', 'additionalInfo'),
    icon: Tag,
      description: t('articles', 'additionalInfoDesc'),
  },
  {
    id: 'files',
      label: t('articles', 'filesLabel'),
    icon: Upload,
      description: t('articles', 'filesDesc'),
  }
];

export function ArticleForm({
                                formRef,
                                mode,
                                projectId,
                                articleId,
                                onComplete,
                                onDismiss,
                                onDirtyChange,
                                onArticleCreated,
                            }: ArticleFormProps) {
    const queryClient = useQueryClient();
    // Save and the file controls need a reviewer-capable role (unknown while it loads):
    // RLS refuses an article or file write from a viewer.
    const {role} = useProjectMemberRole(projectId);
    const canEditFiles = canEditArticles(role);
    // Below lg, Save/Cancel join the section-rail row instead of their own bar
    // — reclaiming a whole bar of vertical space in the pane that has least
    // of it (the stacked layout's panel). At lg+ they keep their own strip.
    const belowDesktop = useIsBelowDesktop();

    const [activeSection, setActiveSection] = useState<FormStep>('basic');
  /** Why the article could not be read. Without what is stored there is nothing to edit, or to save over. */
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [saving, setSaving] = useState(false);
  /** The columns as this form last read or wrote them: what a save compares with. */
  const [stored, setStored] = useState<ArticleColumns | null>(null);
  /** What a colleague saved meanwhile in fields that were changed here too: the person says which one stays. */
  const [clash, setClash] = useState<{fields: ArticleField[]; now: ArticleColumns} | null>(null);
  const [files, setFiles] = useState<ArticleFile[]>([]);
  const [showFileUpload, setShowFileUpload] = useState(false);
  const [stagedFiles, setStagedFiles] = useState<StagedArticleFile[]>([]);

  // Set once the add-mode row lands. Its ONLY job is to stop a retry from
  // inserting a second article; the form deliberately does NOT derive a mode
  // from it — `mode` is a prop owned by the URL, and rewriting the URL would
  // remount this tree and destroy the staged `File` objects.
  const [createdArticleId, setCreatedArticleId] = useState<string | null>(null);
  /** What each try to add this article sent, when no answer came: one of them may be stored already. */
  const [unanswered, setUnanswered] = useState<ArticleColumns[]>([]);
  const [fileToDelete, setFileToDelete] = useState<ArticleFile | null>(null);
  const [deletingFile, setDeletingFile] = useState(false);

    // State for validation errors
  const [validationErrors, setValidationErrors] = useState<{
    publication_year?: string;
    publication_month?: string;
    publication_day?: string;
  }>({});
  // Surfaced on the Title row after a failed save attempt (handleSave's own
  // guard, below). NOT used to gate the Create/Save button — see the note on
  // `formActions`'s `disabled` prop for why.
  const [titleError, setTitleError] = useState<string | undefined>(undefined);

    // Form
    const [authorRows, setAuthorRows] = useState<AuthorFormRow[]>(() => [newAuthorRow()]);
  const [formData, setFormData] = useState<ArticleFormData>(EMPTY_FORM);

  /**
   * Dirty tracking. The fingerprint is the SAVED shape, not the widget state:
   * AuthorFormRow.id is a uuidv4 minted fresh by rowsFromAuthorsArray on every
   * load, so comparing rows directly would report dirty forever and make the
   * host panel's guard fire on every row click.
   */
  const fingerprint = fingerprintOf(formData, authorRows);
  const ready = mode === 'add' || stored !== null;
  const {setTyping, settle} = useFormDirty(
    fingerprint,
    ready,
    // A file that did not land is still unsaved.
    stagedFiles.length > 0,
    onDirtyChange,
  );

  const effectiveArticleId = articleId ?? createdArticleId ?? undefined;

  const loadArticle = async () => {
    if (!articleId) return;

    setLoadError(null);
    const result = await fetchArticle(articleId);
    if (!result.ok) {
      setLoadError(result.error);
      return;
    }

    const columns = result.data as unknown as ArticleColumns;
    setStored(columns);
    setAuthorRows(rowsFromAuthorsArray(columns.authors));
    setFormData(formOf(columns));
  };

  const loadFilesFor = async (targetId: string) => {
    const result = await fetchArticleFiles(targetId);
    if (result.ok) {
      setFiles(result.data);
    }
    // silent on error — files are best-effort
  };

  const loadFiles = async () => {
    if (!effectiveArticleId) return;
    await loadFilesFor(effectiveArticleId);
  };

  const load = () => {
    void loadArticle();
    void loadFiles();
  };

    // Load article data (edit mode)
  useEffect(() => {
    if (mode === 'edit' && articleId) {
      // Microtask so the loaders' setState calls run in async callbacks.
      queueMicrotask(load);
    }
  }, [mode, articleId]);

    const scrollRef = useRef<HTMLDivElement>(null);

    const scrollToSection = (step: FormStep) => {
        document.getElementById(`article-section-${step}`)?.scrollIntoView({behavior: 'smooth', block: 'start'});
        setActiveSection(step); // explicit click wins immediately; see the bottom-of-scroll override below
    };

    useEffect(() => {
        if (!ready) return;
        const root = scrollRef.current;
        if (!root) return;
        const els = STEPS.map((s) => document.getElementById(`article-section-${s.id}`)).filter(
            (n): n is HTMLElement => n !== null
        );
        if (els.length === 0) return;
        const lastStepId = STEPS[STEPS.length - 1].id; // "root" is reused below; no second listener on window
        const ratios = new Map<string, number>();
        const applyActiveStep = () => {
            const next = resolveActiveStep(ratios, lastStepId, isScrolledToBottom(root)); if (next) setActiveSection(next);
        };
        const io = new IntersectionObserver(
            (entries) => {
                for (const en of entries) {
                    const id = en.target.id.replace('article-section-', '');
                    if (en.isIntersecting) {
                        ratios.set(id, en.intersectionRatio);
                    } else {
                        ratios.delete(id);
                    }
                }
                applyActiveStep();
            },
            {root, threshold: [0, 0.08, 0.2, 0.35, 0.5, 1], rootMargin: '-8% 0px -45% 0px'}
        );
        els.forEach((el) => io.observe(el));
        root.addEventListener('scroll', applyActiveStep, {passive: true});
        return () => {
            io.disconnect();
            root.removeEventListener('scroll', applyActiveStep);
        };
    }, [ready, mode, articleId]);

    // Date field validation
  const validateDateField = (field: DateField, value: string): string | undefined => {
    const error = dateFieldError(field, value);
    setValidationErrors(prev => ({ ...prev, [field]: error }));
    return error;
  };

    // Handler for date field changes with validation
  const handleDateFieldChange = (field: DateField, value: string) => {
    setFormData(prev => ({ ...prev, [field]: value }));
    validateDateField(field, value);
  };

  /**
   * Uploads every staged file against `targetId`, sequentially so a MAIN
   * conflict surfaces before the rest. Returns the ids that failed; those stay
   * staged and retryable, and the ones that succeeded are dropped from the list
   * so a retry never uploads them twice.
   */
  const uploadStagedFiles = async (targetId: string): Promise<string[]> => {
    if (stagedFiles.length === 0) return [];

    const failures = new Map<string, string>();
    for (const staged of stagedFiles) {
      const result = await uploadArticleFile({
        projectId,
        articleId: targetId,
        storageKey: generateStorageKey(projectId, targetId, staged.file.name),
        file: staged.file,
        role: staged.role,
      });
      if (!result.ok) {
        failures.set(staged.id, result.error.message || t('articles', 'errorUnknown'));
      }
    }

    setStagedFiles(prev =>
      prev
        .filter(f => failures.has(f.id))
        .map(f => ({...f, error: failures.get(f.id)})),
    );
    return [...failures.keys()];
  };

  /** Focus on what a refused save is about: the field in error, or what the section offers. */
  const goToSection = (step: FormStep) => {
    const section = document.getElementById(`article-section-${step}`);
    const inError = section?.querySelector<HTMLElement>('[aria-invalid="true"]');
    (inError ?? section?.querySelector('button'))?.focus();
  };

  const saveOnce = async (seenNow: ArticleColumns | null): Promise<SaveOutcome> => {
    if (!formData.title.trim()) {
        const message = t('articles', 'titleRequiredToast');
        setTitleError(message);
        toast.error(message);
        scrollToSection('basic');
      return {goTo: () => goToSection('basic')};
    }
    setTitleError(undefined);

      // Validate all date fields before save
    const yearError = validateDateField('publication_year', formData.publication_year);
    const monthError = validateDateField('publication_month', formData.publication_month);
    const dayError = validateDateField('publication_day', formData.publication_day);

    if (yearError || monthError || dayError) {
        toast.error(t('articles', 'fixDateErrors'));
        scrollToSection('publication');
      return {goTo: () => goToSection('publication')};
    }

    setSaving(true);

    const sent = columnsOf(formData, authorRows);

    // Creating an article with staged files is two writes: the row, then N
    // uploads. `saving` stays true across BOTH — clearing it after phase one
    // would re-enable Create while the row already exists, and a second click
    // would insert a duplicate.
    const isCreating = mode === 'add' && createdArticleId === null;

    let savedArticleId = articleId ?? createdArticleId;
    let seen = seenNow;
    if (savedArticleId === null) {
      const created = await insertArticle(projectId, sent, unanswered);
      if (!created.ok) {
        setSaving(false);
        if (isNoConnection(created.error)) setUnanswered([...unanswered, sent]);
        toast.error(failureText(t('articles', 'errorCreateArticle'), created.error));
        return 'failed'; // staged files are untouched, so the user can fix and retry
      }
      savedArticleId = created.data.id;
      seen = created.data.stored;
      setUnanswered([]);
      setStored(seen);
      setCreatedArticleId(savedArticleId);
      onArticleCreated?.(savedArticleId);
    } else if (seen === null) {
      // Not read yet: there is no form then, and nothing to save.
      setSaving(false);
      return 'failed';
    }
    const changes = changesOf(sent, seen);
    if (Object.keys(changes).length > 0) {
      const updated = await updateArticle(savedArticleId, changes, seen);
      if (!updated.ok) {
        setSaving(false);
        toast.error(failureText(t('articles', 'errorUpdateArticle'), updated.error));
        return 'failed';
      }
      const {clash: fields, now} = updated.data;
      if (fields.length > 0) {
        setSaving(false);
        setClash({fields, now});
        return {goTo: focusStaleFields};
      }
      // Only what was sent: a colleague's value in another field was not seen in this form.
      setStored({...seen, ...changes});
    }
    // Phase two. Only files that have not landed yet are retried.
    const failedIds = await uploadStagedFiles(savedArticleId);
    // The row is written (created or updated) and its uploads settled, so the
    // screening reads refetch with a fresh `has_pdf`.
    void invalidateScreening(queryClient, projectId);
    void queryClient.invalidateQueries({queryKey: articleKeys.files(savedArticleId)});

    setSaving(false);

    const editedSince = settle(fingerprint);

    if (failedIds.length > 0) {
      // The row persisted, so the sheet MUST stay open: these `File` objects
      // exist nowhere else and dismissing would drop them silently.
      toast.warning(
        tn('articles', failedIds.length, 'stagedUploadPartialOne', 'stagedUploadPartial'),
      );
      void loadFilesFor(savedArticleId);
      return {goTo: () => goToSection('files')};
    }

    toast.success(isCreating ? t('articles', 'articleCreatedSuccess') : t('articles', 'articleUpdatedSuccess'));

    void invalidateProjectArticles(queryClient, projectId);
    // Closing would drop what was typed during the save.
    if (!editedSince) onComplete?.();
    return 'saved';
  };

  // A second press while a save is on its way waits for that one: no second article.
  const saveInFlight = useRef<Promise<SaveOutcome> | null>(null);
  const handleSave = (seen = stored): Promise<SaveOutcome> => {
    const save = saveInFlight.current ?? saveOnce(seen);
    saveInFlight.current = save;
    return save.finally(() => {
      saveInFlight.current = null;
    });
  };
  useImperativeHandle(formRef, () => ({save: () => handleSave()}));

  const keepMine = () => {
    if (!clash || !stored) return;
    const seen = {...stored, ...Object.fromEntries(clash.fields.map((field) => [field, clash.now[field]]))};
    setStored(seen);
    setClash(null);
    void handleSave(seen);
  };
  /** The colleague's values in the fields in question; whatever else was changed here stays. */
  const loadLatest = () => {
    if (!clash || !stored) return;
    const mine = changesOf(columnsOf(formData, authorRows), stored);
    clash.fields.forEach((field) => delete mine[field]);
    const merged = {...clash.now, ...mine};
    setStored(clash.now);
    setAuthorRows(rowsFromAuthorsArray(merged.authors));
    setFormData(formOf(merged));
    settle(fingerprintOf(formOf(clash.now), rowsFromAuthorsArray(clash.now.authors)));
    setClash(null);
  };

  const downloadFile = async (file: ArticleFile) => {
    const result = await downloadFileBlob(file.storage_key);
    if (!result.ok) {
      toast.error(t('articles', 'errorDownloadFile'));
      return;
    }
    triggerDownload(result.data, file.original_filename || "document.pdf");
  };

  const handleDeleteFile = async () => {
    if (!fileToDelete) return;

    setDeletingFile(true);
    const result = await deleteArticleFile(fileToDelete.id, fileToDelete.storage_key);
    setDeletingFile(false);

    if (!result.ok) {
      toast.error(t('articles', 'errorRemoveFile'));
      return;
    }

      toast.success(t('articles', 'fileRemovedSuccess'));
      void loadFiles(); // Reload file list
    setFileToDelete(null);
  };

  const openDeleteDialog = (file: ArticleFile) => {
    setFileToDelete(file);
  };

  const viewPDF = async (file: ArticleFile) => {
    const result = await downloadFileBlob(file.storage_key);
    if (!result.ok) {
      toast.error(t('articles', 'errorViewPdf'));
      return;
    }
    const blob = new Blob([result.data], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

    const itemTypeSelectValue = (() => {
        const v = formData.article_type.trim();
        if (!v) return ITEM_TYPE_NONE_SELECT_VALUE;
        if (isKnownZoteroItemType(v)) return v;
        return ITEM_TYPE_CUSTOM_SELECT_VALUE;
    })();

    const onItemTypeSelectChange = (value: string) => {
        if (value === ITEM_TYPE_NONE_SELECT_VALUE) {
            setFormData((prev) => ({...prev, article_type: ''}));
            return;
        }
        if (value === ITEM_TYPE_CUSTOM_SELECT_VALUE) {
            setFormData((prev) => ({...prev, article_type: ''}));
            return;
        }
        setFormData((prev) => ({...prev, article_type: value}));
    };

    if (loadError) {
        return <ErrorState message={isNoConnection(loadError) ? loadError.message : t('articles', 'errorLoadArticle')} onRetry={load}/>;
    }
    if (!ready) {
        return <ArticleFormLoadingState/>;
    }

    const formActions = (
        // Gating this on an empty title used to make a single real
        // click impossible: the Title row only commits into `formData` on
        // blur, mousedown-before-click fires that blur, and by the time the
        // click itself would fire the button had only JUST re-enabled — a
        // real browser never activates a click on an element that was
        // disabled at mousedown. Validate on click instead (handleSave
        // already does) and only gate on `saving`.
        <ArticleFormActions
            mode={mode}
            saving={saving}
            disabled={saving || !canEditFiles}
            onCancel={onDismiss}
            onSave={() => void handleSave()}
        />
    );

    return (
        <div className="flex flex-col bg-background min-h-0 h-full">
            {/* The hosting panel's strip already names the article and owns
                the exit, so the form itself keeps only the actions. Below lg
                they move onto the section-rail row instead (see `actions`
                below) to reclaim a whole bar of vertical space. */}
            {!belowDesktop && (
                <div className="flex shrink-0 items-center justify-end gap-2 border-b border-border/40 px-3 py-1.5">
                    {formActions}
                </div>
            )}

            <div className="flex flex-1 flex-col overflow-hidden min-h-0 lg:flex-row lg:flex-row-reverse">
                <ArticleFormSteps
                    steps={STEPS}
                    activeStep={activeSection}
                    onSelect={scrollToSection}
                    titleMissing={!formData.title.trim()}
                    compact
                    actions={belowDesktop ? formActions : undefined}
                />

                <main
                    ref={scrollRef}
                    className="min-h-0 flex-1 overflow-y-auto bg-muted/25 dark:bg-muted/10"
                >
                    <div className="mx-auto w-full max-w-6xl 2xl:max-w-7xl space-y-8 px-4 py-5 sm:px-6 lg:px-8 lg:py-6">
                        {clash && (
                            <StaleFieldsBanner
                                fields={clash.fields.map((field) => ARTICLE_FIELD_LABELS[field])}
                                onLoadLatest={loadLatest}
                                onKeepMine={keepMine}
                            />
                        )}
                        <BasicInfoSection
                            formData={formData}
                            setFormData={setFormData}
                            onTyping={setTyping}
                            saving={saving}
                            authorRows={authorRows}
                            onAuthorRowsChange={setAuthorRows}
                            itemTypeSelectValue={itemTypeSelectValue}
                            onItemTypeSelectChange={onItemTypeSelectChange}
                            titleError={titleError}
                            onTitleCommit={(next) => {
                                setFormData((prev) => ({...prev, title: next}));
                                if (next.trim()) setTitleError(undefined);
                            }}
                        />

                        <PublicationSection
                            formData={formData}
                            setFormData={setFormData}
                            onTyping={setTyping}
                            validationErrors={validationErrors}
                            onDateFieldChange={handleDateFieldChange}
                            onValidateDateField={validateDateField}
                        />

                        <IdentifiersSection formData={formData} setFormData={setFormData} onTyping={setTyping}/>

                        <AdditionalInfoSection formData={formData} setFormData={setFormData} onTyping={setTyping} saving={saving}/>

                        <FilesSection
                            files={files}
                            stagedFiles={stagedFiles}
                            onRemoveStaged={(id) =>
                                setStagedFiles(prev => prev.filter(f => f.id !== id))
                            }
                            fileToDelete={fileToDelete}
                            deleting={deletingFile}
                            onView={viewPDF}
                            onDownload={downloadFile}
                            onRequestDelete={openDeleteDialog}
                            onCancelDelete={() => setFileToDelete(null)}
                            onConfirmDelete={handleDeleteFile}
                            onAddFiles={() => setShowFileUpload(true)}
                            canEdit={canEditFiles}
                            saving={saving}
                        />
                    </div>
                </main>
      </div>

        {/* File upload modal */}
      {showFileUpload && (
        <ArticleFileUploadDialogNew
          open={showFileUpload}
          onOpenChange={setShowFileUpload}
          articleId={effectiveArticleId}
          projectId={projectId}
          mainAlreadyStaged={stagedFiles.some(f => f.role === FILE_ROLES.MAIN)}
          onFileUploaded={loadFiles}
          onFilesStaged={(picked) =>
            setStagedFiles(prev => [
              ...prev,
              ...picked.map((p, i) => ({
                id: `staged-${prev.length + i}-${p.file.name}`,
                file: p.file,
                role: p.role,
              })),
            ])
          }
        />
      )}

    </div>
  );
}
