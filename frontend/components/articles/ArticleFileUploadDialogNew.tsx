/**
 * ArticleFileUploadDialogNew - Modern file upload modal
 *
 * Features:
 * - Intuitive drag & drop
 * - Multiple upload with role selection per file
 * - File preview with detailed info
 * - Robust validation
 * - Real-time progress tracking
 * - Modern responsive UI
 */

import {useEffect, useRef, useState} from "react";
import {useQueryClient} from "@tanstack/react-query";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle
} from "@/components/ui/dialog";
import {Button} from "@/components/ui/button";
import {ConfirmAction} from "@/components/patterns/ConfirmAction";
import {RefusedFiles} from "@/components/patterns/RefusedFiles";
import {IconButton} from "@/components/patterns/IconButton";
import {Label} from "@/components/ui/label";
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from "@/components/ui/select";
import {Alert, AlertDescription} from "@/components/ui/alert";
import {Badge} from "@/components/ui/badge";
import {Card, CardContent, CardHeader, CardTitle} from "@/components/ui/card";
import {Progress} from "@/components/ui/progress";
import {ScrollArea} from "@/components/ui/scroll-area";
import {toast} from "sonner";
import {AlertCircle, CheckCircle, Clock, FileCheck, FileText, Loader2, Plus, Upload, X} from "lucide-react";
import {useAuth} from "@/contexts/AuthContext";
import {FILE_ROLE_DESCRIPTIONS, FILE_ROLE_LABELS, FILE_ROLES, FILE_UPLOAD_CONFIG, type FileRole} from "@/lib/file-constants";
import {formatFileSize, generateStorageKey, validateFile} from "@/lib/file-validation";
import {t, tn} from "@/lib/copy";
import {sortPicked, type RefusedFile} from "@/lib/refusedFile";
import {articleKeys} from "@/lib/query-keys";
import {invalidateProjectArticles} from "@/lib/query-keys/articles";
import {invalidateScreening} from "@/lib/query-keys/screening";
import {fetchMainFileInfo, uploadArticleFile} from "@/services/articlesService";

interface FileWithRole {
  id: string;
  file: File;
  role: FileRole;
  preview?: string;
  status: 'pending' | 'uploading' | 'completed' | 'error';
  progress: number;
  error?: string;
  uploadedSize?: number;
  speed?: number;
}

/** One file's upload: not stored (message), or stored with the server's parse verdict. */
type UploadAttempt = {stored: false; message: string} | {stored: true; parseQueued: boolean};

interface ArticleFileUploadDialogNewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Absent while the article has no row yet. The dialog then STAGES: it hands
   * the chosen files back through `onFilesStaged` and uploads nothing, because
   * both the storage key and the registration call need an article id.
   */
  articleId?: string;
  projectId: string;
  onFileUploaded?: () => void;
  onFilesStaged?: (files: {file: File; role: FileRole}[]) => void;
  /**
   * True when the caller is already holding a staged MAIN. The dialog resets its
   * own list and unmounts every time it closes, so across two separate picks it
   * cannot see the earlier one — only the parent can.
   */
  mainAlreadyStaged?: boolean;
  /** Where the focus goes once it has closed; left out, to what opened it. */
  onCloseAutoFocus?: (event: Event) => void;
}

