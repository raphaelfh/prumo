import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {Switch} from '@/components/ui/switch';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Badge} from '@/components/ui/badge';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import {REVIEW_TYPES, type Project, type ReviewType} from '@/types/project';
import {t} from '@/lib/copy';
import type {ProtocolMetadata} from './protocolMetadata';

interface ProtocolOverviewSectionProps {
    project: Project;
    meta: Required<ProtocolMetadata>;
    onChangeProject: (updates: Partial<Project>) => void;
    onChangeMeta: (updates: Partial<ProtocolMetadata>) => void;
    disabled?: boolean;
}

export function ProtocolOverviewSection({
    project,
    meta,
    onChangeProject,
    onChangeMeta,
    disabled = false,
}: ProtocolOverviewSectionProps) {
    const currentReviewType = (project.review_type || 'interventional') as ReviewType;

    return (
        <SettingsPage intro={t('protocol', 'overviewIntro')}>
            <SettingsGroup>
                <SettingsRow
                    label={t('project', 'basicReviewTypeLabel')}
                    htmlFor="review_type"
                    required
                    hint={REVIEW_TYPES[currentReviewType].description}
                >
                    {({describedBy}) => (
                        <Select
                            value={currentReviewType}
                            disabled={disabled}
                            onValueChange={(value: ReviewType) => onChangeProject({review_type: value})}
                        >
                            <SelectTrigger
                                id="review_type"
                                variant="quiet"
                                aria-describedby={describedBy}
                                aria-required="true"
                                className="max-w-md"
                            >
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                {(Object.keys(REVIEW_TYPES) as ReviewType[]).map((type) => (
                                    <SelectItem key={type} value={type}>
                                        <div className="flex items-center gap-2">
                                            <span>{REVIEW_TYPES[type].label}</span>
                                            {REVIEW_TYPES[type].badge && (
                                                <Badge variant="secondary" className="text-[11px]">
                                                    {REVIEW_TYPES[type].badge}
                                                </Badge>
                                            )}
                                        </div>
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('project', 'reviewTitleLabel')}
                    htmlFor="review_title"
                    hint={t('project', 'reviewTitleHint')}
                >
                    {({describedBy}) => (
                        <Input
                            id="review_title"
                            variant="quiet"
                            value={project.review_title ?? ''}
                            onChange={(e) => onChangeProject({review_title: e.target.value})}
                            placeholder={t('project', 'reviewTitlePlaceholder')}
                            disabled={disabled}
                            aria-describedby={describedBy}
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('protocol', 'originalTitleLabel')}
                    htmlFor="original_language_title"
                    hint={t('protocol', 'notSentToAiHint')}
                >
                    {({describedBy}) => (
                        <Input
                            id="original_language_title"
                            variant="quiet"
                            value={meta.original_language_title}
                            onChange={(e) => onChangeMeta({original_language_title: e.target.value})}
                            placeholder={t('protocol', 'originalTitlePlaceholder')}
                            disabled={disabled}
                            aria-describedby={describedBy}
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('protocol', 'livingReviewLabel')}
                    htmlFor="is_living_review"
                    hint={t('protocol', 'livingReviewHint')}
                >
                    {({describedBy}) => (
                        <Switch
                            id="is_living_review"
                            checked={Boolean(meta.is_living_review)}
                            disabled={disabled}
                            onCheckedChange={(checked) => onChangeMeta({is_living_review: checked})}
                            aria-describedby={describedBy}
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('project', 'reviewConditionStudiedLabel')}
                    htmlFor="condition_studied"
                    hint={t('project', 'reviewConditionStudiedHint')}
                >
                    {({describedBy}) => (
                        <Input
                            id="condition_studied"
                            variant="quiet"
                            value={project.condition_studied ?? ''}
                            onChange={(e) => onChangeProject({condition_studied: e.target.value})}
                            placeholder={t('project', 'reviewConditionStudiedPlaceholder')}
                            disabled={disabled}
                            aria-describedby={describedBy}
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('protocol', 'reviewQuestionLabel')}
                    htmlFor="protocol_review_question"
                    hint={t('protocol', 'reviewQuestionHint')}
                    align="start"
                >
                    {({describedBy}) => (
                        <Textarea
                            id="protocol_review_question"
                            variant="quiet"
                            value={meta.review_question}
                            onChange={(e) => onChangeMeta({review_question: e.target.value})}
                            placeholder={t('protocol', 'reviewQuestionPlaceholder')}
                            rows={3}
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="resize-none"
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('project', 'reviewRationaleLabel')}
                    htmlFor="review_rationale"
                    hint={t('project', 'reviewRationaleHint')}
                    align="start"
                >
                    {({describedBy}) => (
                        <Textarea
                            id="review_rationale"
                            variant="quiet"
                            value={project.review_rationale ?? ''}
                            onChange={(e) => onChangeProject({review_rationale: e.target.value})}
                            placeholder={t('project', 'reviewRationalePlaceholder')}
                            rows={5}
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="resize-none"
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('project', 'reviewContextLabel')}
                    htmlFor="review_context"
                    hint={t('project', 'reviewContextHint')}
                    align="start"
                >
                    {({describedBy}) => (
                        <Textarea
                            id="review_context"
                            variant="quiet"
                            value={project.review_context ?? ''}
                            onChange={(e) => onChangeProject({review_context: e.target.value})}
                            placeholder={t('project', 'reviewContextPlaceholder')}
                            rows={3}
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="resize-none"
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('protocol', 'checkSimilarLabel')}
                    htmlFor="check_similar"
                    hint={t('protocol', 'checkSimilarHint')}
                    align="start"
                >
                    {({describedBy}) => (
                        <Textarea
                            id="check_similar"
                            variant="quiet"
                            value={meta.check_similar}
                            onChange={(e) => onChangeMeta({check_similar: e.target.value})}
                            placeholder={t('protocol', 'checkSimilarPlaceholder')}
                            rows={3}
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="resize-none"
                        />
                    )}
                </SettingsRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
