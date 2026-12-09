/**
 * Serves the measurement fonts fetched by `pnpm --filter @amusendame/beakblock-layout fetch-fonts`
 * (packages/layout/fonts, not committed) so the Office SOP demo can load them with `loadFontMeasurer`.
 * Only plain `.ttf` names from that folder are served. Returns 404 when the fonts were not fetched.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

const FONT_DIR = path.resolve(process.cwd(), '../../packages/layout/fonts');
const SAFE_NAME = /^[A-Za-z0-9-]+\.ttf$/;

export async function GET(_request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!SAFE_NAME.test(file)) return new Response('Not found', { status: 404 });
  try {
    const bytes = await readFile(path.join(FONT_DIR, file));
    return new Response(new Uint8Array(bytes), {
      headers: { 'content-type': 'font/ttf', 'cache-control': 'public, max-age=3600' },
    });
  } catch {
    return new Response('Font not fetched. Run: pnpm --filter @amusendame/beakblock-layout fetch-fonts', { status: 404 });
  }
}
