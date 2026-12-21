import {Textarea} from '@/components/ui/textarea';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import {t} from '@/lib/copy';
import type {ProtocolMetadata} from './protocolMetadata';

interface ProtocolMethodsSectionProps {
    meta: Required<ProtocolMetadata>;
    onChangeMeta: (updates: Partial<ProtocolMetadata>) => void;
    disabled?: boolean;
}

const FIELDS = [
    {key: 'screening_plan', label: 'screeningPlanLabel', placeholder: 'screeningPlanPlaceholder', minH: 'min-h-[6.5rem]'},
    {key: 'data_extraction_plan', label: 'dataExtractionPlanLabel', placeholder: 'dataExtractionPlanPlaceholder', minH: 'min-h-[6.5rem]'},
    {key: 'rob_plan', label: 'robPlanLabel', placeholder: 'robPlanPlaceholder', minH: null},
    {key: 'data_synthesis_strategy', label: 'dataSynthesisLabel', placeholder: 'dataSynthesisPlaceholder', minH: 'min-h-[8rem]'},
    {key: 'subgroups', label: 'subgroupsLabel', placeholder: 'subgroupsPlaceholder', minH: null},
    {key: 'reporting_bias', label: 'reportingBiasLabel', placeholder: 'reportingBiasPlaceholder', minH: null},
    {key: 'certainty', label: 'certaintyLabel', placeholder: 'certaintyPlaceholder', minH: null},
] as const;

export function ProtocolMethodsSection({meta, onChangeMeta, disabled = false}: ProtocolMethodsSectionProps) {
    return (
        <SettingsPage intro={t('protocol', 'methodsIntro')}>
            <SettingsGroup>
                {FIELDS.map((field) => (
                    <SettingsRow key={field.key} label={t('protocol', field.label)} htmlFor={field.key} align="start">
                        <Textarea
                            id={field.key}
                            size="sm"
                            value={meta[field.key]}
                            onChange={(e) => onChangeMeta({[field.key]: e.target.value})}
                            placeholder={t('protocol', field.placeholder)}
                            className={field.minH ?? undefined}
                            disabled={disabled}
                        />
                    </SettingsRow>
                ))}
            </SettingsGroup>
        </SettingsPage>
    );
}
