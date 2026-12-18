import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {SettingsGroup, SettingsPage, SettingsRow, TagInput} from '@/components/settings';
import type {Project} from '@/types/project';
import {t} from '@/lib/copy';
import {ensureStringArray, type ProtocolMetadata} from './protocolMetadata';

interface ProtocolSearchesSectionProps {
    project: Project;
    meta: Required<ProtocolMetadata>;
    onChangeProject: (updates: Partial<Project>) => void;
    onChangeMeta: (updates: Partial<ProtocolMetadata>) => void;
    disabled?: boolean;
}

export function ProtocolSearchesSection({
    project,
    meta,
    onChangeProject,
    onChangeMeta,
    disabled = false,
}: ProtocolSearchesSectionProps) {
    const keywords = ensureStringArray(project.review_keywords);
    const databasesLabel = t('protocol', 'databasesLabel');
    const keywordsLabel = t('project', 'advancedCardKeywordsTitle');

    return (
        <SettingsPage intro={t('protocol', 'searchesIntro')}>
            <SettingsGroup>
                <SettingsRow label={databasesLabel} htmlFor="protocol-databases" align="start">
                    <TagInput
                        id="protocol-databases"
                        addLabel={t('common', 'addToLabel').replace('{{label}}', databasesLabel)}
                        items={meta.databases}
                        onAdd={(value) => onChangeMeta({databases: [...meta.databases, value]})}
                        onRemove={(index) => onChangeMeta({databases: meta.databases.filter((_, i) => i !== index)})}
                        placeholder={t('protocol', 'databasesPlaceholder')}
                        variant="badge"
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'searchDateFromLabel')} htmlFor="search_date_from">
                    <Input
                        id="search_date_from"
                        type="date"
                        variant="quiet"
                        value={meta.search_date_from}
                        onChange={(e) => onChangeMeta({search_date_from: e.target.value})}
                        disabled={disabled}
                        className="max-w-xs"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'searchDateToLabel')} htmlFor="search_date_to">
                    <Input
                        id="search_date_to"
                        type="date"
                        variant="quiet"
                        value={meta.search_date_to}
                        onChange={(e) => onChangeMeta({search_date_to: e.target.value})}
                        disabled={disabled}
                        className="max-w-xs"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'languageRestrictionsLabel')} htmlFor="language_restrictions">
                    <Input
                        id="language_restrictions"
                        variant="quiet"
                        value={meta.language_restrictions}
                        onChange={(e) => onChangeMeta({language_restrictions: e.target.value})}
                        placeholder={t('protocol', 'languageRestrictionsPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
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
                            onChange={(e) => onChangeProject({search_strategy: e.target.value})}
                            placeholder={t('project', 'reviewStrategyPlaceholder')}
                            rows={8}
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="font-mono resize-none"
                        />
                    )}
                </SettingsRow>
                <SettingsRow label={t('protocol', 'otherIdMethodsLabel')} htmlFor="other_id_methods" align="start">
                    <Textarea
                        id="other_id_methods"
                        variant="quiet"
                        value={meta.other_id_methods}
                        onChange={(e) => onChangeMeta({other_id_methods: e.target.value})}
                        placeholder={t('protocol', 'otherIdMethodsPlaceholder')}
                        rows={3}
                        disabled={disabled}
                        className="resize-none"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'unpublishedStudiesLabel')} htmlFor="unpublished_studies" align="start">
                    <Textarea
                        id="unpublished_studies"
                        variant="quiet"
                        value={meta.unpublished_studies}
                        onChange={(e) => onChangeMeta({unpublished_studies: e.target.value})}
                        placeholder={t('protocol', 'unpublishedStudiesPlaceholder')}
                        rows={2}
                        disabled={disabled}
                        className="resize-none"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'publishedSearchUrlLabel')} htmlFor="published_search_url">
                    <Input
                        id="published_search_url"
                        type="url"
                        variant="quiet"
                        value={meta.published_search_url}
                        onChange={(e) => onChangeMeta({published_search_url: e.target.value})}
                        placeholder={t('protocol', 'publishedSearchUrlPlaceholder')}
                        disabled={disabled}
                    />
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
                            onAdd={(value) => onChangeProject({review_keywords: [...keywords, value]})}
                            onRemove={(index) =>
                                onChangeProject({review_keywords: keywords.filter((_, i) => i !== index)})
                            }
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
