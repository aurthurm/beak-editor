/**
 * Run properties for highlight and shading: a highlight is written as the nearest named Word colour,
 * and only shading uses `w:shd`.
 *
 * @module
 */

import { describe, expect, it } from 'vitest';

import { createFontResolver, runPropsInner } from './formatting';

describe('highlight and shading in run properties', () => {
  it('writes a named highlight as is', () => {
    expect(runPropsInner({ highlight: 'yellow' }, createFontResolver())).toBe('<w:highlight w:val="yellow"/>');
  });

  it('writes a hex highlight as the nearest named colour', () => {
    expect(runPropsInner({ highlight: '#FF0000' }, createFontResolver())).toBe('<w:highlight w:val="red"/>');
    expect(runPropsInner({ highlight: '#FFF200' }, createFontResolver())).toBe('<w:highlight w:val="yellow"/>');
  });

  it('writes shading as w:shd and never as a highlight', () => {
    const xml = runPropsInner({ shading: '#EEEEEE' }, createFontResolver());
    expect(xml).toContain('<w:shd w:val="clear" w:color="auto" w:fill="EEEEEE"/>');
    expect(xml).not.toContain('w:highlight');
  });

  it('writes both a highlight and shading when both are set', () => {
    const xml = runPropsInner({ highlight: 'cyan', shading: '#EEEEEE' }, createFontResolver());
    expect(xml).toContain('<w:highlight w:val="cyan"/>');
    expect(xml).toContain('w:fill="EEEEEE"');
  });

  it('writes vertical alignment', () => {
    expect(runPropsInner({ vertAlign: 'subscript' }, createFontResolver())).toBe('<w:vertAlign w:val="subscript"/>');
  });
});
