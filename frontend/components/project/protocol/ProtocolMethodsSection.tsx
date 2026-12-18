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
    {key: 'screening_plan', label: 'screeningPlanLabel', placeholder: 'screeningPlanPlaceholder', rows: 4},
    {key: 'data_extraction_plan', label: 'dataExtractionPlanLabel', placeholder: 'dataExtractionPlanPlaceholder', rows: 4},
    {key: 'rob_plan', label: 'robPlanLabel', placeholder: 'robPlanPlaceholder', rows: 3},
    {key: 'data_synthesis_strategy', label: 'dataSynthesisLabel', placeholder: 'dataSynthesisPlaceholder', rows: 5},
    {key: 'subgroups', label: 'subgroupsLabel', placeholder: 'subgroupsPlaceholder', rows: 3},
    {key: 'reporting_bias', label: 'reportingBiasLabel', placeholder: 'reportingBiasPlaceholder', rows: 3},
    {key: 'certainty', label: 'certaintyLabel', placeholder: 'certaintyPlaceholder', rows: 3},
] as const;

export function ProtocolMethodsSection({meta, onChangeMeta, disabled = false}: ProtocolMethodsSectionProps) {
    return (
        <SettingsPage intro={t('protocol', 'methodsIntro')}>
            <SettingsGroup>
                {FIELDS.map((field) => (
                    <SettingsRow key={field.key} label={t('protocol', field.label)} htmlFor={field.key} align="start">
                        <Textarea
                            id={field.key}
                            variant="quiet"
                            value={meta[field.key]}
                            onChange={(e) => onChangeMeta({[field.key]: e.target.value})}
                            placeholder={t('protocol', field.placeholder)}
                            rows={field.rows}
                            disabled={disabled}
                            className="resize-none"
                        />
                    </SettingsRow>
                ))}
            </SettingsGroup>
        </SettingsPage>
    );
}
