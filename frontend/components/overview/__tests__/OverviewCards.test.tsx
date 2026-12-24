/**
 * OverviewCards: the stage cards. Personal work and team progress sit in separate labelled
 * groups and no figure is a sum of the two; a conflict shows only to a caller who may resolve it.
 */
import {render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {OverviewCards} from '@/components/overview/OverviewCards';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';
import {overviewFixture, phaseFixture} from '@/test/helpers/overviewFixtures';

function renderCards(over: Partial<ProjectOverviewRead> = {}) {
  return render(<OverviewCards data={overviewFixture(over)}/>);
}

const numbers = (element: HTMLElement) => (element.textContent ?? '').match(/\d+/g) ?? [];

const screeningWith = (personal: {to_screen: number; conflicts_for_you: number | null} | null) => ({
  screening: {configured: true, not_enrolled: 0, title_abstract: phaseFixture({personal})},
});

const TA_AND_FT: Partial<ProjectOverviewRead> = {
  screening: {
    configured: true,
    not_enrolled: 0,
    title_abstract: phaseFixture({team: {enrolled: 9, decided: 5}, personal: {to_screen: 2, conflicts_for_you: null}}),
  },
  full_text: {
    enabled: true,
    awaiting_send: 0,
    missing_pdfs: 0,
    progress: phaseFixture({team: {enrolled: 8, decided: 6}, personal: {to_screen: 3, conflicts_for_you: null}}),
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

  it('shows no summed figure: each group carries only its own numbers', () => {
    renderCards(TA_AND_FT);

    expect(numbers(screen.getByRole('group', {name: 'Title and abstract: your work'}))).toEqual(['2']);
    expect(numbers(screen.getByRole('group', {name: 'Title and abstract: team progress'}))).toEqual(['5', '9']);
    expect(numbers(screen.getByRole('group', {name: 'Full text: your work'}))).toEqual(['3']);
    expect(numbers(screen.getByRole('group', {name: 'Full text: team progress'}))).toEqual(['6', '8']);
  });

  it('shows conflicts only to a caller who may resolve them, and only when there are some', () => {
    const {rerender} = render(<OverviewCards data={overviewFixture(screeningWith({to_screen: 0, conflicts_for_you: 2}))}/>);
    expect(
      within(screen.getByRole('group', {name: 'Title and abstract: your work'})).getByText('2 conflicts to resolve'),
    ).toBeInTheDocument();

    rerender(<OverviewCards data={overviewFixture(screeningWith({to_screen: 1, conflicts_for_you: null}))}/>);
    expect(screen.queryByText(/conflict/i)).toBeNull();

    rerender(<OverviewCards data={overviewFixture(screeningWith({to_screen: 1, conflicts_for_you: 0}))}/>);
    expect(screen.queryByText(/conflict/i)).toBeNull();
  });

  it('gives a viewer the team group only', () => {
    renderCards({
      can_manage: false,
      can_review: false,
      can_arbitrate: false,
      ...screeningWith(null),
      full_text: {enabled: true, awaiting_send: 0, missing_pdfs: 0, progress: phaseFixture({personal: null})},
    });

    expect(screen.getByRole('group', {name: 'Title and abstract: team progress'})).toBeInTheDocument();
    expect(screen.queryByRole('group', {name: /your work/})).toBeNull();
  });

  it('says screening is not set up', () => {
    renderCards({screening: {configured: false, not_enrolled: 40, title_abstract: null}});

    expect(screen.getByText('Screening is not set up yet.')).toBeInTheDocument();
    expect(screen.queryByRole('group', {name: /Title and abstract/})).toBeNull();
  });

  it('counts references not yet enrolled', () => {
    renderCards({screening: {configured: true, not_enrolled: 7, title_abstract: phaseFixture()}});

    expect(screen.getByText('7 references not enrolled yet')).toBeInTheDocument();
  });
});

describe('OverviewCards full text', () => {
  it('says full text is off', () => {
    renderCards({full_text: {enabled: false, awaiting_send: 0, missing_pdfs: null, progress: null}});

    expect(screen.getByText('Full-text screening is off.')).toBeInTheDocument();
    expect(screen.queryByText(/missing PDF/i)).toBeNull();
  });

  it('shows reports awaiting full text and missing PDFs', () => {
    renderCards({full_text: {enabled: true, awaiting_send: 4, missing_pdfs: 3, progress: phaseFixture()}});

    expect(screen.getByText('4 reports awaiting full text')).toBeInTheDocument();
    expect(screen.getByText('3 missing PDFs')).toBeInTheDocument();
  });

  it('says no PDFs are missing at zero', () => {
    renderCards({full_text: {enabled: true, awaiting_send: 0, missing_pdfs: 0, progress: phaseFixture()}});

    expect(screen.getByText('No PDFs are missing')).toBeInTheDocument();
  });
});

describe('OverviewCards protocol, references and review stages', () => {
  it('summarises the protocol and the references', () => {
    renderCards();

    expect(screen.getByText('2 inclusion criteria')).toBeInTheDocument();
    expect(screen.getByText('2 exclusion reasons')).toBeInTheDocument();
    expect(screen.getByText('3 of 16 needed fields missing')).toBeInTheDocument();
    expect(screen.getByText('40 references')).toBeInTheDocument();
    expect(screen.getByText('4 removed as duplicates')).toBeInTheDocument();
  });

  it('counts what is left to register apart, on a line of its own', () => {
    renderCards({protocol: {inclusion_criteria: 1, exclusion_reasons: 1, needed_missing: 3, needed_total: 16, to_register: 7}});

    expect(screen.getByText('3 of 16 needed fields missing')).toBeInTheDocument();
    expect(screen.getByText('7 to register')).toBeInTheDocument();
  });

  it.each([0, undefined])('has no register line when to_register is %s', (toRegister) => {
    // The previous API sends no key, although the generated type says it does.
    renderCards({protocol: {inclusion_criteria: 1, exclusion_reasons: 1, needed_missing: 3, needed_total: 16, to_register: toRegister as number}});

    expect(screen.getByText('3 of 16 needed fields missing')).toBeInTheDocument();
    expect(screen.queryByText(/to register/)).toBeNull();
  });

  it('asks for eligibility criteria when the protocol has none', () => {
    renderCards({protocol: {inclusion_criteria: 0, exclusion_reasons: 0, needed_missing: 16, needed_total: 16, to_register: 7}});

    expect(screen.getByText('No eligibility criteria yet')).toBeInTheDocument();
  });

  it('says nothing needed is missing when the protocol is complete', () => {
    renderCards({protocol: {inclusion_criteria: 1, exclusion_reasons: 1, needed_missing: 0, needed_total: 16, to_register: 0}});

    expect(screen.getByText('Nothing needed is missing')).toBeInTheDocument();
  });

  it('shows the included reports and the published ones for extraction and quality', () => {
    renderCards();

    const extraction = screen.getByRole('region', {name: 'Data extraction'});
    expect(within(extraction).getByText('12 included reports')).toBeInTheDocument();
    expect(within(extraction).getByText('4 published')).toBeInTheDocument();
    const quality = screen.getByRole('region', {name: 'Quality assessment'});
    expect(within(quality).getByText('No template yet')).toBeInTheDocument();
  });

  it('says no report is included yet', () => {
    renderCards({extraction: {active_templates: 1, in_scope: 0, published: 0}});

    expect(within(screen.getByRole('region', {name: 'Data extraction'})).getByText('No included reports yet')).toBeInTheDocument();
  });

  it('has no link or button: the cards are read-only', () => {
    renderCards();

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('OverviewCards singular and plural counts', () => {
  const cases: Array<[string, (n: number) => Partial<ProjectOverviewRead>, string, string]> = [
    ['inclusion criteria', (n) => ({protocol: {inclusion_criteria: n, exclusion_reasons: 5, needed_missing: 0, needed_total: 16, to_register: 0}}), '1 inclusion criterion', '2 inclusion criteria'],
    ['exclusion reasons', (n) => ({protocol: {inclusion_criteria: 5, exclusion_reasons: n, needed_missing: 0, needed_total: 16, to_register: 0}}), '1 exclusion reason', '2 exclusion reasons'],
    ['references', (n) => ({references: {total: n, removed_duplicates: 0}}), '1 reference', '2 references'],
    ['not enrolled', (n) => ({screening: {configured: true, not_enrolled: n, title_abstract: phaseFixture()}}), '1 reference not enrolled yet', '2 references not enrolled yet'],
    ['conflicts', (n) => screeningWith({to_screen: 0, conflicts_for_you: n}), '1 conflict to resolve', '2 conflicts to resolve'],
    ['awaiting full text', (n) => ({full_text: {enabled: true, awaiting_send: n, missing_pdfs: 0, progress: phaseFixture()}}), '1 report awaiting full text', '2 reports awaiting full text'],
    ['missing PDFs', (n) => ({full_text: {enabled: true, awaiting_send: 0, missing_pdfs: n, progress: phaseFixture()}}), '1 missing PDF', '2 missing PDFs'],
    ['included reports', (n) => ({extraction: {active_templates: 1, in_scope: n, published: 0}}), '1 included report', '2 included reports'],
  ];

  it.each(cases)('uses the singular form for one and the plural for two: %s', (_name, build, one, two) => {
    const {rerender} = render(<OverviewCards data={overviewFixture(build(1))}/>);
    expect(screen.getByText(one)).toBeInTheDocument();

    rerender(<OverviewCards data={overviewFixture(build(2))}/>);
    expect(screen.getByText(two)).toBeInTheDocument();
  });
});
