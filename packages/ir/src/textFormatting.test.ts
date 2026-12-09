/**
 * Run properties for font family, highlight and vertical alignment map to and from the editor's
 * text styles, and the highlight colour mapping (named Word colours and hex values).
 *
 * @module
 */

import { describe, expect, it } from 'vitest';

import { HIGHLIGHT_HEX, highlightColorOf, nearestHighlightName } from './highlight';
import { stylesToRunProps } from './fromDocument';
import { runPropsToStyles } from './toDocument';

describe('run properties to text styles', () => {
  it('maps font, size, highlight and vertical alignment', () => {
    expect(runPropsToStyles({ font: 'Arial', sizePt: 10, highlight: 'yellow', vertAlign: 'superscript' })).toEqual({
      fontFamily: 'Arial',
      fontSize: 10,
      highlight: '#FFFF00',
      superscript: true,
    });
    expect(runPropsToStyles({ vertAlign: 'subscript' })).toEqual({ subscript: true });
  });

  it('drops baseline and unknown highlight names', () => {
    expect(runPropsToStyles({ vertAlign: 'baseline' })).toEqual({});
    expect(runPropsToStyles({ highlight: 'none' as string })).toEqual({});
  });

  it('keeps shading separate from the highlight', () => {
    expect(runPropsToStyles({ shading: '#EEEEEE', highlight: 'cyan' })).toEqual({ backgroundColor: '#EEEEEE', highlight: '#00FFFF' });
  });
});

describe('text styles to run properties', () => {
  it('maps font family, highlight hex to the nearest named colour and vertical position', () => {
    expect(stylesToRunProps({ fontFamily: 'Calibri', highlight: '#FFF200', subscript: true })).toEqual({
      font: 'Calibri',
      highlight: 'yellow',
      vertAlign: 'subscript',
    });
  });

  it('prefers superscript if both were ever set', () => {
    expect(stylesToRunProps({ superscript: true, subscript: true }).vertAlign).toBe('superscript');
  });

  it('round trips every named highlight colour exactly', () => {
    for (const name of Object.keys(HIGHLIGHT_HEX)) {
      const styles = runPropsToStyles({ highlight: name });
      expect(stylesToRunProps(styles as Record<string, unknown>).highlight, name).toBe(name);
    }
  });
});

describe('highlight colours', () => {
  it('maps hex values to the nearest named colour', () => {
    expect(nearestHighlightName('#808080')).toBe('darkGray');
    expect(nearestHighlightName('#FF0000')).toBe('red');
    expect(nearestHighlightName('#FF0001')).toBe('red');
    expect(nearestHighlightName('fe0000')).toBe('red');
    expect(nearestHighlightName('yellow')).toBe('yellow');
    expect(nearestHighlightName('not a colour')).toBeUndefined();
  });

  it('normalises names and hex values to upper-case hex', () => {
    expect(highlightColorOf('lightGray')).toBe('#C0C0C0');
    expect(highlightColorOf('ff00aa')).toBe('#FF00AA');
    expect(highlightColorOf('#ff00aa')).toBe('#FF00AA');
    expect(highlightColorOf('nope')).toBeUndefined();
  });
});
