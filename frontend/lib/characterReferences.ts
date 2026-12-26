/**
 * HTML character references in the text of an export, decoded without the DOM.
 * Numeric ones, and the names of XML, Latin-1, Greek and common signs; any
 * other name stays as it is written.
 */

// cspell:disable
/** In code point order, from U+00A0. */
const LATIN_1 = (
    'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 ' +
    'acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde ' +
    'Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute ' +
    'Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde ' +
    'auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ' +
    'ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'
).split(' ');
/** In code point order, from U+0391 and U+03B1; `_` is a code point without a name here. */
const GREEK_UPPER = 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho _ Sigma Tau Upsilon Phi Chi Psi Omega'.split(' ');
const GREEK_LOWER = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega'.split(' ');
const OTHERS: [string, number][] = [
    ['quot', 34], ['amp', 38], ['apos', 39], ['lt', 60], ['gt', 62],
    ['ndash', 0x2013], ['mdash', 0x2014], ['lsquo', 0x2018], ['rsquo', 0x2019], ['ldquo', 0x201c],
    ['rdquo', 0x201d], ['bull', 0x2022], ['hellip', 0x2026], ['permil', 0x2030], ['prime', 0x2032],
    ['trade', 0x2122], ['larr', 0x2190], ['rarr', 0x2192], ['minus', 0x2212], ['infin', 0x221e],
    ['asymp', 0x2248], ['ne', 0x2260], ['le', 0x2264], ['ge', 0x2265],
];
// cspell:enable

const run = (names: string[], from: number) => names.map((name, i): [string, number] => [name, from + i]);
const NAMED = new Map([...run(LATIN_1, 0xa0), ...run(GREEK_UPPER, 0x391), ...run(GREEK_LOWER, 0x3b1), ...OTHERS]);

const REFERENCE = /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/g;

/** A control, a surrogate or a number past Unicode is no character that can be stored. */
const isText = (code: number) =>
    code === 9 || code === 10 || code === 13 ||
    (code >= 32 && code < 127) || (code >= 160 && code < 0xd800) || (code > 0xdfff && code <= 0x10ffff);

function decode(reference: string, decimal?: string, hex?: string, name?: string): string {
    const code = name ? NAMED.get(name) : decimal ? Number(decimal) : parseInt(hex ?? '', 16);
    return code !== undefined && isText(code) ? String.fromCodePoint(code) : reference;
}

/** One pass: what a reference decodes to is not read as a reference again. */
export function decodeCharacterReferences(text: string): string {
    return text.replace(REFERENCE, decode);
}

const REFERENCE_OR_SEMICOLON = new RegExp(`${REFERENCE.source}|;`, 'g');
/** What follows the "&" of a reference, at `lastIndex`. */
const AFTER_AMPERSAND = new RegExp(REFERENCE.source.slice(1), 'y');

/** Where the ";" of a reference spelled with an encoded "&" is, as in "&amp;lt;". */
function doublyEncodedEnd(text: string, from: number): number | undefined {
    AFTER_AMPERSAND.lastIndex = from;
    const match = AFTER_AMPERSAND.exec(text);
    if (!match) return undefined;
    const [rest, decimal, hex, name] = match;
    const reference = `&${rest}`;
    return decode(reference, decimal, hex, name) === reference ? undefined : from + rest.length - 1;
}

/**
 * Decoded, and split on ";". The semicolon that ends a decoded reference, that
 * it stands for, or that ends a doubly encoded one is not a separator; after a
 * name left as it is, it is one.
 */
export function splitDecodedOnSemicolons(text: string): string[] {
    const parts = [''];
    let read = 0;
    let kept: number | undefined;
    for (const match of text.matchAll(REFERENCE_OR_SEMICOLON)) {
        const [token, decimal, hex, name] = match;
        const value = token === ';' ? token : decode(token, decimal, hex, name);
        const separates = value === token && match.index !== kept;
        if (value === '&') kept = doublyEncodedEnd(text, match.index + token.length);
        parts[parts.length - 1] += text.slice(read, match.index) + (separates ? token.slice(0, -1) : value);
        if (separates) parts.push('');
        read = match.index + token.length;
    }
    parts[parts.length - 1] += text.slice(read);
    return parts;
}
