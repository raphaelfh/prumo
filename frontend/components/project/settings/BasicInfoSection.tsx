/**
 * Basic project info section — name and description — as one
 * untitled group of label/value rows (spec 2026-09-13 §4.3).
 * `review_type` lives in Protocol → Review details, where it drives PICOTS slot labels.
 */

import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import type {Project} from '@/types/project';
import {t} from '@/lib/copy';

interface BasicInfoSectionProps {
    project: Pick<Project, 'name' | 'description'>;
    onChange: (updates: Partial<Pick<Project, 'name' | 'description'>>) => void;
    disabled?: boolean;
}

export function BasicInfoSection({project, onChange, disabled = false}: BasicInfoSectionProps) {
    return (
        <SettingsPage>
            <SettingsGroup>
                <SettingsRow
                    label={t('project', 'basicProjectNameLabel')}
                    htmlFor="name"
                    required
                    hint={t('project', 'basicProjectNameHint')}
                >
                    {({describedBy}) => (
                        <Input
                            id="name"
                            size="sm"
                            value={project.name}
                            onChange={(e) => onChange({name: e.target.value})}
                            placeholder={t('project', 'basicProjectNamePlaceholder')}
                            required
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="max-w-2xl"
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('project', 'basicDescriptionLabel')}
                    htmlFor="description"
                    hint={t('project', 'basicDescriptionHint')}
                    align="start"
                >
                    {({describedBy}) => (
                        <Textarea
                            id="description"
                            size="sm"
                            value={project.description ?? ''}
                            onChange={(e) => onChange({description: e.target.value})}
                            placeholder={t('project', 'basicDescriptionPlaceholder')}
                            disabled={disabled}
                            aria-describedby={describedBy}
                            className="min-h-[6.5rem]"
                        />
                    )}
                </SettingsRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
