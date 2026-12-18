/**
 * Review details section — review type, prose fields (title, condition,
 * context, rationale), search strategy, and review keywords.
 * Mounted under Project → Protocol → Review details.
 */

import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Badge} from '@/components/ui/badge';
import {SettingsGroup, SettingsPage, SettingsRow, TagInput} from '@/components/settings';
import type {Project, ReviewType} from '@/types/project';
import {REVIEW_TYPES} from '@/types/project';
import type {Json} from '@/integrations/supabase/types';
import {t} from '@/lib/copy';

type ProjectShape = Pick<
    Project,
    | 'review_title'
    | 'condition_studied'
    | 'review_rationale'
    | 'search_strategy'
    | 'review_context'
    | 'review_type'
> & {
    review_keywords?: Json;
};

interface ReviewDetailsSectionProps {
    project: ProjectShape;
    onChange: (updates: Partial<ProjectShape>) => void;
    disabled?: boolean;
}

function ensureStringArray(v: unknown): string[] {
    if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v as string[];
    return [];
}

export function ReviewDetailsSection({project, onChange, disabled = false}: ReviewDetailsSectionProps) {
    const currentReviewType = (project.review_type || 'interventional') as ReviewType;
    const keywords = ensureStringArray(project.review_keywords);
    const keywordsLabel = t('project', 'advancedCardKeywordsTitle');

    return (
        <SettingsPage>
            <SettingsGroup title={t('project', 'reviewCardGeneralTitle')}>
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
                            onValueChange={(value: ReviewType) => onChange({review_type: value})}
                        >
                            <SelectTrigger
                                id="review_type"
                                variant="quiet"
                                aria-describedby={describedBy}
                                aria-required="true"
                                className="max-w-md"
                            >
                                <SelectValue/>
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
                            onChange={(e) => onChange({review_title: e.target.value})}
                            placeholder={t('project', 'reviewTitlePlaceholder')}
                            disabled={disabled}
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
                            onChange={(e) => onChange({condition_studied: e.target.value})}
                            placeholder={t('project', 'reviewConditionStudiedPlaceholder')}
                            disabled={disabled}
                            aria-describedby={describedBy}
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
                            onChange={(e) => onChange({review_context: e.target.value})}
                            placeholder={t('project', 'reviewContextPlaceholder')}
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
                            onChange={(e) => onChange({review_rationale: e.target.value})}
                            placeholder={t('project', 'reviewRationalePlaceholder')}
                            rows={5}
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="resize-none"
                        />
                    )}
                </SettingsRow>
            </SettingsGroup>

            <SettingsGroup title={t('project', 'reviewCardSearchTitle')}>
                <SettingsRow
                    label={t('project', 'reviewStrategyLabel')}
                    htmlFor="search_strategy"
                    hint={t('project', 'reviewStrategyHint')}
                    align="start"
                >
                    {({describedBy}) => (
                        <Textarea
                            id="search_strategy"
                            variant="quiet"
                            value={project.search_strategy ?? ''}
                            onChange={(e) => onChange({search_strategy: e.target.value})}
                            placeholder={t('project', 'reviewStrategyPlaceholder')}
                            rows={8}
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="font-mono resize-none"
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={keywordsLabel}
                    htmlFor="protocol-keywords"
                    hint={t('project', 'advancedCardKeywordsDesc')}
                    align="start"
                >
                    {({describedBy}) => (
                        <TagInput
                            id="protocol-keywords"
                            aria-describedby={describedBy}
                            addLabel={t('common', 'addToLabel').replace('{{label}}', keywordsLabel)}
                            items={keywords}
                            onAdd={(value) => onChange({review_keywords: [...keywords, value]})}
                            onRemove={(index) => onChange({review_keywords: keywords.filter((_, i) => i !== index)})}
                            placeholder={t('project', 'advancedKeywordsPlaceholder')}
                            variant="badge"
                            disabled={disabled}
                        />
                    )}
                </SettingsRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
