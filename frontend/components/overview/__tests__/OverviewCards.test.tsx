/**
 * OverviewCards: the stage cards. Personal work and team progress sit in separate labelled
 * groups and no figure is a sum of the two; a conflict shows only to a caller who may resolve it.
 */
import {render, screen, within} from '@testing-library/react';
import type {ReactElement} from 'react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it} from 'vitest';

import {OverviewCards} from '@/components/overview/OverviewCards';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';
import {overviewFixture, phaseFixture} from '@/test/helpers/overviewFixtures';

const withRouter = ({children}: {children: ReactElement}) => <MemoryRouter>{children}</MemoryRouter>;

function renderCards(over: Partial<ProjectOverviewRead> = {}) {
  return render(<OverviewCards data={overviewFixture(over)}/>, {wrapper: withRouter as never});
}

const card = (name: string) => screen.getByRole('region', {name});
const bar = (name: string) => within(card(name)).queryByRole('progressbar', {hidden: true});
/** How far the bar is filled, from the indicator's offset. */
const filled = (name: string) => {
  const indicator = bar(name)?.firstElementChild as HTMLElement;
  return 100 - Number(/translateX\(-([\d.]+)%\)/.exec(indicator.style.transform)?.[1]);
};

const numbers = (element: HTMLElement) => (element.textContent ?? '').match(/\d+/g) ?? [];

const screeningWith = (personal: {to_screen: number; conflicts_for_you: number} | null) => ({
  screening: {configured: true, title_abstract: phaseFixture({personal})},
});

const TA_AND_FT: Partial<ProjectOverviewRead> = {
  screening: {
    configured: true,
    title_abstract: phaseFixture({team: {enrolled: 9, decided: 5}, personal: {to_screen: 2, conflicts_for_you: 0}}),
  },
  full_text: {
    enabled: true,
    missing_pdfs: 0,
    progress: phaseFixture({team: {enrolled: 8, decided: 6}, personal: {to_screen: 3, conflicts_for_you: 0}}),
  },
};

describe('OverviewCards screening', () => {
  it('puts personal work and team progress in separate labelled groups', () => {
    renderCards(TA_AND_FT);

    const mine = screen.getByRole('group', {name: 'Title and abstract: your work'});
    const team = screen.getByRole('group', {name: 'Title and abstract: team progress'});

    expect(within(mine).getByText('2 to screen')).toBeInTheDocument();
    expect(within(team).getByText('5 of 9 decided')).toBeInTheDocument();
    expect(within(mine).queryByText(/decided/)).toBeNull();
    expect(within(team).queryByText(/to screen/)).toBeNull();
  });

  it('says how many of the decided ones are the AI\'s, and nothing where there are none', () => {
    const decidedBy = (ai?: number) =>
      renderCards({
        screening: {configured: true, title_abstract: phaseFixture({team: {enrolled: 9, decided: 5, decided_by_ai: ai}})},
      });
    const {unmount} = decidedBy(3);
    expect(screen.getByText('5 of 9 decided, 3 by the AI')).toBeInTheDocument();
    unmount();
    decidedBy(0);
    expect(screen.getByText('5 of 9 decided')).toBeInTheDocument();
  });

  it('shows no summed figure: each group carries only its own numbers', () => {
    renderCards(TA_AND_FT);

    expect(numbers(screen.getByRole('group', {name: 'Title and abstract: your work'}))).toEqual(['2']);
    expect(numbers(screen.getByRole('group', {name: 'Title and abstract: team progress'}))).toEqual(['5', '9']);
    expect(numbers(screen.getByRole('group', {name: 'Full text: your work'}))).toEqual(['3']);
    expect(numbers(screen.getByRole('group', {name: 'Full text: team progress'}))).toEqual(['6', '8']);
  });

  it('shows conflicts only when there are some', () => {
    const {rerender} = renderCards(screeningWith({to_screen: 0, conflicts_for_you: 2}));
    expect(
      within(screen.getByRole('group', {name: 'Title and abstract: your work'})).getByText('2 to resolve'),
    ).toBeInTheDocument();

    rerender(<OverviewCards data={overviewFixture(screeningWith({to_screen: 1, conflicts_for_you: 0}))}/>);
    expect(screen.queryByText(/to resolve/i)).toBeNull();
  });

  it('gives a viewer the team group only', () => {
    renderCards({
      can_manage: false,
      can_review: false,
      can_arbitrate: false,
      ...screeningWith(null),
      full_text: {enabled: true, missing_pdfs: 0, progress: phaseFixture({personal: null})},
    });

    expect(screen.getByRole('group', {name: 'Title and abstract: team progress'})).toBeInTheDocument();
    expect(screen.queryByRole('group', {name: /your work/})).toBeNull();
  });

  it('before a choice the Overview does not say off', () => {
    // The default policy has a full-text step, so the server already sends it as enabled.
    renderCards({
      screening: {configured: false, title_abstract: null},
      full_text: {enabled: true, missing_pdfs: 0, progress: phaseFixture()},
    });

    expect(screen.getByText('Screening has not started.')).toBeInTheDocument();
    expect(screen.getByText('Nobody has chosen yet whether full texts are screened.')).toBeInTheDocument();
    expect(screen.queryByText(/screening is off/i)).toBeNull();
    expect(screen.queryByRole('group', {name: /Title and abstract|Full text/})).toBeNull();
    expect(screen.queryByText('No PDFs to add')).toBeNull();
  });

});

