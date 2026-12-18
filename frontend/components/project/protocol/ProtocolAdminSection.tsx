import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import {t} from '@/lib/copy';
import type {ProtocolMetadata} from './protocolMetadata';

interface ProtocolAdminSectionProps {
    meta: Required<ProtocolMetadata>;
    onChangeMeta: (updates: Partial<ProtocolMetadata>) => void;
    disabled?: boolean;
}

export function ProtocolAdminSection({meta, onChangeMeta, disabled = false}: ProtocolAdminSectionProps) {
    return (
        <SettingsPage intro={t('protocol', 'adminIntro')}>
            <SettingsGroup>
                <SettingsRow label={t('protocol', 'teamNoteLabel')}>
                    <p className="text-[13px] text-muted-foreground py-1">{t('protocol', 'teamNoteBody')}</p>
                </SettingsRow>
                <SettingsRow label={t('protocol', 'namedContactLabel')} htmlFor="named_contact">
                    <Input
                        id="named_contact"
                        variant="quiet"
                        value={meta.named_contact}
                        onChange={(e) => onChangeMeta({named_contact: e.target.value})}
                        placeholder={t('protocol', 'namedContactPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'namedContactEmailLabel')} htmlFor="named_contact_email">
                    <Input
                        id="named_contact_email"
                        type="email"
                        variant="quiet"
                        value={meta.named_contact_email}
                        onChange={(e) => onChangeMeta({named_contact_email: e.target.value})}
                        placeholder={t('protocol', 'namedContactEmailPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'affiliationLabel')} htmlFor="organisational_affiliation">
                    <Input
                        id="organisational_affiliation"
                        variant="quiet"
                        value={meta.organisational_affiliation}
                        onChange={(e) => onChangeMeta({organisational_affiliation: e.target.value})}
                        placeholder={t('protocol', 'affiliationPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'countryLabel')} htmlFor="country">
                    <Input
                        id="country"
                        variant="quiet"
                        value={meta.country}
                        onChange={(e) => onChangeMeta({country: e.target.value})}
                        placeholder={t('protocol', 'countryPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'fundingLabel')} htmlFor="funding" align="start">
                    <Textarea
                        id="funding"
                        variant="quiet"
                        value={meta.funding}
                        onChange={(e) => onChangeMeta({funding: e.target.value})}
                        placeholder={t('protocol', 'fundingPlaceholder')}
                        rows={3}
                        disabled={disabled}
                        className="resize-none"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'conflictsLabel')} htmlFor="conflicts_of_interest" align="start">
                    <Textarea
                        id="conflicts_of_interest"
                        variant="quiet"
                        value={meta.conflicts_of_interest}
                        onChange={(e) => onChangeMeta({conflicts_of_interest: e.target.value})}
                        placeholder={t('protocol', 'conflictsPlaceholder')}
                        rows={3}
                        disabled={disabled}
                        className="resize-none"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'registrationIdLabel')} htmlFor="registration_id">
                    <Input
                        id="registration_id"
                        variant="quiet"
                        value={meta.registration_id}
                        onChange={(e) => onChangeMeta({registration_id: e.target.value})}
                        placeholder={t('protocol', 'registrationIdPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'publishedProtocolUrlLabel')} htmlFor="published_protocol_url">
                    <Input
                        id="published_protocol_url"
                        type="url"
                        variant="quiet"
                        value={meta.published_protocol_url}
                        onChange={(e) => onChangeMeta({published_protocol_url: e.target.value})}
                        placeholder={t('protocol', 'publishedProtocolUrlPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'otherRegLabel')} htmlFor="other_registration_details" align="start">
                    <Textarea
                        id="other_registration_details"
                        variant="quiet"
                        value={meta.other_registration_details}
                        onChange={(e) => onChangeMeta({other_registration_details: e.target.value})}
                        placeholder={t('protocol', 'otherRegPlaceholder')}
                        rows={2}
                        disabled={disabled}
                        className="resize-none"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'sameAuthorLabel')} htmlFor="same_author_existing_review" align="start">
                    <Textarea
                        id="same_author_existing_review"
                        variant="quiet"
                        value={meta.same_author_existing_review}
                        onChange={(e) => onChangeMeta({same_author_existing_review: e.target.value})}
                        placeholder={t('protocol', 'sameAuthorPlaceholder')}
                        rows={2}
                        disabled={disabled}
                        className="resize-none"
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'additionalInfoLabel')} htmlFor="additional_info" align="start">
                    <Textarea
                        id="additional_info"
                        variant="quiet"
                        value={meta.additional_info}
                        onChange={(e) => onChangeMeta({additional_info: e.target.value})}
                        placeholder={t('protocol', 'additionalInfoPlaceholder')}
                        rows={3}
                        disabled={disabled}
                        className="resize-none"
                    />
                </SettingsRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
