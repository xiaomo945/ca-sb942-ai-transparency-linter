import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { TECHNICAL_DISCLAIMER, buildMarkdownReport, buildSarifReport, scanFileContent, summarizeAudit } = require('../src/caSb942Rules.js');
const { resolveSafePath, runCli } = require('../src/cli.js');

test('catches missing latent C2PA, manifest option, non-HTTPS detection URL, fee, and stripping', () => {
  const bad = JSON.stringify({ latentDisclosure: false, detectionToolUrl: 'http://verify.example.org', stripsProvenanceMetadata: true, detectionToolChargesFee: true, latentFields: ['provider'] });
  const codes = new Set(scanFileContent('ai-transparency.json', bad).findings.map((f) => f.code));
  for (const c of ['SB942_MISSING_LATENT_DISCLOSURE', 'SB942_MISSING_LATENT_MODEL', 'SB942_MISSING_LATENT_TIMESTAMP', 'SB942_MISSING_MANIFEST_OPTION', 'SB942_DETECTION_TOOL_HTTPS_REQUIRED', 'SB942_PROVENANCE_STRIPPING_RISK', 'SB942_DETECTION_TOOL_MUST_BE_FREE']) {
    assert.ok(codes.has(c), `Missing ${c}`);
  }
});

test('passes compliant CA SB 942 C2PA manifest and enforces redlines', () => {
  const ok = JSON.stringify({ latentDisclosure: true, latentFields: ['provider', 'model', 'timestamp'], manifestDisclosureOption: true, detectionToolUrl: 'https://verify.example.org/c2pa', stripsProvenanceMetadata: false, detectionToolChargesFee: false });
  assert.equal(scanFileContent('c2pa-sb942.json', ok).findings.length, 0);
  fs.mkdirSync('E:\\Temp', { recursive: true });
  const tmp = fs.mkdtempSync('E:\\Temp\\sb942-test-');
  try {
    fs.writeFileSync(path.join(tmp, 'sb942.json'), '{}');
    assert.throws(() => resolveSafePath(tmp, '../bad.sarif'), /inside target workspace/);
    const cli = runCli({ dir: tmp, sarif: '.ca-sb942/report.sarif.json', failOnCritical: true });
    assert.equal(cli.ok, false);
    assert.equal(buildSarifReport(summarizeAudit(['sb942.json'], cli.audit.findings)).version, '2.1.0');
    assert.ok(buildMarkdownReport(cli.audit).includes(TECHNICAL_DISCLAIMER));
    const root = path.resolve(import.meta.dirname, '..');
    const rx = new RegExp(['perm'+'anent','life'+'time','for'+'ever',['useaitools','me'].join('\\.'),'pay'+'pal','workers\\.dev','prod_4jslo','5/day','5 free','\\u2014'].join('|'), 'i');
    for (const rel of ['package.json','README.md','CHANGELOG.md','src/caSb942Rules.js','src/extension.js','src/cli.js']) assert.equal(rx.test(fs.readFileSync(path.join(root, rel), 'utf8')), false, `Redline in ${rel}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
