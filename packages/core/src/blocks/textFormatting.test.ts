/**
 * Font family, highlight, superscript and subscript marks: block JSON <-> ProseMirror round trip,
 * the superscript/subscript exclusion, and HTML parsing of font families.
 *
 * @module
 */

import { describe, expect, it } from 'vitest';

import { createSchema } from '../schema/createSchema';
import { firstFontFamily } from '../schema/marks/fontFamily';
import type { Block } from './types';
import { blocksToDoc, docToBlocks } from './index';

const schema = createSchema();

/** Text styles of the first text node of the first block. */
function stylesOf(block: Block | undefined): Record<string, unknown> {
  const item = block?.content?.[0];
  return item && 'styles' in item ? (item.styles as Record<string, unknown>) : {};
}

function paragraph(styles: Record<string, unknown>): Block {
  return {
    id: 'p-1',
    type: 'paragraph',
    props: {},
    content: [{ type: 'text', text: 'Formatted', styles }],
  } as Block;
}

describe('text formatting marks round trip through blocks', () => {
  it('keeps font family, highlight, superscript and subscript', () => {
    const block = paragraph({ fontFamily: 'Times New Roman', highlight: '#FF0000', superscript: true });
    const [out] = docToBlocks(blocksToDoc(schema, [block]));
    expect(stylesOf(out)).toEqual({ fontFamily: 'Times New Roman', highlight: '#FF0000', superscript: true });
  });

  it('keeps subscript on its own and drops nothing else', () => {
    const block = paragraph({ subscript: true, fontSize: 9 });
    const [out] = docToBlocks(blocksToDoc(schema, [block]));
    expect(stylesOf(out)).toEqual({ fontSize: 9, subscript: true });
  });

  it('creates the marks with their attributes', () => {
    const doc = blocksToDoc(schema, [paragraph({ fontFamily: 'Calibri', highlight: '#00FF00' })]);
    const text = doc.firstChild!.firstChild!;
    const family = text.marks.find((m) => m.type.name === 'fontFamily');
    const highlight = text.marks.find((m) => m.type.name === 'highlight');
    expect(family?.attrs.family).toBe('Calibri');
    expect(highlight?.attrs.color).toBe('#00FF00');
  });
});

describe('superscript and subscript are mutually exclusive', () => {
  it('replaces subscript when superscript is added', () => {
    const sup = schema.marks.superscript.create();
    const sub = schema.marks.subscript.create();
    const withSub = sub.addToSet([]);
    expect(sup.addToSet(withSub).map((m) => m.type.name)).toEqual(['superscript']);
  });

  it('replaces superscript when subscript is added', () => {
    const sup = schema.marks.superscript.create();
    const sub = schema.marks.subscript.create();
    expect(sub.addToSet(sup.addToSet([])).map((m) => m.type.name)).toEqual(['subscript']);
  });

  it('keeps one superscript when the same mark is added twice', () => {
    const sup = schema.marks.superscript.create();
    expect(sup.addToSet(sup.addToSet([])).map((m) => m.type.name)).toEqual(['superscript']);
  });
});

describe('HTML parsing', () => {
  it('reads the first family name from a CSS font-family value', () => {
    expect(firstFontFamily('"Liberation Serif", serif')).toBe('Liberation Serif');
    expect(firstFontFamily("'Calibri'")).toBe('Calibri');
    expect(firstFontFamily('Arial, sans-serif')).toBe('Arial');
    expect(firstFontFamily('  ')).toBe('');
  });

  it('maps a font-family style rule to the family attribute', () => {
    const rules = schema.marks.fontFamily.spec.parseDOM ?? [];
    const rule = rules.find((r) => 'style' in r && r.style === 'font-family');
    expect(rule && 'getAttrs' in rule).toBe(true);
    const getAttrs = (rule as unknown as { getAttrs: (value: string) => unknown }).getAttrs;
    expect(getAttrs('"Georgia", serif')).toEqual({ family: 'Georgia' });
    expect(getAttrs('  ')).toBe(false);
  });
});

describe('font size unit', () => {
  it('renders the size in points and reads pasted px as points', async () => {
    const { fontSizeMark, cssSizeToPt } = await import('../schema/marks/fontSize');
    const spec = fontSizeMark.toDOM!({ attrs: { size: 14 } } as never, true) as [string, Record<string, string>];
    expect(spec[1].style).toBe('font-size: 14pt;');
    expect(cssSizeToPt('16px')).toBe(12);
    expect(cssSizeToPt('11pt')).toBe(11);
    expect(cssSizeToPt('1.2em')).toBeNull();
  });
});
