/**
 * Centralized UI copy (English). Consumed via t(ns, key) or direct namespace import.
 * @see docs/superpowers/specs/archive/legacy-spec-kit/004-frontend-i18n/contracts/copy-api.md
 */
import {common} from './common';
import {pages} from './pages';
import {auth} from './auth';
import {extraction} from './extraction';
import {qa} from './qa';
import {hitl} from './hitl';
import {articles} from './articles';
import {itemTypes} from './itemTypes';
import {project} from './project';
import {invitations} from './invitations';
import {consensus} from './consensus';
import {user} from './user';
import {navigation} from './navigation';
import {layout} from './layout';
import {patterns} from './patterns';
import {ui} from './ui';
import {shared} from './shared';
import {pdf} from './pdf';
import {runs} from './runs';
import {parsing} from './parsing';
import {templateConfig} from './templateConfig';
import {llmConnections} from './llmConnections';
import {aiBatch} from './aiBatch';
import {aiKey} from './aiKey';
import {scope} from './scope';
import {personalAccessTokens} from './personalAccessTokens';
import {oauthConsent} from './oauthConsent';
import {connectedApps} from './connectedApps';
import {screening} from './screening';
import {screeningAi} from './screeningAi';
import {screeningAiOnly} from './screeningAiOnly';
import {screeningCheck} from './screeningCheck';
import {screeningHome} from './screeningHome';
import {screeningLists} from './screeningLists';
import {screeningRead} from './screeningRead';
import {keyTerms} from './keyTerms';
import {pubmedImport} from './pubmedImport';
import {duplicates} from './duplicates';
import {protocol} from './protocol';
import {protocolFields} from './protocolFields';
import {protocolStart} from './protocolStart';
import {newProject} from './newProject';
import {protocolBoard} from './protocolBoard';
import {external} from './external';
import {reporting} from './reporting';
import {studies} from './studies';
import {overview} from './overview';
import {analysis} from './analysis';
import {reviewTypes} from './reviewTypes';
import {search} from './search';
import {searchReport} from './searchReport';
import {register} from './register';
import {searchGuide} from './searchGuide';
import {protocolFrames} from './protocolFrames';
import {protocolAsk} from './protocolAsk';
import {protocolTexts} from './protocolTexts';
import {strategy} from './strategy';
import {protocolAgain} from './protocolAgain';
import {protocolFinal} from './protocolFinal';
import {suggest} from './suggest';
import {protocolExport} from './protocolExport';
import {protocolSearch} from './protocolSearch';
import {about} from './about';

export {
    common,
    auth,
    extraction,
    qa,
    consensus,
    templateConfig,
    llmConnections,
};

const copy = {
    common,
    pages,
    auth,
    extraction,
    qa,
    hitl,
    articles,
    itemTypes,
    project,
    invitations,
    consensus,
    user,
    navigation,
    layout,
    patterns,
    ui,
    shared,
    pdf,
    runs,
    parsing,
    templateConfig,
    llmConnections,
    aiBatch,
    aiKey,
    scope,
    personalAccessTokens,
    oauthConsent,
    connectedApps,
    screening,
    screeningAi,
    screeningAiOnly,
    screeningCheck,
    screeningHome,
    screeningLists,
    screeningRead,
    keyTerms,
    pubmedImport,
    duplicates,
    protocol,
    protocolFields,
    protocolStart,
    newProject,
    protocolBoard,
    external,
    reporting,
    studies,
    overview,
    analysis,
    reviewTypes,
    search,
    searchReport,
    register,
    searchGuide,
    protocolFrames,
    protocolAsk,
    protocolTexts,
    strategy,
    protocolAgain,
    protocolFinal,
    suggest,
    protocolExport,
    protocolSearch,
    about,
} as const;

export type CopyNamespace = keyof typeof copy;

/**
 * Typed helper: returns the English string for the given namespace and key.
 * Usage: t('common', 'save') => 'Save'
 */
export function t<N extends CopyNamespace>(ns: N, key: keyof (typeof copy)[N]): string {
    const nsObj = copy[ns] as Record<string, string>;
    return nsObj[key as string] ?? '';
}

/**
 * A counted sentence: `one` when n is exactly 1, `many` (with `{{n}}` filled) for any other number.
 * Usage: tn('scope', 3, 'articleCountOne', 'articleCount') => '3 articles'
 */
export function tn<N extends CopyNamespace>(
    ns: N,
    n: number,
    one: keyof (typeof copy)[N],
    many: keyof (typeof copy)[N],
): string {
    return n === 1 ? t(ns, one) : t(ns, many).replace('{{n}}', n.toLocaleString('en-US'));
}

/**
 * The whole namespace tree. Production reads copy through `t(ns, key)` — this
 * export exists so `copy-run-vocabulary.test.ts` can sweep *every* namespace
 * for leaked vocabulary, including namespaces added after the test was
 * written. Rebuilding the aggregate inside the test would silently stop
 * covering new namespaces, which is the one thing that test is for.
 *
 * @internal
 */
export default copy;
