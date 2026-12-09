#!/usr/bin/env node
/**
 * Downloads the metric-compatible fonts named in ADR-6 into `packages/layout/fonts/`.
 *
 * - Carlito (Calibri) and Caladea (Cambria): SIL Open Font License 1.1, from the Google Fonts
 *   and googlefonts/caladea repositories, pinned to a commit.
 * - Liberation Sans, Serif and Mono (Arial, Times New Roman, Courier New): SIL Open Font
 *   License 1.1, from the 2.1.5 release tarball of liberationfonts/liberation-fonts.
 *
 * Every download is checked against a SHA-256 pinned below. A mismatch deletes the file and
 * fails. A file without a pinned hash is kept, its hash is printed, and it is reported as
 * unverified: copy the printed hash into `PINNED_SHA256` to pin it.
 *
 * The font files are not committed (see `fonts/.gitignore`). The licence texts and
 * `fonts/LICENSES.md` are written next to them.
 *
 * Usage: `pnpm --filter @amusendame/beakblock-layout fetch-fonts [--force]`
 *
 * Only Node built-ins are used. Liberation is extracted with the system `tar`, with the
 * tarball hash checked first and only the four needed members extracted.
 *
 * @module
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const FONT_DIR = join(PACKAGE_DIR, 'fonts');
const FORCE = process.argv.includes('--force');

/** Upstream commits, so the URLs do not move under the pinned hashes. */
const GOOGLE_FONTS_COMMIT = '1179807583d55291a13604e30b6affd988d08bb4';
const CALADEA_COMMIT = '336a529cfad3d103d6527752686f8331d13e820a';
const LIBERATION_TAG = '2.1.5';
const LIBERATION_TARBALL_URL =
  'https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz';
const LIBERATION_TARBALL_DIR = 'liberation-fonts-ttf-2.1.5';

/**
 * SHA-256 of each file, printed on first download. Add a hash here to pin it; leave it out
 * and the file is kept but reported as unverified.
 */
const PINNED_SHA256 = {
  'Carlito-Regular.ttf': 'f6418f708baede9789daef5d458c0f53d2a888af9820e8062934e504fedc6595',
  'Carlito-Bold.ttf': 'bb5d20f79b82599ec72983597437373a80f2d2085fa91fc144fd74e876a594db',
  'Carlito-Italic.ttf': '0b019225e58d702bfedcbd35c21696769f8ee115cb6343f84c2f240312450d1c',
  'Carlito-BoldItalic.ttf': 'b32928186c119599e03ca6a1ffc680fdcb7fac95772f4b95d989cf6cd3861517',
  'Caladea-Regular.ttf': 'f1e899278b7b4491aba5b6a8253c4b04c050cc59b21865be5c37559a775153cd',
  'Caladea-Bold.ttf': 'ae3cb2dcbc925809dd29d2a44e9802211cab66be541bacbfc9c08c74b27c3742',
  'Caladea-Italic.ttf': '4359a8e24f748b6447b1ff6d7a174febe70961d29f8bb8634b56dacd740a3deb',
  'Caladea-BoldItalic.ttf': 'ccabaa7b7e2fdf253d2b1a5fa699dd8a3df8d835a9eb285ad82631a677eb76c0',
  'LiberationSans-Regular.ttf': '76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8',
  'LiberationSans-Bold.ttf': '788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173',
  'LiberationSans-Italic.ttf': 'e5bae5c4cde31f22142753855f4f8fb86da6ff39955ed3c0a11248b0d16948b0',
  'LiberationSans-BoldItalic.ttf': '698da70fc191cc5f33ad4d6d3fe830fe4624b898ea2e3169955928b7c491f1ee',
  'LiberationSerif-Regular.ttf': '058ea80864aef09a23f45cbec2bb5400bc3dfbdea01c3f10538a21fcb497fb74',
  'LiberationSerif-Bold.ttf': 'd754ba427cfe0bca54ae052384baa8f842da5bd6550ad4da024ac441e7a7d5ce',
  'LiberationSerif-Italic.ttf': '0e3dea9f8d613e006ccfa62201f33e265d19167bd0907725c3e145368b04fc2e',
  'LiberationSerif-BoldItalic.ttf': 'f17db8af71e24d2066b587546021d4f0b296be389512b658dec3c09affeb11a7',
  'LiberationMono-Regular.ttf': 'f2b83c763e8afd21709333370bed4774337fae82267937e2b5aea7e2fbd922c1',
  'LiberationMono-Bold.ttf': 'bd62a0672d0b9b6710b01df434c80ad54fa5f0835207eb7b17b7a761463067bb',
  'LiberationMono-Italic.ttf': '605c01c711b44480a7508d349dfbf3264e81fa43d69e61cfa7d10b86e764c4d1',
  'LiberationMono-BoldItalic.ttf': '79451f3c09fe25116098853b7a2ca6e2436220ccc11af022979adbcf195be130',
  'licenses/Carlito-OFL.txt': '58402f82a7c332a700294988fe7554fbb0a63a8d27ccc1ee3bbc640311990a00',
  'licenses/Caladea-OFL.txt': 'ccdab61d371d8c8683a128a92cd7d498dbdb1d37689f7cb21f1bf6b16658d213',
  'licenses/Liberation-LICENSE.txt': '93fed46019c38bbe566b479d22148e2e8a1e85ada614accb0211c37b2c61c19b',
  'liberation-tarball': '7191c669bf38899f73a2094ed00f7b800553364f90e2637010a69c0e268f25d0',
};