export function ArticleFileUploadDialogNew({
  open,
  onOpenChange,
  articleId,
  projectId,
  onFileUploaded,
  onFilesStaged,
  mainAlreadyStaged = false,
  onCloseAutoFocus,
}: ArticleFileUploadDialogNewProps) {
  const isStaging = articleId === undefined;
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [files, setFiles] = useState<FileWithRole[]>([]);
  const [isUploading, setIsUploading] = useState(false);
  const [asksToClose, setAsksToClose] = useState(false);
  /** Files being opened, to know what they are. */
  const [isReading, setIsReading] = useState(false);
  const [refused, setRefused] = useState<RefusedFile[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  // The caller closes it too, as soon as a file is stored: what was chosen goes either way.
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (!open) {
      setFiles([]);
      setRefused([]);
      setIsReading(false);
    }
  }
  /** Counts the picks: what is read after the dialog closed is dropped. */
  const picks = useRef(0);
  /** Closes it a while after everything was stored; never a later opening. */
  const closing = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (open) return;
    clearTimeout(closing.current);
    picks.current += 1;
  }, [open]);
  useEffect(() => () => clearTimeout(closing.current), []);
  const [hasMainFile, setHasMainFile] = useState(false);
  const [mainFileInfo, setMainFileInfo] = useState<{ filename: string } | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadStats, setUploadStats] = useState({
    total: 0,
    completed: 0,
    failed: 0,
    totalSize: 0,
    uploadedSize: 0
  });

    // Check if MAIN file already exists
  useEffect(() => {
    const checkMainFile = async () => {
      if (!open || !articleId) return;
      const result = await fetchMainFileInfo(articleId);
      if (!result.ok) return; // silent — best-effort check
      if (result.data) {
        setHasMainFile(true);
        setMainFileInfo({filename: result.data.filename || t('articles', 'fileWithoutName')});
      } else {
        setHasMainFile(false);
        setMainFileInfo(null);
      }
    };

    checkMainFile();
  }, [open, articleId]);

  // Drag & Drop handlers
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
  };

    // Update statistics
  const updateStats = () => {
    setFiles(currentFiles => {
      const stats = {
        total: currentFiles.length,
        completed: currentFiles.filter(f => f.status === 'completed').length,
        failed: currentFiles.filter(f => f.status === 'error').length,
        totalSize: currentFiles.reduce((sum, f) => sum + f.file.size, 0),
        uploadedSize: currentFiles.reduce((sum, f) => sum + (f.uploadedSize || 0), 0)
      };
      setUploadStats(stats);
      return currentFiles;
    });
  };

    // Add files: each is opened first, for a name says nothing of what a file is
  const addFiles = async (newFiles: File[]) => {
    picks.current += 1;
    const pick = picks.current;
    setIsReading(true);
    const {valid: validFiles, refused: notAdded} = await sortPicked(newFiles);
    if (pick !== picks.current) return;
    setIsReading(false);
    setRefused(notAdded);

    if (validFiles.length === 0) return;

    // A MAIN already claimed inside this batch counts too. Without that, every
    // file in a multi-file drop defaulted to MAIN — harmless while handleUpload
    // rejected the second one, but staging never reaches handleUpload, so the
    // duplicate would travel all the way to the backend.
    setFiles(prev => {
      let mainTaken =
        hasMainFile || mainAlreadyStaged || prev.some(f => f.role === FILE_ROLES.MAIN);
      const filesWithRoles: FileWithRole[] = validFiles.map((file, i) => {
        const role = mainTaken ? FILE_ROLES.SUPPLEMENT : FILE_ROLES.MAIN;
        mainTaken = true;
        return {
          id: `${Date.now()}-${i}-${Math.random().toString(36).substring(2, 9)}`,
          file,
          role,
          status: 'pending' as const,
          progress: 0
        };
      });
      return [...prev, ...filesWithRoles];
    });
    updateStats();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);

    const droppedFiles = Array.from(e.dataTransfer.files);
    if (!isReading) void addFiles(droppedFiles);
  };

    // Remove file
  const removeFile = (fileId: string) => {
    setFiles(prev => prev.filter(f => f.id !== fileId));
    updateStats();
  };

    // Update file role
  const updateFileRole = (fileId: string, role: FileRole) => {
    setFiles(prev => prev.map(f =>
      f.id === fileId ? { ...f, role } : f
    ));
  };

  // Upload one file
  /** Resolves to the failure message, or to what the server said once the file is stored. */
  const uploadFile = async (fileWithRole: FileWithRole): Promise<UploadAttempt> => {
    const { file, role } = fileWithRole;

    // Set status to uploading with initial progress
    setFiles(prev => prev.map(f =>
      f.id === fileWithRole.id
        ? { ...f, status: 'uploading' as const, progress: 0 }
        : f
    ));

    // Validate file
    const validation = validateFile(file);
    if (!validation.valid) {
      setFiles(prev => prev.map(f =>
        f.id === fileWithRole.id
          ? {...f, status: 'error' as const, error: validation.error || t('articles', 'invalidFile')}
          : f
      ));
      return {stored: false, message: validation.error || t('articles', 'invalidFile')};
    }

    // Update progress: validation done (5%)
    setFiles(prev => prev.map(f =>
      f.id === fileWithRole.id ? { ...f, progress: 5 } : f
    ));

    // Check if MAIN file already exists
    if (role === FILE_ROLES.MAIN && hasMainFile) {
      setFiles(prev => prev.map(f =>
        f.id === fileWithRole.id
          ? {...f, status: 'error' as const, error: t('articles', 'mainExistsError')}
          : f
      ));
      return {stored: false, message: t('articles', 'mainExistsError')};
    }

    if (articleId === undefined) return {stored: true, parseQueued: true}; // staging never reaches here
    const storageKey = generateStorageKey(projectId, articleId, file.name);

    // Update progress: preparation done (10%)
    setFiles(prev => prev.map(f =>
      f.id === fileWithRole.id ? { ...f, progress: 10 } : f
    ));

    const result = await uploadArticleFile({
      projectId,
      articleId,
      storageKey,
      file,
      role,
    });

    if (!result.ok) {
      setFiles(prev => prev.map(f =>
        f.id === fileWithRole.id
          ? {...f, status: 'error' as const, error: result.error.message || t('articles', 'errorUnknown')}
          : f
      ));
      return {stored: false, message: result.error.message || t('articles', 'errorUnknown')};
    }

    // Set status: completed (100%). A saved file whose parse could not be
    // scheduled is stored, not "ok": its row says so.
    const {parseQueued} = result.data;
    setFiles(prev => prev.map(f =>
      f.id === fileWithRole.id
        ? {
            ...f,
            status: 'completed',
            progress: 100,
            error: parseQueued ? undefined : t('articles', 'uploadParseNotQueuedNote'),
          }
        : f
    ));
    return {stored: true, parseQueued};
  };

  /**
   * Staging commit: publish the chosen files to the parent and close. Called
   * from the click handler, not from inside a setState updater — the parent
   * would otherwise be written to during render and double-published under
   * StrictMode.
   */
  const handleStage = () => {
    if (files.length === 0) {
      toast.error(t('articles', 'uploadSelectAtLeastOne'));
      return;
    }
    if (files.filter(f => f.role === FILE_ROLES.MAIN).length > 1) {
      toast.error(t('articles', 'uploadOnlyOneMain'));
      return;
    }
    onFilesStaged?.(files.map(({file, role}) => ({file, role})));
    setFiles([]);
    onOpenChange(false);
  };

  // Upload every selected file
  const handleUpload = async () => {
    if (!user) {
        toast.error(t('articles', 'authRequired'));
      return;
    }

    if (files.length === 0) {
        toast.error(t('articles', 'uploadSelectAtLeastOne'));
      return;
    }

    // Validate roles
    const mainFiles = files.filter(f => f.role === FILE_ROLES.MAIN);
    if (mainFiles.length > 1) {
        toast.error(t('articles', 'uploadOnlyOneMain'));
      return;
    }

    if (hasMainFile && mainFiles.length > 0) {
        toast.error(t('articles', 'mainExists'));
      return;
    }

    setIsUploading(true);
    setAsksToClose(false);

    // Set status to uploading with initial progress 0
    setFiles(prev => prev.map(f => ({
      ...f,
      status: 'uploading' as const,
      progress: 0
    })));

    // Wait a moment so state is updated and we get the latest files
    let filesToUpload: FileWithRole[] = [];
    await new Promise<void>(resolve => {
      setFiles(currentFiles => {
        filesToUpload = currentFiles.filter(f =>
          f.status === 'uploading' || f.status === 'pending' || f.status === 'error'
        ).map(f => ({ ...f }));
        resolve();
        return currentFiles;
      });
    });

    // Upload sequentially so a MAIN conflict surfaces before the rest. The
    // outcome is tallied here, not read back out of a `setFiles` updater:
    // StrictMode runs updaters twice, and a side effect in one fires twice.
    const failures: string[] = [];
    let completedFiles = 0;
    let unparsedFiles = 0;
    for (const fileWithRole of filesToUpload) {
      const attempt = await uploadFile(fileWithRole);
      if (!attempt.stored) {
        failures.push(attempt.message);
        continue;
      }
      completedFiles += 1;
      if (!attempt.parseQueued) unparsedFiles += 1;
    }
    const failedFiles = failures.length;

    if (failedFiles > 0 && completedFiles === 0) {
      toast.error(t('articles', 'uploadFilesError') + ': ' + (failures.join('; ') || t('articles', 'errorUnknown')));
    } else if (completedFiles > 0) {
      // The files landed, so `has_pdf` on the screening rows, the article's
      // files list and the Articles PDF badge are stale until they refetch.
      void invalidateScreening(queryClient, projectId);
      void invalidateProjectArticles(queryClient, projectId);
      if (articleId) void queryClient.invalidateQueries({queryKey: articleKeys.files(articleId)});
      if (failedFiles > 0) {
        toast.warning(t('articles', 'uploadPartialCount').replace('{{completed}}', String(completedFiles)).replace('{{failed}}', String(failedFiles)));
        onFileUploaded?.();
      } else if (unparsedFiles > 0) {
        // Saved, so the lists refresh; but not "ok": the dialog stays open on the
        // rows that say which file still needs its parse retried.
        toast.warning(tn('articles', unparsedFiles, 'uploadSavedParseNotQueuedOne', 'uploadSavedParseNotQueued'));
        onFileUploaded?.();
      } else {
        toast.success(tn('articles', completedFiles, 'uploadSuccessCountOne', 'uploadSuccessCount'));
        onFileUploaded?.();
        // Close after 2 seconds
        closing.current = setTimeout(close, 2000);
      }
    }

    setIsUploading(false);
  };

  // Close the dialog
  const close = () => {
    setFiles([]);
    setIsUploading(false);
    setIsDragOver(false);
    onOpenChange(false);
  };
  const handleClose = () => (isUploading ? setAsksToClose(true) : close());

    // File selection via input
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFiles = Array.from(e.target.files || []);
    void addFiles(selectedFiles);
    e.target.value = ''; // Reset input
  };

  // Status colour
  const getStatusColor = (status: string) => {
    switch (status) {
      case 'completed': return 'text-success';
      case 'error': return 'text-destructive';
      case 'uploading': return 'text-info';
      default: return 'text-muted-foreground';
    }
  };

    // Get icon for status
  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'completed': return <CheckCircle className="h-4 w-4" />;
      case 'error': return <AlertCircle className="h-4 w-4" />;
      case 'uploading': return <Loader2 className="h-4 w-4 animate-spin" />;
      default: return <Clock className="h-4 w-4" />;
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent size="lg" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
            <DialogTitle>{t('articles', 'addFilesToArticle')}</DialogTitle>
          <DialogDescription>
              {t('articles', 'uploadDragOrClickDesc')}
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          {!isUploading ? (
            <>
              {/* Notice: this article already has a MAIN file */}
              {hasMainFile && mainFileInfo && (
                <Alert className="mb-4">
                  <FileCheck className="h-4 w-4" />
                  <AlertDescription>
                      <strong>{t('articles', 'uploadMainFileExists')}</strong> {mainFileInfo.filename}
                    <br />
                    <span className="text-xs text-muted-foreground">
                      {t('articles', 'supplementalHint')}
                    </span>
                  </AlertDescription>
                </Alert>
              )}

              {/* Drop zone */}
              <Card 
                className={`mb-6 transition-colors ${
                  isDragOver ? 'border-primary bg-primary/5' : 'border-dashed'
                }`}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <CardContent className="p-4 sm:p-6 md:p-8 text-center">
                  <div className="space-y-3 sm:space-y-4">
                    <div className="mx-auto w-12 h-12 sm:w-16 sm:h-16 bg-muted rounded-full flex items-center justify-center">
                      <Upload className="h-6 w-6 sm:h-8 sm:w-8 text-muted-foreground" />
                    </div>
                    
                    <div>
                        <h3 className="text-base sm:text-lg font-semibold">{t('articles', 'uploadDragFilesHere')}</h3>
                      <p className="text-sm text-muted-foreground">
                          {t('articles', 'uploadOrClickToSelect')}
                      </p>
                    </div>

                    <div>
                      <input
                        ref={inputRef}
                        type="file"
                        multiple
                        accept={FILE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.join(',')}
                        aria-label={t('articles', 'uploadSelectFiles')}
                        onChange={handleFileSelect}
                        className="hidden"
                      />
                      <Button
                        size="sm"
                        className="sm:size-default"
                        disabled={isReading}
                        aria-busy={isReading || undefined}
                        onClick={() => inputRef.current?.click()}
                      >
                        {isReading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
                        {t('articles', 'uploadSelectFiles')}
                      </Button>
                    </div>

                    <div className="text-xs text-muted-foreground px-2">
                        {t('articles', 'uploadMaxPerFile').replace('{{n}}', String(FILE_UPLOAD_CONFIG.MAX_SIZE_MB))}
                      <br />
                      <span className="hidden sm:inline">
                        {t('articles', 'uploadFormats')} {FILE_UPLOAD_CONFIG.ALLOWED_EXTENSIONS.join(', ')}
                      </span>
                      <span className="sm:hidden">
                        {t('articles', 'uploadFormats')} {t('articles', 'uploadFormatsShort')}
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* Selected files */}
              {files.length > 0 && (
                <Card>
                  <CardHeader className="pb-3">
                      <CardTitle className="text-base sm:text-lg">{t('articles', 'uploadFilesSelected')}</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    <ScrollArea className="max-h-64 sm:max-h-96">
                      <div className="space-y-3 pr-4">
                        {files.map((fileWithRole) => (
                          <div
                            key={fileWithRole.id}
                            className="flex flex-col sm:flex-row items-start sm:items-center gap-3 sm:gap-4 p-3 border rounded-lg"
                          >
                            <div className="flex items-center gap-3 w-full sm:w-auto">
                              <div className="shrink-0">
                                {getStatusIcon(fileWithRole.status)}
                              </div>

                              <div className="flex-1 min-w-0">
                                <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 mb-1 sm:mb-0">
                                  <div className="flex items-center gap-2 min-w-0">
                                    <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                                    <span className="font-medium text-sm truncate">
                                      {fileWithRole.file.name}
                                    </span>
                                  </div>
                                  <Badge variant="outline" className="text-xs w-fit">
                                    {formatFileSize(fileWithRole.file.size)}
                                  </Badge>
                                </div>

                                <div className="flex flex-col sm:flex-row sm:items-center gap-2 mt-2 sm:mt-1">
                                  <Label className="text-xs text-muted-foreground whitespace-nowrap">
                                      {t('articles', 'uploadRoleLabel')}
                                  </Label>
                                  <Select
                                    value={fileWithRole.role}
                                    onValueChange={(value) => updateFileRole(fileWithRole.id, value as FileRole)}
                                    disabled={isUploading}
                                  >
                                    <SelectTrigger className="w-full sm:w-48 h-8 text-xs">
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {Object.entries(FILE_ROLE_LABELS).map(([value, label]) => {
                                        const isMainDisabled =
                                          value === FILE_ROLES.MAIN && (hasMainFile || mainAlreadyStaged);
                                        return (
                                          <SelectItem 
                                            key={value} 
                                            value={value}
                                            disabled={isMainDisabled}
                                            className="text-xs"
                                          >
                                            <div>
                                              <div className="font-medium">
                                                {label}
                                                  {isMainDisabled && ` ${t('articles', 'alreadyExists')}`}
                                              </div>
                                              <div className="text-xs text-muted-foreground">
                                                {FILE_ROLE_DESCRIPTIONS[value as keyof typeof FILE_ROLE_DESCRIPTIONS]}
                                              </div>
                                            </div>
                                          </SelectItem>
                                        );
                                      })}
                                    </SelectContent>
                                  </Select>
                                </div>

                                {fileWithRole.error && (
                                  <div className="mt-1 text-xs text-destructive break-words">
                                    {fileWithRole.error}
                                  </div>
                                )}
                              </div>

                              <div className="shrink-0 sm:ml-auto">
                                <IconButton
                                  label={t('extraction', 'removeFileAria')}
                                  onClick={() => removeFile(fileWithRole.id)}
                                  disabled={isUploading}
                                  icon={<X />}
                                />
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </ScrollArea>

                      {/* Statistics */}
                    <div className="mt-4 pt-4 border-t">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 text-center text-xs sm:text-sm">
                        <div>
                          <div className="font-semibold">{uploadStats.total}</div>
                            <div className="text-muted-foreground">{t('articles', 'uploadTotal')}</div>
                        </div>
                        <div>
                          <div className="font-semibold text-success">{uploadStats.completed}</div>
                            <div className="text-muted-foreground">{t('articles', 'uploadReady')}</div>
                        </div>
                        <div>
                          <div className="font-semibold text-info">{uploadStats.total - uploadStats.completed - uploadStats.failed}</div>
                            <div className="text-muted-foreground">{t('articles', 'uploadPending')}</div>
                        </div>
                        <div>
                          <div className="font-semibold text-destructive">{uploadStats.failed}</div>
                            <div className="text-muted-foreground">{t('articles', 'errors')}</div>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          ) : (
            /* Progress while uploading */
            <Card>
              <CardHeader className="pb-3">
                  <CardTitle className="text-base sm:text-lg">{t('articles', 'uploadUploadingFiles')}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {files.map((fileWithRole) => (
                    <div key={fileWithRole.id} className="space-y-2">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-2">
                        <span className="text-sm font-medium truncate">{fileWithRole.file.name}</span>
                        <span className={`text-sm whitespace-nowrap ${getStatusColor(fileWithRole.status)}`}>
                          {fileWithRole.status === 'uploading' ? t('articles', 'uploadUploading') :
                              fileWithRole.status === 'completed' ? t('articles', 'statusCompleted') :
                                  fileWithRole.status === 'error' ? t('articles', 'statusError') : t('articles', 'statusPending')}
                        </span>
                      </div>
                      
                      {(fileWithRole.status === 'uploading' || fileWithRole.status === 'pending') && (
                        <Progress value={fileWithRole.progress || 0} className="h-2" />
                      )}
                      
                      {fileWithRole.error && (
                        <div className="text-sm text-destructive break-words">
                          {fileWithRole.error}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </DialogBody>

        <RefusedFiles files={refused} />

        <DialogFooter className="items-stretch sm:items-center sm:justify-between">
          {!isUploading ? (
            <>
              <div className="text-xs sm:text-sm text-muted-foreground text-center sm:text-left">
                {files.length > 0 && (
                  <span>
                    {tn('articles', files.length, 'uploadSelectedCountOne', 'uploadSelectedCount')}
                  </span>
                )}
              </div>

              <div className="flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleClose}
                  disabled={isUploading}
                  className="w-full sm:w-auto"
                >
                    {t('common', 'cancel')}
                </Button>
                <Button
                  size="sm"
                  onClick={isStaging ? handleStage : handleUpload}
                  disabled={files.length === 0 || isUploading || !user}
                  className="w-full sm:w-auto"
                >
                  {isUploading ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      {t('articles', 'uploadUploading')}
                    </>
                  ) : (
                    <>
                      <Upload className="mr-2 h-4 w-4" />
                      {isStaging
                        ? t('articles', 'attachToArticle')
                        : tn('articles', files.length, 'uploadSendCountOne', 'uploadSendCount')}
                    </>
                  )}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="text-xs sm:text-sm text-muted-foreground text-center sm:text-left">
                  {t('articles', 'uploadProgressCount')
                      .replace('{{completed}}', String(uploadStats.completed))
                      .replace('{{total}}', String(uploadStats.total))}
              </div>

              <Button
                size="sm"
                onClick={handleClose}
                disabled={isUploading}
                variant={isUploading ? "outline" : "default"}
                className="w-full sm:w-auto"
              >
                {isUploading ? t('articles', 'uploadPleaseWait') : t('articles', 'uploadDone')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
      <ConfirmAction
        // Answered by itself once the last file is there.
        open={asksToClose && isUploading}
        onOpenChange={setAsksToClose}
        title={t('articles', 'uploadCloseTitle')}
        about={t('articles', 'uploadCloseAbout')}
        confirmLabel={t('common', 'close')}
        cancelLabel={t('articles', 'keepOpen')}
        confirmVariant="default"
        onConfirm={close}
      />
    </Dialog>
  );
}
