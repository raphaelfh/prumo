/**
 * Add a template — the global catalogue (clone), a file import
 * (prumo-template@1), and the project's own templates (switch / delete).
 * Hosted by TemplateConfigEditor and ExtractionInterface. Every path that
 * changes the ACTIVE template reports it through one callback,
 * `onActiveTemplateChanged(id)`, so the host can re-point its state.
 *
 * One tab renders at a time and each pane owns its own primary action, so
 * the two competing submit buttons the stacked layout used to show cannot
 * both be on screen. The footer holds only Close.
 */

import {useState} from 'react';
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogError,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import {Button} from '@/components/ui/button';
import {Badge} from '@/components/ui/badge';
import {Card, CardContent, CardDescription, CardHeader, CardTitle} from '@/components/ui/card';
import {RadioGroup, RadioGroupItem} from '@/components/ui/radio-group';
import {Label} from '@/components/ui/label';
import {Alert, AlertDescription} from '@/components/ui/alert';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {AlertTriangle, CheckCircle2, FileText, Import, Layers, Loader2} from 'lucide-react';
import {useGlobalTemplateCatalogue, useInvalidateProjectTemplates} from '@/hooks/hitl/useProjectTemplates';
import {useReviewType} from '@/hooks/protocol/useReviewType';
import {importGlobalTemplate} from '@/services/templateImportService';

import {ImportTemplateFilePane} from './ImportTemplateFilePane';
import {ImportTemplateJsonGuidance} from './ImportTemplateJsonGuidance';
import {ImportTemplateProblem, type TemplateProblem} from './ImportTemplateProblem';
import {ProjectTemplatesList} from './ProjectTemplatesList';
import {toast} from 'sonner';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

// =================== INTERFACES ===================

interface ImportTemplateDialogProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Fired after a catalogue import, a file import, or a Switch — the
   * active template is now `templateId`. */
  onActiveTemplateChanged: (templateId: string) => void;
}

// =================== COMPONENT ===================