/** Fonts from the Google Fonts repository and the Caladea repository. */
const DIRECT_FILES = [
  {
    family: 'Carlito',
    url: (name) => `https://raw.githubusercontent.com/google/fonts/${GOOGLE_FONTS_COMMIT}/ofl/carlito/${name}`,
    files: ['Carlito-Regular.ttf', 'Carlito-Bold.ttf', 'Carlito-Italic.ttf', 'Carlito-BoldItalic.ttf'],
    licence: { name: 'Carlito-OFL.txt', url: `https://raw.githubusercontent.com/google/fonts/${GOOGLE_FONTS_COMMIT}/ofl/carlito/OFL.txt` },
    source: `https://github.com/google/fonts/tree/${GOOGLE_FONTS_COMMIT}/ofl/carlito`,
  },
  {
    family: 'Caladea',
    url: (name) => `https://raw.githubusercontent.com/googlefonts/caladea/${CALADEA_COMMIT}/fonts/ttf/${name}`,
    files: ['Caladea-Regular.ttf', 'Caladea-Bold.ttf', 'Caladea-Italic.ttf', 'Caladea-BoldItalic.ttf'],
    licence: { name: 'Caladea-OFL.txt', url: `https://raw.githubusercontent.com/googlefonts/caladea/${CALADEA_COMMIT}/OFL.txt` },
    source: `https://github.com/googlefonts/caladea/tree/${CALADEA_COMMIT}/fonts/ttf`,
  },
];

const LIBERATION = {
  family: 'Liberation (Sans, Serif, Mono)',
  files: [
    'LiberationSans-Regular.ttf',
    'LiberationSans-Bold.ttf',
    'LiberationSans-Italic.ttf',
    'LiberationSans-BoldItalic.ttf',
    'LiberationSerif-Regular.ttf',
    'LiberationSerif-Bold.ttf',
    'LiberationSerif-Italic.ttf',
    'LiberationSerif-BoldItalic.ttf',
    'LiberationMono-Regular.ttf',
    'LiberationMono-Bold.ttf',
    'LiberationMono-Italic.ttf',
    'LiberationMono-BoldItalic.ttf',
  ],
  licence: {
    name: 'Liberation-LICENSE.txt',
    url: `https://raw.githubusercontent.com/liberationfonts/liberation-fonts/${LIBERATION_TAG}/LICENSE`,
  },
  source: `https://github.com/liberationfonts/liberation-fonts/releases/tag/${LIBERATION_TAG}`,
};

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function pinnedFor(name) {
  return PINNED_SHA256[name] ?? null;
}