describe('OverviewCards full text', () => {
  it('says full text is off', () => {
    renderCards({full_text: {enabled: false, missing_pdfs: null, progress: null}});

    expect(screen.getByText('Full-text screening is off.')).toBeInTheDocument();
    expect(screen.queryByText(/needs? a PDF/i)).toBeNull();
  });

  it('shows missing PDFs', () => {
    renderCards({full_text: {enabled: true, missing_pdfs: 3, progress: phaseFixture()}});

    expect(screen.getByText('3 full texts still need a PDF')).toBeInTheDocument();
  });

  it('says no PDFs are missing at zero', () => {
    renderCards({full_text: {enabled: true, missing_pdfs: 0, progress: phaseFixture()}});

    expect(screen.getByText('No PDFs to add')).toBeInTheDocument();
  });
});

describe('OverviewCards protocol, references and review stages', () => {
  it('summarises the protocol and the references', () => {
    renderCards();

    expect(screen.getByText('2 inclusion criteria · 2 exclusion reasons · 7 to register')).toBeInTheDocument();
    expect(screen.getByText('3 fields left')).toBeInTheDocument();
    expect(screen.getByText('40 articles')).toBeInTheDocument();
    expect(screen.getByText('44 found, 4 duplicates removed')).toBeInTheDocument();
  });

  it('counts what is left to register apart from the fields left', () => {
    renderCards({protocol: {inclusion_criteria: 1, exclusion_reasons: 1, needed_missing: 3, needed_total: 16, to_register: 7}});

    expect(screen.getByText('3 fields left')).toBeInTheDocument();
    expect(screen.getByText(/· 7 to register$/)).toBeInTheDocument();
  });

  it.each([0, undefined])('has no register line when to_register is %s', (toRegister) => {
    // The previous API sends no key, although the generated type says it does.
    renderCards({protocol: {inclusion_criteria: 1, exclusion_reasons: 1, needed_missing: 3, needed_total: 16, to_register: toRegister as number}});

    expect(screen.getByText('3 fields left')).toBeInTheDocument();
    expect(screen.queryByText(/to register|undefined/)).toBeNull();
  });

  it('asks for eligibility criteria when the protocol has none', () => {
    renderCards({protocol: {inclusion_criteria: 0, exclusion_reasons: 0, needed_missing: 16, needed_total: 16, to_register: 7}});

    expect(screen.getByText('No eligibility criteria yet · 7 to register')).toBeInTheDocument();
  });

  it('shows the exclusion criteria of a protocol with no other, and a question without criteria', () => {
    const protocol = {inclusion_criteria: 0, needed_missing: 9, needed_total: 16, to_register: 0, question_written: true};
    const {unmount} = renderCards({protocol: {...protocol, exclusion_reasons: 2}});
    expect(screen.getByText('0 inclusion criteria · 2 exclusion reasons')).toBeInTheDocument();
    unmount();
    renderCards({protocol: {...protocol, exclusion_reasons: 0}});
    expect(screen.getByText('Question written, no criteria yet')).toBeInTheDocument();
  });

  it('says all needed fields are filled when the protocol is complete', () => {
    renderCards({protocol: {inclusion_criteria: 1, exclusion_reasons: 1, needed_missing: 0, needed_total: 16, to_register: 0}});

    expect(screen.getByText('All needed fields filled')).toBeInTheDocument();
  });

  it('leads extraction with published of included, and says when no tool is chosen', () => {
    renderCards();

    expect(within(card('Data extraction')).getByText('4 of 12 published')).toBeInTheDocument();
    expect(within(card('Data extraction')).queryByText(/included article/)).toBeNull();
    expect(within(card('Quality assessment')).getByText('No tool yet')).toBeInTheDocument();
    expect(within(card('Quality assessment')).getByText('12 included articles')).toBeInTheDocument();
  });

  it('counts what was selected outside prumo apart, and only when there is some', () => {
    const LINE = 'Selected outside prumo, counted apart: 1 of 2 published';
    const {unmount} = renderCards({extraction: {active_templates: 1, in_scope: 12, published: 4, external_in_scope: 2, external_published: 1}});
    expect(within(card('Data extraction')).getByText('4 of 12 published')).toBeInTheDocument();
    expect(within(card('Data extraction')).getByText(LINE)).toBeInTheDocument();
    unmount();

    const only = renderCards({extraction: {active_templates: 1, in_scope: 0, published: 0, external_in_scope: 2, external_published: 1}});
    expect(within(card('Data extraction')).getByText('No included articles yet')).toBeInTheDocument();
    expect(within(card('Data extraction')).getByText(LINE)).toBeInTheDocument();
    only.unmount();

    renderCards();
    expect(screen.queryByText(/counted apart/)).toBeNull();
  });

  it('says how many published assessments lack an answer, and when no tool fits', () => {
    const {unmount} = renderCards({quality: {active_templates: 1, in_scope: 12, published: 3, incomplete: 1}});
    expect(within(card('Quality assessment')).getByText('3 of 12 published')).toBeInTheDocument();
    expect(within(card('Quality assessment')).getByText('1 has required questions without an answer')).toBeInTheDocument();
    unmount();

    // With or without included articles, those from outside are in the count.
    for (const in_scope of [12, 0]) {
      const {unmount: gone} = renderCards({
        quality: {active_templates: 1, in_scope, published: 0, external_in_scope: 2, external_published: 2, incomplete: 2},
      });
      const text = card('Quality assessment').textContent ?? '';
      expect(text).toMatch(/counted apart: 2 of 2 published.*2 have required questions without an answer/);
      gone();
    }

    renderCards({quality_tool_fits: false});
    expect(
      within(card('Quality assessment')).getByText('prumo has no tool for your type of review. This step is optional.'),
    ).toBeInTheDocument();
  });

  it('says when there is no extraction form', () => {
    renderCards({extraction: {active_templates: 0, in_scope: 3, published: 0}});

    expect(within(card('Data extraction')).getByText('No form yet')).toBeInTheDocument();
  });

  it('says no article is included yet', () => {
    renderCards({extraction: {active_templates: 1, in_scope: 0, published: 0}});

    expect(within(screen.getByRole('region', {name: 'Data extraction'})).getByText('No included articles yet')).toBeInTheDocument();
  });

  it('each card title links to its section, and no card has a button', () => {
    renderCards();

    const links: Array<[string, string]> = [
      ['Protocol', '?tab=protocol'],
      ['Articles', '?tab=articles'],
      ['Screening', '?tab=screening&screeningTab=title_abstract'],
      ['Full text', '?tab=screening&screeningTab=full_text'],
      ['Data extraction', '?tab=extraction'],
      ['Quality assessment', '?tab=quality'],
    ];
    for (const [name, search] of links) {
      expect(within(card(name)).getByRole('link', {name})).toHaveAttribute('href', `/${search}`);
    }
    expect(screen.getAllByRole('link')).toHaveLength(links.length);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('OverviewCards references', () => {
  const references = (over: Partial<ProjectOverviewRead['references']>) => ({
    references: {total: 40, identified: 44, removed_duplicates: 4, unique: 40, duplicate_groups: null, ...over},
  });

  it('has no second line while nothing was removed', () => {
    renderCards(references({identified: 40, removed_duplicates: 0}));

    expect(numbers(card('Articles'))).toEqual(['40']);
  });

  it('says how many groups of copies wait, to who may compare them', () => {
    renderCards(references({duplicate_groups: 2}));

    expect(within(card('Articles')).getByText('2 groups of possible duplicates to compare')).toBeInTheDocument();
  });

  it('reads the previous API, which sends only how many articles there are', () => {
    renderCards({references: {total: 40, removed_duplicates: 4} as never});

    expect(numbers(card('Articles'))).toEqual(['40']);
  });
});

describe('OverviewCards what you answered', () => {
  const mine = () => screen.getByRole('group', {name: 'Title and abstract: your work'});
  const answered = (answered_by_you: number, decided: number, over = {}) => ({
    screening: {
      configured: true,
      title_abstract: phaseFixture({
        team: {enrolled: 55, decided},
        personal: {to_screen: 0, conflicts_for_you: 0, answered_by_you, ...over},
      }),
    },
  });

  it('leads with it when nothing is left, and says that second answers are pending', () => {
    renderCards(answered(55, 0));

    expect(within(mine()).getByText('You answered 55')).toHaveClass('text-xl');
    expect(within(mine()).getByText('Second answers pending')).toBeInTheDocument();
    expect(within(mine()).queryByText('Nothing to screen')).toBeNull();
  });

  it('does not say so once as many records are decided', () => {
    renderCards(answered(55, 55));

    expect(within(mine()).queryByText('Second answers pending')).toBeNull();
  });

  it('is a second line while some are left', () => {
    renderCards(answered(5, 5, {to_screen: 50}));

    expect(within(mine()).getByText('50 to screen')).toHaveClass('text-xl');
    expect(within(mine()).getByText('You answered 5')).not.toHaveClass('text-xl');
  });

  it('shows what waits for the caller before anyone chose who decides', () => {
    renderCards({screening: {configured: false, title_abstract: phaseFixture({personal: {to_screen: 9, conflicts_for_you: 0, answered_by_you: 0}})}});

    expect(within(mine()).getByText('9 to screen')).toBeInTheDocument();
    expect(screen.getByText('Screening has not started.')).toBeInTheDocument();
    expect(screen.queryByRole('group', {name: 'Title and abstract: team progress'})).toBeNull();
  });
});

describe('OverviewCards lead figure', () => {
  const personal = (to_screen: number, conflicts_for_you: number) => screeningWith({to_screen, conflicts_for_you});
  const mine = () => screen.getByRole('group', {name: 'Title and abstract: your work'});

  it('leads with what is to screen, then what is to resolve', () => {
    renderCards(personal(9, 3));

    expect(within(mine()).getByText('9 to screen')).toHaveClass('text-xl');
    expect(within(mine()).getByText('3 to resolve')).not.toHaveClass('text-xl');
  });

  it('leads with what is to resolve when nothing is left to screen', () => {
    renderCards(personal(0, 3));

    expect(within(mine()).getByText('3 to resolve')).toHaveClass('text-xl');
    expect(screen.queryByText('0 to screen')).toBeNull();
  });

  it('says there is nothing to screen, in small text', () => {
    renderCards(personal(0, 0));

    expect(within(mine()).getByText('Nothing to screen')).not.toHaveClass('text-xl');
  });

  it('leads with the team progress for a viewer', () => {
    renderCards(screeningWith(null));

    expect(within(card('Screening')).getByText('5 of 9 decided')).toHaveClass('text-xl');
  });

  it('keeps a state sentence small', () => {
    renderCards({screening: {configured: false, title_abstract: null}});

    expect(screen.getByText('Screening has not started.')).not.toHaveClass('text-xl');
  });
});

describe('OverviewCards waiting on you', () => {
  it.each([
    ['records to screen', 2, 0],
    ['records to settle', 0, 2],
  ])('marks a phase with %s', (_name, to_screen, conflicts_for_you) => {
    renderCards(screeningWith({to_screen, conflicts_for_you}));

    expect(within(card('Screening')).getByText('Waiting on you')).toBeInTheDocument();
  });

  it('marks full text too, and no other card', () => {
    renderCards();

    expect(within(card('Full text')).getByText('Waiting on you')).toBeInTheDocument();
    expect(screen.getAllByText('Waiting on you')).toHaveLength(2);
  });

  it('marks nothing with no work, or for a viewer', () => {
    renderCards({
      ...screeningWith({to_screen: 0, conflicts_for_you: 0}),
      full_text: {enabled: true, missing_pdfs: 0, progress: phaseFixture({personal: null})},
    });

    expect(screen.queryByText('Waiting on you')).toBeNull();
  });
});

describe('OverviewCards needed fields', () => {
  const protocol = (needed_missing: number, needed_total: number) => ({
    protocol: {inclusion_criteria: 1, exclusion_reasons: 1, needed_missing, needed_total, to_register: 0},
  });

  it('says how many of the needed fields are filled', () => {
    renderCards(protocol(3, 16));

    expect(within(card('Protocol')).getByText('Needed fields: 13 of 16 filled')).toBeInTheDocument();
  });

  it.each([
    ['nothing is missing', 0, 16],
    ['nothing is needed', 3, 0],
  ])('has no such line when %s', (_name, missing, total) => {
    renderCards(protocol(missing, total));

    expect(screen.queryByText(/Needed fields:/)).toBeNull();
  });
});

describe('OverviewCards bars', () => {
  it('fills each bar from the part and the whole the server gives', () => {
    renderCards();

    expect(filled('Protocol')).toBeCloseTo(81.25);
    expect(filled('Screening')).toBeCloseTo((5 / 9) * 100);
    expect(filled('Full text')).toBeCloseTo((3 / 7) * 100);
    expect(filled('Data extraction')).toBeCloseTo((4 / 12) * 100);
    expect(bar('Articles')).toBeNull();
    expect(bar('Quality assessment')).toBeNull();
  });

  it('hides each bar from assistive technology: the words beside it carry the figures', () => {
    renderCards();

    for (const element of screen.getAllByRole('progressbar', {hidden: true})) {
      expect(element).toHaveAttribute('aria-hidden', 'true');
    }
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it.each([
    ['a reviewer', {to_screen: 2, conflicts_for_you: 0}],
    ['a viewer', null],
  ])('keeps the screening bar inside the team group for %s', (_name, personal) => {
    renderCards(screeningWith(personal));

    const team = screen.getByRole('group', {name: 'Title and abstract: team progress'});
    expect(within(team).getByRole('progressbar', {hidden: true})).toBeInTheDocument();
  });

  it('puts the bar above the decided line, and under it when that line is the lead', () => {
    const order = () => {
      const team = screen.getByRole('group', {name: 'Title and abstract: team progress'});
      return Array.from(team.children, (child) => child.getAttribute('role') ?? child.textContent);
    };
    const {unmount} = renderCards(screeningWith({to_screen: 2, conflicts_for_you: 0}));
    expect(order()).toEqual(['progressbar', '5 of 9 decided']);
    unmount();

    renderCards(screeningWith(null));
    expect(order()).toEqual(['5 of 9 decided', 'progressbar']);
  });

  it('has no bar and no NaN when the whole is 0', () => {
    renderCards({
      protocol: {inclusion_criteria: 1, exclusion_reasons: 1, needed_missing: 0, needed_total: 0, to_register: 0},
      screening: {configured: true, title_abstract: phaseFixture({team: {enrolled: 0, decided: 0}})},
      extraction: {active_templates: 1, in_scope: 0, published: 0},
    });

    expect(bar('Protocol')).toBeNull();
    expect(bar('Screening')).toBeNull();
    expect(bar('Data extraction')).toBeNull();
    expect(document.body.textContent).not.toContain('NaN');
  });

  it('never fills past 100%', () => {
    renderCards({extraction: {active_templates: 1, in_scope: 2, published: 5}});

    expect(filled('Data extraction')).toBe(100);
  });
});

describe('OverviewCards singular and plural counts', () => {
  const cases: Array<[string, (n: number) => Partial<ProjectOverviewRead>, string, string]> = [
    ['inclusion criteria', (n) => ({protocol: {inclusion_criteria: n, exclusion_reasons: 5, needed_missing: 0, needed_total: 16, to_register: 0}}), '1 inclusion criterion · 5 exclusion reasons', '2 inclusion criteria · 5 exclusion reasons'],
    ['exclusion reasons', (n) => ({protocol: {inclusion_criteria: 5, exclusion_reasons: n, needed_missing: 0, needed_total: 16, to_register: 0}}), '5 inclusion criteria · 1 exclusion reason', '5 inclusion criteria · 2 exclusion reasons'],
    ['fields left', (n) => ({protocol: {inclusion_criteria: 5, exclusion_reasons: 5, needed_missing: n, needed_total: 16, to_register: 0}}), '1 field left', '2 fields left'],
    ['references', (n) => ({references: {total: n, identified: n, removed_duplicates: 0, unique: n, duplicate_groups: 0}}), '1 article', '2 articles'],
    ['conflicts', (n) => screeningWith({to_screen: 0, conflicts_for_you: n}), '1 to resolve', '2 to resolve'],
    ['missing PDFs', (n) => ({full_text: {enabled: true, missing_pdfs: n, progress: phaseFixture()}}), '1 full text still needs a PDF', '2 full texts still need a PDF'],
    ['included articles', (n) => ({extraction: {active_templates: 0, in_scope: n, published: 0}, quality: {active_templates: 1, in_scope: n, published: 0}}), '1 included article', '2 included articles'],
  ];

  it.each(cases)('uses the singular form for one and the plural for two: %s', (_name, build, one, two) => {
    const {rerender} = renderCards(build(1));
    expect(screen.getByText(one)).toBeInTheDocument();

    rerender(<OverviewCards data={overviewFixture(build(2))}/>);
    expect(screen.getByText(two)).toBeInTheDocument();
  });
});
