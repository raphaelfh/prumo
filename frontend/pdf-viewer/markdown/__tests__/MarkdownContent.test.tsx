import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {MarkdownContent} from '../MarkdownContent';

describe('MarkdownContent', () => {
  it('renders a GFM table as a real <table>', () => {
    const md = '| Inclusion | Exclusion |\n| --- | --- |\n| Age ≥ 18 | Pregnancy |';
    render(<MarkdownContent>{md}</MarkdownContent>);
    const table = document.querySelector('table');
    expect(table).not.toBeNull();
    expect(screen.getByText('Inclusion')).toBeInTheDocument();
    expect(screen.getByText('Age ≥ 18')).toBeInTheDocument();
  });

  it('renders headings, bold and lists semantically', () => {
    const md = '# Methods\n\nThis is **bold** text.\n\n- one\n- two';
    render(<MarkdownContent>{md}</MarkdownContent>);
    expect(screen.getByRole('heading', {name: 'Methods'})).toBeInTheDocument();
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('strips <page_number> artifacts before rendering', () => {
    render(
      <MarkdownContent>
        {'Frontiers <page_number>03</page_number> org'}
      </MarkdownContent>,
    );
    expect(document.body.textContent).not.toContain('page_number');
    expect(document.body.textContent).not.toContain('03');
  });

  it('does not render raw HTML (XSS-safe)', () => {
    render(<MarkdownContent>{'<img src=x onerror=alert(1)>hello'}</MarkdownContent>);
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByText(/hello/)).toBeInTheDocument();
  });

  it('opens links in a new tab with a safe rel', () => {
    render(<MarkdownContent>{'[link](https://example.com)'}</MarkdownContent>);
    const a = screen.getByRole('link', {name: 'link'});
    expect(a).toHaveAttribute('target', '_blank');
    expect(a).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
  });

  describe('math (KaTeX 0.19 through rehype-katex)', () => {
    it('renders inline math inline, with the classes the 0.19 stylesheet targets', () => {
      render(<MarkdownContent>{'Dose is $x^2 + y_i$ per day.'}</MarkdownContent>);
      const math = document.querySelector('.katex');
      expect(math).not.toBeNull();
      expect(math!.closest('.katex-display')).toBeNull();
      expect(math!.querySelector('annotation')?.textContent).toBe('x^2 + y_i');
      expect(document.querySelector('.katex-strut')).not.toBeNull();
    });

    it('renders display math as a block', () => {
      render(<MarkdownContent>{'$$\n\\frac{a}{b}\n$$'}</MarkdownContent>);
      const display = document.querySelector('.katex-display');
      expect(display).not.toBeNull();
      expect(display!.querySelector('mfrac')).not.toBeNull();
    });

    it('shows an invalid formula as marked source instead of throwing', () => {
      render(<MarkdownContent>{'Broken $\\frac{$ here, then **bold**.'}</MarkdownContent>);
      expect(document.querySelector('.katex-error')).not.toBeNull();
      expect(screen.getByText('bold').tagName).toBe('STRONG');
    });

    it('does not trust \\href, \\url, \\includegraphics or \\htmlClass in untrusted text', () => {
      render(
        <MarkdownContent>
          {'$\\href{javascript:alert(1)}{click}$ $\\url{https://e.com}$ $\\includegraphics{http://e.com/a.png}$ $\\htmlClass{evil}{x}$'}
        </MarkdownContent>,
      );
      expect(document.querySelector('a')).toBeNull();
      expect(document.querySelector('img')).toBeNull();
      expect(document.querySelector('.evil')).toBeNull();
      expect(document.body.innerHTML).not.toMatch(/href=/);
      // Each refused command stays visible as red source text, never as markup.
      const refused = Array.from(document.querySelectorAll('mstyle[mathcolor]')).map((n) => n.textContent);
      expect(refused).toEqual(['\\href', '\\url', '\\includegraphics', '\\htmlClass']);
    });
  });
});
