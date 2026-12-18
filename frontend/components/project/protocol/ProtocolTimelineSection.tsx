import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import {t} from '@/lib/copy';
import type {ProtocolMetadata, ReviewStageState, ReviewStatusValue} from './protocolMetadata';

interface ProtocolTimelineSectionProps {
    meta: Required<ProtocolMetadata>;
    onChangeMeta: (updates: Partial<ProtocolMetadata>) => void;
    disabled?: boolean;
}

const STAGES = [
    {key: 'pilot', label: 'stagePilot'},
    {key: 'searching', label: 'stageSearching'},
    {key: 'screening', label: 'stageScreening'},
    {key: 'extraction', label: 'stageExtraction'},
    {key: 'rob', label: 'stageRob'},
    {key: 'synthesis', label: 'stageSynthesis'},
] as const;

const STAGE_STATES: {value: ReviewStageState; label: 'stageNotStarted' | 'stageStarted' | 'stageCompleted'}[] = [
    {value: 'not_started', label: 'stageNotStarted'},
    {value: 'started', label: 'stageStarted'},
    {value: 'completed', label: 'stageCompleted'},
];

const STATUSES = [
    {value: 'ongoing', label: 'statusOngoing'},
    {value: 'completed_not_published', label: 'statusCompletedNotPublished'},
    {value: 'completed_published', label: 'statusCompletedPublished'},
    {value: 'completed_published_being_updated', label: 'statusCompletedUpdating'},
    {value: 'discontinued', label: 'statusDiscontinued'},
] as const;

export function ProtocolTimelineSection({meta, onChangeMeta, disabled = false}: ProtocolTimelineSectionProps) {
    return (
        <SettingsPage intro={t('protocol', 'timelineIntro')}>
            <SettingsGroup>
                <SettingsRow label={t('protocol', 'startDateLabel')} htmlFor="start_date">
                    <Input
                        id="start_date"
                        type="date"
                        variant="quiet"
                        value={meta.start_date}
                        onChange={(e) => onChangeMeta({start_date: e.target.value})}
                        disabled={disabled}
                        className="max-w-xs"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'completionDateLabel')} htmlFor="completion_date">
                    <Input
                        id="completion_date"
                        type="date"
                        variant="quiet"
                        value={meta.completion_date}
                        onChange={(e) => onChangeMeta({completion_date: e.target.value})}
                        disabled={disabled}
                        className="max-w-xs"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'reviewStatusLabel')} htmlFor="review_status">
                    <Select
                        value={meta.review_status || undefined}
                        disabled={disabled}
                        onValueChange={(value) => onChangeMeta({review_status: value as ReviewStatusValue})}
                    >
                        <SelectTrigger id="review_status" variant="quiet" className="max-w-md">
                            <SelectValue placeholder={t('protocol', 'statusPlaceholder')} />
                        </SelectTrigger>
                        <SelectContent>
                            {STATUSES.map((s) => (
                                <SelectItem key={s.value} value={s.value}>
                                    {t('protocol', s.label)}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </SettingsRow>
                <SettingsRow label={t('protocol', 'publicationPlansLabel')} htmlFor="publication_plans" align="start">
                    <Textarea
                        id="publication_plans"
                        variant="quiet"
                        value={meta.publication_plans}
                        onChange={(e) => onChangeMeta({publication_plans: e.target.value})}
                        placeholder={t('protocol', 'publicationPlansPlaceholder')}
                        rows={3}
                        disabled={disabled}
                        className="resize-none"
                    />
                </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title={t('protocol', 'stageGroupTitle')}>
                {STAGES.map((stage) => (
                    <SettingsRow key={stage.key} label={t('protocol', stage.label)} htmlFor={`stage_${stage.key}`}>
                        <Select
                            value={meta.review_stage?.[stage.key] ?? 'not_started'}
                            disabled={disabled}
                            onValueChange={(value) =>
                                onChangeMeta({
                                    review_stage: {
                                        ...meta.review_stage,
                                        [stage.key]: value as ReviewStageState,
                                    },
                                })
                            }
                        >
                            <SelectTrigger id={`stage_${stage.key}`} variant="quiet" className="max-w-xs">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {STAGE_STATES.map((opt) => (
                                    <SelectItem key={opt.value} value={opt.value}>
                                        {t('protocol', opt.label)}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </SettingsRow>
                ))}
            </SettingsGroup>
        </SettingsPage>
    );
}
