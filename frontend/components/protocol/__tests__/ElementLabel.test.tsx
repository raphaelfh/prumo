import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {ElementLabel} from '../ElementLabel';

/** The chip is the decorative sibling before the name. */
const chipOf = (container: HTMLElement) => container.querySelector('[aria-hidden="true"]') as HTMLElement;

describe('ElementLabel', () => {
  it.each([
    ['population', 'P', 'pico-population'],
    ['index_models', 'I', 'pico-index'],
    ['comparator_models', 'C', 'pico-comparator'],
    ['outcomes', 'O', 'pico-outcomes'],
  ] as const)('%s has its colour in the chip and its name in plain text', (slot, letter, token) => {
    const {container} = render(<ElementLabel slot={slot} label="Element name" />);
    const chip = chipOf(container);
    expect(chip).toHaveTextContent(letter);
    expect(chip).toHaveClass(`text-${token}`, `bg-${token}/10`);
    expect(chip).not.toHaveClass('bg-muted', 'text-foreground');
    const name = screen.getByText('Element name');
    expect(name).toHaveClass('text-foreground');
    expect(name.className).not.toContain('pico');
  });

  it.each([
    ['timing', 'T'],
    ['setting_and_intended_use', 'S'],
  ] as const)('%s stays grey', (slot, letter) => {
    const {container} = render(<ElementLabel slot={slot} label="Element name" />);
    const chip = chipOf(container);
    expect(chip).toHaveTextContent(letter);
    expect(chip).toHaveClass('bg-muted', 'text-foreground');
    expect(container.innerHTML).not.toContain('pico');
  });

  it.each([
    ['index_models', 'Concept', 'C', 'text-pico-index'],
    ['setting_and_intended_use', 'Context', 'C', 'text-foreground'],
    ['index_models', 'Index test', 'I', 'text-pico-index'],
    ['setting_and_intended_use', 'Setting and intended use', 'S', 'text-foreground'],
  ] as const)('%s named %s has the letter %s', (slot, label, letter, colour) => {
    const {container} = render(<ElementLabel slot={slot} label={label} />);
    expect(chipOf(container).textContent).toBe(letter);
    expect(chipOf(container)).toHaveClass(colour);
  });

  it('a block that is not an element has no letter', () => {
    const {container} = render(<ElementLabel label="General criteria" />);
    expect(chipOf(container)).toBeEmptyDOMElement();
    expect(container.innerHTML).not.toContain('pico');
  });
});