/** Downloads `url`, returning the bytes. Fails on any non-2xx response. */
async function download(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error(`GET ${url} failed with HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Writes `bytes` to `FONT_DIR/name` after checking the pinned hash. Returns the status line.
 * Throws on a mismatch, and removes the bad file first.
 */
function store(name, bytes) {
  const actual = sha256(bytes);
  const pinned = pinnedFor(name);
  const target = join(FONT_DIR, name);
  mkdirSync(dirname(target), { recursive: true });
  if (pinned && actual !== pinned) {
    throw new Error(`${name}: SHA-256 ${actual} does not match the pinned ${pinned}`);
  }
  writeFileSync(target, bytes);
  return pinned ? `ok (sha256 verified)` : `UNVERIFIED, no pinned hash. sha256 ${actual}`;
}

/** Status for a file that is already on disk: verified, or unverified with its hash printed. */
function presentStatus(name) {
  const actual = sha256(readFileSync(join(FONT_DIR, name)));
  return pinnedFor(name) ? 'present (sha256 verified)' : `present, UNVERIFIED, no pinned hash. sha256 ${actual}`;
}

/** Returns true when the file exists and (if pinned) its hash matches. */
function isCurrent(name) {
  const target = join(FONT_DIR, name);
  if (!existsSync(target)) return false;
  const pinned = pinnedFor(name);
  return !pinned || sha256(readFileSync(target)) === pinned;
}

async function fetchDirect(entry, report) {
  for (const name of entry.files) {
    if (!FORCE && isCurrent(name)) {
      report.push([name, presentStatus(name)]);
      continue;
    }
    const bytes = await download(entry.url(name));
    report.push([name, store(name, bytes)]);
  }
}

async function fetchLiberation(report) {
  const needed = LIBERATION.files;
  if (!FORCE && needed.every((name) => isCurrent(name))) {
    for (const name of needed) report.push([name, presentStatus(name)]);
    return;
  }
  const workDir = mkdtempSync(join(tmpdir(), 'beakblock-liberation-'));
  try {
    const tarball = join(workDir, 'liberation.tar.gz');
    const bytes = await download(LIBERATION_TARBALL_URL);
    const actual = sha256(bytes);
    const pinned = pinnedFor('liberation-tarball');
    if (pinned && actual !== pinned) throw new Error(`liberation tarball: SHA-256 ${actual} does not match the pinned ${pinned}`);
    writeFileSync(tarball, bytes);
    const extract = join(workDir, 'extract');
    mkdirSync(extract);
    const members = needed.map((name) => `${LIBERATION_TARBALL_DIR}/${name}`);
    // execFileSync with an argument array: no shell, and only the named members are extracted.
    execFileSync('tar', ['-xzf', tarball, '-C', extract, ...members], { stdio: 'pipe' });
    for (const name of needed) {
      const from = join(extract, LIBERATION_TARBALL_DIR, name);
      if (!existsSync(from)) throw new Error(`liberation tarball did not contain ${name}`);
      const data = readFileSync(from);
      const status = store(name, data);
      report.push([name, status]);
    }
    report.push(['liberation tarball sha256', actual + (pinned ? ' (verified)' : ' (unverified)')]);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

async function fetchLicence(entry, report) {
  const name = `licenses/${entry.name}`;
  if (!FORCE && isCurrent(name)) {
    report.push([name, presentStatus(name)]);
    return;
  }
  report.push([name, store(name, await download(entry.url))]);
}

function writeLicencesMarkdown() {
  const lines = [
    '# Font licences',
    '',
    'These fonts are used by `@amusendame/beakblock-layout` to measure text (ADR-6). They are fetched',
    'by `pnpm --filter @amusendame/beakblock-layout fetch-fonts` and are not committed to git.',
    '',
    '| Family | Files | Licence | Source |',
    '|---|---|---|---|',
    `| Carlito (Calibri-compatible) | Carlito-Regular, -Bold, -Italic, -BoldItalic (.ttf) | SIL Open Font License 1.1, see \`licenses/Carlito-OFL.txt\` | ${DIRECT_FILES[0].source} |`,
    `| Caladea (Cambria-compatible) | Caladea-Regular, -Bold, -Italic, -BoldItalic (.ttf) | SIL Open Font License 1.1, see \`licenses/Caladea-OFL.txt\` | ${DIRECT_FILES[1].source} |`,
    `| Liberation Sans, Serif, Mono (Arial, Times New Roman, Courier New) | 12 .ttf files | SIL Open Font License 1.1, see \`licenses/Liberation-LICENSE.txt\` | ${LIBERATION.source} |`,
    '',
    'The Liberation LICENSE file (release 2.1.5, stored as `licenses/Liberation-LICENSE.txt`) states the',
    'SIL Open Font License 1.1. The Carlito and Caladea OFL texts are stored alongside it.',
    '',
    'Under the OFL the licence text must accompany any redistribution of the font files, so keep',
    '`licenses/` with the `.ttf` files whenever they are copied into a distribution. The files here are',
    'unmodified upstream binaries. The OFL reserves font names for some of these families; a modified',
    'version must not reuse them.',
    '',
  ];
  writeFileSync(join(FONT_DIR, 'LICENSES.md'), lines.join('\n'));
}

async function main() {
  mkdirSync(FONT_DIR, { recursive: true });
  writeFileSync(join(FONT_DIR, '.gitignore'), '# Font binaries are fetched, not committed (see LICENSES.md).\n*.ttf\n');

  const report = [];
  for (const entry of DIRECT_FILES) {
    await fetchDirect(entry, report);
    await fetchLicence(entry.licence, report);
  }
  await fetchLiberation(report);
  await fetchLicence(LIBERATION.licence, report);
  writeLicencesMarkdown();

  const width = Math.max(...report.map(([name]) => name.length));
  for (const [name, status] of report) console.log(`${name.padEnd(width)}  ${status}`);

  const unverified = report.filter(([, status]) => status.startsWith('UNVERIFIED')).length;
  if (unverified > 0) {
    console.log(`\n${unverified} file(s) have no pinned SHA-256. Copy the hashes above into PINNED_SHA256 in scripts/fetch-fonts.mjs.`);
  }
  console.log(`\nFonts are in ${FONT_DIR}`);
}

main().catch((error) => {
  console.error(`fetch-fonts: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
