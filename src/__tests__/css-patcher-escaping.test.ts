import { patchCssWithThemeColors } from '@/lib/theme-css-patcher';
import { sanitizeCssUrlValue } from '@/lib/validation';
import { patchHTML } from '@/lib/html-patcher';

describe('patchCssWithThemeColors escaping', () => {
  it('does not expand $& in existing CSS values', () => {
    const css = ':root { --color-primary: #ff0000; --other: content-with-$&-symbol; }';
    const colors = ['#111111', '#222222', '#333333', '#444444', '#555555'];
    const result = patchCssWithThemeColors(css, colors);
    // The $& must remain literal — it must NOT be expanded to the full regex match.
    // Before the fix, $& was replaced with the entire matched :root block, duplicating it.
    expect(result).toContain('$&-symbol');
    // The match must not be duplicated inside the value
    expect(result.indexOf(':root')).toBe(result.lastIndexOf(':root'));
    expect(result).toContain('#111111');
  });

  it("does not expand $' in existing CSS values", () => {
    const css = ":root { --color-primary: #ff0000; --font: 'Helvetica'; }";
    const colors = ['#aaaaaa', '#bbbbbb', '#cccccc', '#dddddd', '#eeeeee'];
    const result = patchCssWithThemeColors(css, colors);
    expect(result).toContain('#aaaaaa');
  });
});

describe('sanitizeCssUrlValue and patchHTML CSS url() hardening', () => {
  it('neutralizes javascript: and vbscript: URLs in CSS url()', () => {
    expect(sanitizeCssUrlValue('javascript:alert(1)')).toBe('about:blank');
    expect(sanitizeCssUrlValue('  VbScRiPt:msgbox(1) ')).toBe('about:blank');
    expect(sanitizeCssUrlValue('data:text/html,<script>alert(1)</script>')).toBe('about:blank');
  });

  it('escapes quotes, parentheses, and semicolons to prevent CSS declaration breakout', () => {
    const malicious = 'https://example.com/a.png); background: red; (';
    const sanitized = sanitizeCssUrlValue(malicious);
    expect(sanitized).not.toContain(');');
    expect(sanitized).toContain('\\)\\;');

    const patchedHtml = patchHTML('<div class="hero-bg"></div>', [
      { selector: '.hero-bg', type: 'image', newValue: malicious },
    ]);
    expect(patchedHtml).toContain('background-image: url(https://example.com/a.png\\)\\; background: red\\; \\()');
  });
});

