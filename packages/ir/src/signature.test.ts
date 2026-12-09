/**
 * Tests for the stable signatures used by DOCX splice export.
 */
import { describe, expect, it } from 'vitest';

import { blockSignature, hashPackage, imageSignature, paragraphStructureSignature, stableStringify } from './signature';
import type { IRBlock, IRInline, IRTable } from './types';

describe('stableStringify', () => {
  it('sorts keys, drops undefined members and skips provenance at every depth', () => {
    expect(stableStringify({ b: 1, a: undefined, c: [{ y: 2, x: 1, source: { blockId: 'z' } }] })).toBe('{"b":1,"c":[{"x":1,"y":2}]}');
  });

  it('skips the keys it is given', () => {
    expect(stableStringify({ id: 'a', n: 1 }, new Set(['id']))).toBe('{"n":1}');
  });
});

describe('blockSignature', () => {
  const table = (text: string): IRTable => ({
    type: 'table',
    props: { styleId: 'TableGrid' },
    grid: [4500],
    rows: [
      {
        props: {},
        cells: [{ props: { gridSpan: 1, id: 'volatile-1' }, blocks: [{ type: 'paragraph', props: {}, runs: [{ type: 'run', text, props: {} }] }] }],
      },
    ],
  });

  it('ignores provenance and generated ids', () => {
    const a = table('x');
    const b = table('x');
    b.source = { blockType: 'table', blockId: 'tbl-2' };
    (b.rows[0].cells[0].props as { id?: string }).id = 'volatile-2';
    expect(blockSignature(a)).toBe(blockSignature(b));
  });

  it('changes when cell text changes', () => {
    expect(blockSignature(table('x'))).not.toBe(blockSignature(table('y')));
  });

  it('uses the XML of a passthrough and a hash of an image source', () => {
    expect(blockSignature({ type: 'passthrough', xml: '<w:sdt/>' })).not.toBe(blockSignature({ type: 'passthrough', xml: '<w:sdt/>x' }));
    const image: IRBlock = { type: 'image', src: 'data:image/png;base64,AAAA', widthPt: 12.001 };
    expect(blockSignature(image)).toBe(imageSignature({ ...image, widthPt: 12 }));
    expect(blockSignature(image)).not.toBe(blockSignature({ ...image, src: 'data:image/png;base64,BBBB' }));
  });
});

describe('paragraphStructureSignature', () => {
  it('changes when a link or a revision is added, but not when text changes', () => {
    const plain: IRInline[] = [{ type: 'run', text: 'Hello', props: {} }];
    const linked: IRInline[] = [{ type: 'run', text: 'Hello', props: {}, link: { href: 'https://example.test' } }];
    const edited: IRInline[] = [{ type: 'run', text: 'Hi there', props: {} }];
    expect(paragraphStructureSignature(plain)).not.toBe(paragraphStructureSignature(linked));
    expect(paragraphStructureSignature(plain)).toBe(paragraphStructureSignature(edited));
  });
});

describe('hashPackage', () => {
  it('returns the SHA-256 of the bytes as lowercase hex', async () => {
    expect(await hashPackage(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
