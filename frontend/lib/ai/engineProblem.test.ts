import {describe, expect, it} from 'vitest';

import {engineProblemOf, engineProblemOfCode, engineProblemSentence} from '@/lib/ai/engineProblem';
import type {LlmEngineRead} from '@/services/llmEngineService';

const pair = {provider: 'openai', model: 'gpt', mode: 'fast', retired: false} as const;

const read = (over: {default?: object; effective?: object; availability?: LlmEngineRead['availability']} = {}): LlmEngineRead => ({
  default: {...pair, source: 'project', user_choice_allowed: true, ...over.default},
  effective: {...pair, source: 'project', connection_id: null, connection_label: null, ...over.effective},
  source: 'project',
  catalog: [],
  availability: over.availability ?? {openai: 'global', anthropic: null},
});

describe('engineProblemOf', () => {
  it.each(['user', 'project', 'global'] as const)('a %s key is a key', (scope) => {
    expect(engineProblemOf(read({availability: {openai: scope}}))).toBeNull();
  });

  it('a key of another company does not help', () => {
    expect(engineProblemOf(read({availability: {openai: null, anthropic: 'user'}}))).toBe('MISSING_API_KEY');
  });

  it("looks at the person's own choice, not at the project's default", () => {
    expect(engineProblemOf(read({effective: {provider: 'anthropic', source: 'user'}}))).toBe('MISSING_API_KEY');
  });

  it('a host of their own needs no key of a company', () => {
    expect(
      engineProblemOf(read({effective: {provider: 'openai_compatible', connection_id: 'c1'}, availability: {openai: null}})),
    ).toBeNull();
  });

  it("the project's retired engine stops everybody, also who chose another", () => {
    expect(engineProblemOf(read({default: {retired: true}, effective: {source: 'user'}}))).toBe('ENGINE_RETIRED');
  });

  it('their own retired choice stops only them', () => {
    expect(engineProblemOf(read({effective: {retired: true, source: 'user'}}))).toBe('OWN_ENGINE_RETIRED');
  });
});

describe('engineProblemOf a refused start', () => {
  it('keeps what the server said when the read knows of nothing, or is not there', () => {
    expect(engineProblemOf(read(), 'LLM_ENDPOINT_UNAVAILABLE')).toBe('LLM_ENDPOINT_UNAVAILABLE');
    expect(engineProblemOf(undefined, 'MISSING_API_KEY')).toBe('MISSING_API_KEY');
    expect(engineProblemOf(undefined)).toBeNull();
  });

  it("says whose engine is gone once the read tells", () => {
    expect(engineProblemOf(read({effective: {retired: true, source: 'user'}}), 'ENGINE_RETIRED')).toBe('OWN_ENGINE_RETIRED');
  });
});

describe('engineProblemOfCode', () => {
  it.each([
    ['MISSING_API_KEY', 'MISSING_API_KEY'],
    ['LLM_ENGINE_RETIRED', 'ENGINE_RETIRED'],
    ['LLM_ENDPOINT_UNAVAILABLE', 'LLM_ENDPOINT_UNAVAILABLE'],
    ['RUN_BUSY', null],
    ['toString', null],
    [null, null],
  ])('%s is %s', (code, problem) => {
    expect(engineProblemOfCode(code)).toBe(problem);
  });
});

it('says in one sentence what is missing, whose it is and that it costs', () => {
  expect(engineProblemSentence('MISSING_API_KEY')).toBe(
    'The AI needs a key from an AI company, such as OpenAI or Anthropic, which charges for use.',
  );
});
