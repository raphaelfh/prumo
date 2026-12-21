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
                        size="sm"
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
                        size="sm"
                        value={meta.named_contact_email}
                        onChange={(e) => onChangeMeta({named_contact_email: e.target.value})}
                        placeholder={t('protocol', 'namedContactEmailPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'affiliationLabel')} htmlFor="organisational_affiliation">
                    <Input
                        id="organisational_affiliation"
                        size="sm"
                        value={meta.organisational_affiliation}
                        onChange={(e) => onChangeMeta({organisational_affiliation: e.target.value})}
                        placeholder={t('protocol', 'affiliationPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'countryLabel')} htmlFor="country">
                    <Input
                        id="country"
                        size="sm"
                        value={meta.country}
                        onChange={(e) => onChangeMeta({country: e.target.value})}
                        placeholder={t('protocol', 'countryPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'fundingLabel')} htmlFor="funding">
                    <Textarea
                        id="funding"
                        className="min-h-[6.5rem]"
                        size="sm"
                        value={meta.funding}
                        onChange={(e) => onChangeMeta({funding: e.target.value})}
                        placeholder={t('protocol', 'fundingPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'conflictsLabel')} htmlFor="conflicts_of_interest">
                    <Textarea
                        id="conflicts_of_interest"
                        className="min-h-[6.5rem]"
                        size="sm"
                        value={meta.conflicts_of_interest}
                        onChange={(e) => onChangeMeta({conflicts_of_interest: e.target.value})}
                        placeholder={t('protocol', 'conflictsPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'registrationIdLabel')} htmlFor="registration_id">
                    <Input
                        id="registration_id"
                        size="sm"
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
                        size="sm"
                        value={meta.published_protocol_url}
                        onChange={(e) => onChangeMeta({published_protocol_url: e.target.value})}
                        placeholder={t('protocol', 'publishedProtocolUrlPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'otherRegLabel')} htmlFor="other_registration_details">
                    <Textarea
                        id="other_registration_details"
                        size="sm"
                        value={meta.other_registration_details}
                        onChange={(e) => onChangeMeta({other_registration_details: e.target.value})}
                        placeholder={t('protocol', 'otherRegPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'sameAuthorLabel')} htmlFor="same_author_existing_review">
                    <Textarea
                        id="same_author_existing_review"
                        size="sm"
                        value={meta.same_author_existing_review}
                        onChange={(e) => onChangeMeta({same_author_existing_review: e.target.value})}
                        placeholder={t('protocol', 'sameAuthorPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
                <SettingsRow label={t('protocol', 'additionalInfoLabel')} htmlFor="additional_info">
                    <Textarea
                        id="additional_info"
                        className="min-h-[6.5rem]"
                        size="sm"
                        value={meta.additional_info}
                        onChange={(e) => onChangeMeta({additional_info: e.target.value})}
                        placeholder={t('protocol', 'additionalInfoPlaceholder')}
                        disabled={disabled}
                    />
                </SettingsRow>
            </SettingsGroup>
        </SettingsPage>
    );
}
