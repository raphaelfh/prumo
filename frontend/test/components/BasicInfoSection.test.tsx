/** Basic info as one untitled group of label/value rows (name + description). */
import {render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {t} from '@/lib/copy';
import {BasicInfoSection} from '@/components/project/settings/BasicInfoSection';

function renderBasic(disabled = false) {
  return render(
    <BasicInfoSection project={{name: 'P', description: ''}} onChange={vi.fn()} disabled={disabled} />,
  );
}

describe('BasicInfoSection', () => {
  it('renders one untitled group: no section heading and no card titles', () => {
    renderBasic();
    expect(screen.queryAllByRole('heading')).toHaveLength(0);
  });

  it('does not render review type (moved to Protocol → Review details)', () => {
    renderBasic();
    expect(screen.queryByRole('combobox', {name: /Review type/})).toBeNull();
  });

  it('name and description hints reach their controls; controls keep a resting border and no caller height', () => {
    renderBasic();
    const name = screen.getByRole('textbox', {name: /Project name/});
    expect(name).toHaveAccessibleDescription(t('project', 'basicProjectNameHint'));
    expect(name).toHaveClass('border-input');
    expect(name).not.toHaveClass('h-9');
    expect(screen.getByRole('textbox', {name: /Description/})).toHaveAccessibleDescription(
      t('project', 'basicDescriptionHint'),
    );
  });

  it('disables name and description inputs when disabled (non-manager)', () => {
    renderBasic(true);
    expect(screen.getByRole('textbox', {name: /Project name/})).toBeDisabled();
    expect(screen.getByRole('textbox', {name: /Description/})).toBeDisabled();
  });
});
