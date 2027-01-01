import {t} from '@/lib/copy';

/**
 * Zotero API item types (itemType field).
 * @see https://api.zotero.org/itemTypes
 */
export const ZOTERO_ITEM_TYPES: readonly { readonly value: string; readonly label: string }[] = [
    {value: 'artwork', label: t('itemTypes', 'artwork')},
    {value: 'attachment', label: t('itemTypes', 'attachment')},
    {value: 'audioRecording', label: t('itemTypes', 'audioRecording')},
    {value: 'bill', label: t('itemTypes', 'bill')},
    {value: 'blogPost', label: t('itemTypes', 'blogPost')},
    {value: 'book', label: t('itemTypes', 'book')},
    {value: 'bookSection', label: t('itemTypes', 'bookSection')},
    {value: 'case', label: t('itemTypes', 'case')},
    {value: 'computerProgram', label: t('itemTypes', 'computerProgram')},
    {value: 'conferencePaper', label: t('itemTypes', 'conferencePaper')},
    {value: 'dataset', label: t('itemTypes', 'dataset')},
    {value: 'dictionaryEntry', label: t('itemTypes', 'dictionaryEntry')},
    {value: 'document', label: t('itemTypes', 'document')},
    {value: 'email', label: t('itemTypes', 'email')},
    {value: 'encyclopediaArticle', label: t('itemTypes', 'encyclopediaArticle')},
    {value: 'film', label: t('itemTypes', 'film')},
    {value: 'forumPost', label: t('itemTypes', 'forumPost')},
    {value: 'hearing', label: t('itemTypes', 'hearing')},
    {value: 'instantMessage', label: t('itemTypes', 'instantMessage')},
    {value: 'interview', label: t('itemTypes', 'interview')},
    {value: 'journalArticle', label: t('itemTypes', 'journalArticle')},
    {value: 'letter', label: t('itemTypes', 'letter')},
    {value: 'magazineArticle', label: t('itemTypes', 'magazineArticle')},
    {value: 'manuscript', label: t('itemTypes', 'manuscript')},
    {value: 'map', label: t('itemTypes', 'map')},
    {value: 'newspaperArticle', label: t('itemTypes', 'newspaperArticle')},
    {value: 'note', label: t('itemTypes', 'note')},
    {value: 'patent', label: t('itemTypes', 'patent')},
    {value: 'podcast', label: t('itemTypes', 'podcast')},
    {value: 'preprint', label: t('itemTypes', 'preprint')},
    {value: 'presentation', label: t('itemTypes', 'presentation')},
    {value: 'radioBroadcast', label: t('itemTypes', 'radioBroadcast')},
    {value: 'report', label: t('itemTypes', 'report')},
    {value: 'standard', label: t('itemTypes', 'standard')},
    {value: 'statute', label: t('itemTypes', 'statute')},
    {value: 'thesis', label: t('itemTypes', 'thesis')},
    {value: 'tvBroadcast', label: t('itemTypes', 'tvBroadcast')},
    {value: 'videoRecording', label: t('itemTypes', 'videoRecording')},
    {value: 'webpage', label: t('itemTypes', 'webpage')},
] as const;

const LABEL_BY_VALUE: Record<string, string> = Object.fromEntries(
    ZOTERO_ITEM_TYPES.map(({value, label}) => [value, label])
);

/** The `TY` codes of a RIS file. One without a kind of its own here keeps its code. */
const ITEM_TYPE_OF_RIS: ReadonlyMap<string, string> = new Map(Object.entries({
    ART: 'artwork',
    BILL: 'bill',
    BLOG: 'blogPost',
    BOOK: 'book',
    CASE: 'case',
    CHAP: 'bookSection',
    COMP: 'computerProgram',
    CONF: 'conferencePaper',
    CPAPER: 'conferencePaper',
    DATA: 'dataset',
    DICT: 'dictionaryEntry',
    EBOOK: 'book',
    ECHAP: 'bookSection',
    EDBOOK: 'book',
    EJOUR: 'journalArticle',
    ELEC: 'webpage',
    ENCYC: 'encyclopediaArticle',
    GEN: 'document',
    HEAR: 'hearing',
    INPR: 'journalArticle',
    JFULL: 'journalArticle',
    JOUR: 'journalArticle',
    MANSCPT: 'manuscript',
    MAP: 'map',
    MGZN: 'magazineArticle',
    MPCT: 'film',
    NEWS: 'newspaperArticle',
    PAT: 'patent',
    RPRT: 'report',
    SLIDE: 'presentation',
    SOUND: 'audioRecording',
    STAND: 'standard',
    STAT: 'statute',
    THES: 'thesis',
    UNPB: 'manuscript',
    VIDEO: 'videoRecording',
    WEB: 'webpage',
}));

const lettersOf = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '');
const VALUE_BY_LETTERS = new Map(ZOTERO_ITEM_TYPES.map(({value}) => [lettersOf(value), value]));

/**
 * The kind of publication a stored type names, whichever source gave it: Zotero's own value, the code of a
 * RIS file, or words such as "Journal Article". Null for any other text. What is stored stays as the source gave it.
 */
export function itemTypeOf(stored: string | null | undefined): string | null {
    const text = stored?.trim() ?? '';
    return ITEM_TYPE_OF_RIS.get(text) ?? VALUE_BY_LETTERS.get(lettersOf(text)) ?? null;
}

/** Sentinel for Select when value is not a known Zotero key (a text of the person's own). */
export const ITEM_TYPE_CUSTOM_SELECT_VALUE = '__custom_item_type__';

/** Sentinel for empty / not set in Select. */
export const ITEM_TYPE_NONE_SELECT_VALUE = '__no_item_type__';

/** Human label for table UI; falls back to stored string. */
export function formatZoteroItemTypeForDisplay(value: string | null | undefined): string {
    if (value == null || value === '') return '\u2013';
    const type = itemTypeOf(value);
    return type === null ? value : LABEL_BY_VALUE[type];
}