export function ImportTemplateDialog({
  projectId,
  open,
  onOpenChange,
  onActiveTemplateChanged,
}: ImportTemplateDialogProps) {
  const catalogue = useGlobalTemplateCatalogue('extraction', {enabled: open});
  const templates = catalogue.data ?? [];
  const loadingTemplates = catalogue.isPending;
  const reviewType = useReviewType(projectId);
  const invalidateProjectTemplates = useInvalidateProjectTemplates();
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  /** Why the last try added nothing, kept beside the footer: each pane scrolls. */
  const [problem, setProblem] = useState<TemplateProblem | null>(null);

  const selectedTemplate = templates.find(t => t.id === selectedTemplateId);

  const handleImport = async () => {
    if (!selectedTemplate) {
        toast.error(t('templateConfig', 'importErrorSelect'));
      return;
    }

    setImporting(true);
    setProblem(null);

    console.warn('[ImportTemplateDialog] import:', selectedTemplate.name);

    const result = await importGlobalTemplate(projectId, selectedTemplate.id);

    setImporting(false);

    if (!result.ok) {
      console.error('[ImportTemplateDialog] import failed', result.error);
      setProblem({heading: 'importErrorImport', lines: [result.error.message], hidden: 0});
      return;
    }
    toast.success(
        `${t('templateConfig', 'importSuccess')}: "${selectedTemplate.name}". ${result.data.entityTypesAdded} ${t('templateConfig', 'importSections')}, ${result.data.fieldsAdded} ${t('templateConfig', 'importFields')}.`
    );
    await closeAfterImport(result.data.templateId);
  };

  /** Every path that changed the active template ends the same way: close,
   * then hand the host the id to select. */
  const closeWith = (templateId: string) => {
    onOpenChange(false);
    onActiveTemplateChanged(templateId);
  };

  /**
   * The two import panes go straight to a typed service, so nothing has
   * refreshed the shared project-template query yet — do it before the host
   * re-points, or it lands on a row it cannot see. Switch needs no such wait:
   * its mutation awaits its own invalidation before calling back.
   */
  const closeAfterImport = async (templateId: string) => {
    onOpenChange(false);
    await invalidateProjectTemplates();
    onActiveTemplateChanged(templateId);
  };

  const handleClose = () => {
    if (!importing) {
      setSelectedTemplateId(null);
      setProblem(null);
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      {/* One fixed height for every pane: the panes differ a lot in length
          (a two-row list vs. the whole catalogue), and letting the dialog
          size to its content made it jump on every tab switch. The shell
          stays put and the active pane scrolls inside it. */}
      <DialogContent size="lg" data-testid="import-template-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Import className="h-5 w-5" />
              {t('templateConfig', 'importTitle')}
          </DialogTitle>
          <DialogDescription>
              {t('templateConfig', 'importDesc')}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="flex flex-col overflow-hidden">
        <Tabs
          defaultValue="catalogue"
          onValueChange={() => setProblem(null)}
          className="flex min-h-0 w-full flex-auto flex-col"
        >
          <TabsList className="shrink-0 self-start">
            <TabsTrigger value="catalogue" data-testid="import-template-tab-catalogue">
              {t('templateConfig', 'importTabCatalogue')}
            </TabsTrigger>
            <TabsTrigger value="file" data-testid="import-template-tab-file">
              {t('templateConfig', 'importTabFile')}
            </TabsTrigger>
            <TabsTrigger value="project" data-testid="import-template-tab-project">
              {t('templateConfig', 'importTabProject')}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="catalogue" className="mt-3 min-h-0 flex-auto space-y-2 overflow-y-auto pr-1">
            {loadingTemplates ? (
              <div className="flex min-h-[50dvh] items-center justify-center p-8">
                <Loader2 className="h-6 w-6 animate-spin mr-2" />
                  <span>{t('templateConfig', 'importLoadingTemplates')}</span>
              </div>
            ) : templates.length === 0 ? (
              <Alert>
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>
                    {t('templateConfig', 'importNoTemplates')}
                </AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-4">
                {reviewType && reviewType !== 'predictive_model' && (
                  <p className="text-[13px] text-foreground">{t('extraction', 'formNoneFits')}</p>
                )}
                {/* The catalogue, one card per template */}
                <RadioGroup value={selectedTemplateId || ''} onValueChange={setSelectedTemplateId}>
                  <div className="space-y-1.5">
                    {templates.map((template) => {
                      const isSelected = selectedTemplateId === template.id;
                      return (
                        <Card
                          key={template.id}
                          className={cn(
                            'group relative border border-border/60 bg-card transition-colors duration-75',
                            'hover:bg-muted/50',
                            'focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2',
                            isSelected && 'border-primary/60 bg-muted/30 ring-1 ring-primary/30',
                          )}
                        >
                          <label htmlFor={template.id} aria-hidden="true" className="absolute inset-0 rounded-[inherit]" />
                          <CardHeader className="p-3 pb-2">
                            <div className="flex items-start justify-between">
                              <div className="flex items-center gap-3">
                                <RadioGroupItem value={template.id} id={template.id} className="relative z-10" />
                                <div>
                                  <CardTitle className="text-[13px] text-foreground">
                                    <Label htmlFor={template.id} className="relative z-10">
                                      {template.name}
                                    </Label>
                                  </CardTitle>
                                  <CardDescription className="mt-0.5 line-clamp-3 text-xs text-muted-foreground">
                                    {template.description}
                                  </CardDescription>
                                </div>
                              </div>
                              <Badge variant="outline" className="ml-2">
                                {template.framework}
                              </Badge>
                            </div>
                          </CardHeader>
                          <CardContent className="px-3 pb-3 pt-0">
                            <div className="flex items-center gap-4 text-xs text-muted-foreground">
                              <div className="flex items-center gap-1.5">
                                <Layers className="h-3.5 w-3.5" strokeWidth={1.5} />
                                  <span>{template.entity_types_count} {t('templateConfig', 'importSections')}</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <FileText className="h-3.5 w-3.5" strokeWidth={1.5} />
                                <span>v{template.version}</span>
                              </div>
                            </div>
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                </RadioGroup>

                {/* What importing the selected template would add */}
                {selectedTemplate && (
                  <Alert role="status">
                    <CheckCircle2 className="h-4 w-4" />
                    <AlertDescription>
                        <div className="font-medium mb-1">{t('templateConfig', 'importTemplateSelected')}</div>
                      <div className="text-sm">
                          <strong>{selectedTemplate.name}</strong> — {selectedTemplate.entity_types_count} {t('templateConfig', 'importSections')}. {t('templateConfig', 'importTemplateSelectedDetail')}
                      </div>
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            )}
            {/* Each pane owns its primary action, so only one submit is
                ever on screen. */}
            <div className="flex justify-end">
              <Button
                size="sm"
                type="button"
                data-testid="import-template-submit"
                onClick={handleImport}
                disabled={!selectedTemplateId || importing || loadingTemplates}
              >
                {importing ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin mr-2" />
                    {t('templateConfig', 'importImporting')}
                  </>
                ) : (
                  <>
                    <Import className="h-4 w-4 mr-2" />
                    {t('templateConfig', 'importImportButton')}
                  </>
                )}
              </Button>
            </div>
          </TabsContent>

          <TabsContent value="file" className="mt-3 min-h-0 flex-auto space-y-3 overflow-y-auto pr-1">
            <ImportTemplateJsonGuidance />
            <ImportTemplateFilePane projectId={projectId} onImported={closeAfterImport} onProblem={setProblem} />
          </TabsContent>

          <TabsContent value="project" className="mt-3 min-h-0 flex-auto overflow-y-auto pr-1">
            <ProjectTemplatesList projectId={projectId} onSwitched={closeWith} />
          </TabsContent>
        </Tabs>
        </DialogBody>

        {problem && (
          <DialogError>
            <ImportTemplateProblem problem={problem} />
          </DialogError>
        )}

        <DialogFooter>
          <Button
            size="sm"
            type="button"
            variant="outline"
            data-testid="import-template-close"
            onClick={handleClose}
            disabled={importing}
          >
            {t('common', 'close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
