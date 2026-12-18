import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import {t} from '@/lib/copy';
import type {ProtocolMetadata} from './protocolMetadata';

interface ProtocolEligibilityExtrasProps {
    meta: Required<ProtocolMetadata>;
    onChangeMeta: (updates: Partial<ProtocolMetadata>) => void;
    disabled?: boolean;
}

export function ProtocolEligibilityExtras({meta, onChangeMeta, disabled = false}: ProtocolEligibilityExtrasProps) {
    return (
        <SettingsPage>
            <SettingsGroup title={t('protocol', 'eligibilityExtrasTitle')}>
                <SettingsRow
                    label={t('protocol', 'studyDateRestrictionsLabel')}
                    htmlFor="study_date_restrictions"
                    hint={t('protocol', 'notSentToAiHint')}
                >
                    {({describedBy}) => (
                        <Input
                            id="study_date_restrictions"
                            variant="quiet"
                            value={meta.study_date_restrictions}
                            onChange={(e) => onChangeMeta({study_date_restrictions: e.target.value})}
                            placeholder={t('protocol', 'studyDateRestrictionsPlaceholder')}
                            disabled={disabled}
                            aria-describedby={describedBy}
                        />
                    )}
                </SettingsRow>
                <SettingsRow
                    label={t('protocol', 'additionalOutcomesLabel')}
                    htmlFor="additional_outcomes"
                    hint={t('protocol', 'notSentToAiHint')}
                    align="start"
                >
                    {({describedBy}) => (
                        <Textarea
                            id="additional_outcomes"
                            variant="quiet"
                            value={meta.additional_outcomes}
                            onChange={(e) => onChangeMeta({additional_outcomes: e.target.value})}
                            placeholder={t('protocol', 'additionalOutcomesPlaceholder')}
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
