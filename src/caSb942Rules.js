'use strict';

const fs = require('node:fs');
const path = require('node:path');

const HOSTED_GATEWAY_MCP_URL = 'https://us-compliance-api.tryouraitools.com/mcp';
const KEY_CLAIM_URL = 'https://us-compliance-api.tryouraitools.com/claim';
const KEY_CLAIM_API_URL = 'https://us-compliance-api.tryouraitools.com/v1/keys/claim';
const CREEM_SOLO_PASS_9_URL = 'https://www.creem.io/product/prod_34dKCEf27Tx4xWTisGufUx';
const CREEM_TEAM_PASS_49_URL = 'https://www.creem.io/product/prod_1CENIyBiLdpYRZkObnGTce';
const SOLO_GO_URL = 'https://us-compliance-api.tryouraitools.com/go/solo';
const TEAM_GO_URL = 'https://us-compliance-api.tryouraitools.com/go/team';
const WEB_TOOL_URL = 'https://tryouraitools.com/tools/california-sb942-ai-transparency-audit/?utm_source=vscode_mkt&utm_medium=ext&utm_campaign=ca_sb942_2027';

const TECHNICAL_DISCLAIMER =
  'Technical metadata/config conformance preflight only; not legal advice or statutory certification under Cal. Bus. & Prof. Code Sec. 22757.';

const MANAGER_EXPENSE_NOTE =
  'Quick AI compliance request: Ahead of the Jan 1, 2027 California SB 942 platform expansion (Bus. & Prof. Code Sec. 22757, up to $5,000/day per violation), I am auditing our C2PA/latent disclosure configs locally. Can I expense the $9 one-time 30d Solo Pass (1,000 live calls) or $49 one-time 90d Team Pass (up to 5 devs, 15,000 calls, zero auto-renew)? Instant PDF/VAT receipt via Creem included.';

function isSupportedFile(fp) {
  const base = path.basename(String(fp || '')).toLowerCase();
  return base.endsWith('.json') && /(sb942|c2pa|ai[-_]?transparen|provenance)/i.test(base);
}

function extractCheckoutId(raw) {
  const t = String(raw || '').trim();
  if (/^ch_[a-zA-Z0-9_-]{6,120}$/.test(t)) return t;
  const q = t.match(/[?&]checkout_?id=(ch_[a-zA-Z0-9_-]{6,120})/i);
  if (q) return q[1];
  const p = t.match(/\/(ch_[a-zA-Z0-9_-]{6,120})(?:[/?#]|$)/);
  return p ? p[1] : null;
}

function formatAllowance(tier, count) {
  const term = { starter_pass: '30 days', team_pass_90d: '90 days' }[tier] || 'month';
  return Number.isSafeInteger(count) && count > 0 ? `${count.toLocaleString('en-US')} calls / ${term}` : 'see plan limits';
}

function scanFileContent(filePath, content) {
  const rawText = String(content || '');
  let obj;
  try { obj = JSON.parse(rawText); } catch {
    return { findings: [{ code: 'SB942_JSON_PARSE_ERROR', severity: 'HIGH', citation: 'JSON Syntax', filePath, line: 1, detail: 'Invalid JSON syntax in AI transparency manifest.' }] };
  }
  const m = obj?.['x-ca-sb942'] || obj?.caSb942 || obj?.c2pa || obj || {};
  const findings = [];
  if (!m.latentDisclosure && !m.c2paManifestEnabled && !m.c2pa) {
    findings.push({ code: 'SB942_MISSING_LATENT_DISCLOSURE', severity: 'CRITICAL', citation: 'Cal. B&P Sec. 22757.2(b)', filePath, line: 1, detail: 'Missing machine-readable latent provenance disclosure (e.g. C2PA manifest).' });
  }
  const fields = Array.isArray(m.latentFields) ? m.latentFields.map((x) => String(x).toLowerCase()) : [];
  for (const req of ['provider', 'model', 'timestamp']) {
    if (fields.length > 0 && !fields.some((f) => f.includes(req))) {
      findings.push({ code: `SB942_MISSING_LATENT_${req.toUpperCase()}`, severity: 'HIGH', citation: 'Cal. B&P Sec. 22757.2(b)', filePath, line: 1, detail: `latentFields omits "${req}" metadata.` });
    }
  }
  if (m.manifestDisclosureOption === false || (m.manifestDisclosureOption === undefined && m.visibleDisclosureOption === undefined)) {
    findings.push({ code: 'SB942_MISSING_MANIFEST_OPTION', severity: 'HIGH', citation: 'Cal. B&P Sec. 22757.2(a)', filePath, line: 1, detail: 'Missing visible (manifest) AI disclosure option flag.' });
  }
  const detUrl = String(m.detectionToolUrl || m.verificationToolUrl || '').trim();
  if (!detUrl) {
    findings.push({ code: 'SB942_MISSING_DETECTION_TOOL', severity: 'CRITICAL', citation: 'Cal. B&P Sec. 22757.1', filePath, line: 1, detail: 'Missing free public AI provenance detection tool URL.' });
  } else if (!/^https:\/\//i.test(detUrl)) {
    findings.push({ code: 'SB942_DETECTION_TOOL_HTTPS_REQUIRED', severity: 'HIGH', citation: 'Cal. B&P Sec. 22757.1', filePath, line: 1, detail: `detectionToolUrl (${detUrl}) must use HTTPS.` });
  }
  if (m.stripsProvenanceMetadata === true || m.allowMetadataRemoval === true) {
    findings.push({ code: 'SB942_PROVENANCE_STRIPPING_RISK', severity: 'CRITICAL', citation: 'Cal. B&P Sec. 22757.2 / AB 853', filePath, line: 1, detail: 'Config permits stripping C2PA/latent provenance metadata.' });
  }
  if (m.detectionToolChargesFee === true) {
    findings.push({ code: 'SB942_DETECTION_TOOL_MUST_BE_FREE', severity: 'HIGH', citation: 'Cal. B&P Sec. 22757.1', filePath, line: 1, detail: 'AI provenance detection tool must be free of charge.' });
  }
  return { findings };
}

function walkWorkspace(rootDir, maxDepth = 3, depth = 0, out = []) {
  if (!rootDir || depth > maxDepth || !fs.existsSync(rootDir)) return out;
  let entries = [];
  try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    if (['node_modules', '.git', 'dist', 'build', '.venv'].includes(ent.name)) continue;
    const full = path.join(rootDir, ent.name);
    if (ent.isDirectory()) walkWorkspace(full, maxDepth, depth + 1, out);
    else if (ent.isFile() && isSupportedFile(full)) out.push(full);
  }
  return out;
}

function summarizeAudit(scannedFiles, findings) {
  return {
    standard: 'California AI Transparency Act (SB 942 / Cal. B&P Sec. 22757)',
    disclaimer: TECHNICAL_DISCLAIMER,
    scannedFiles,
    findings,
    metrics: {
      criticalCount: findings.filter((f) => f.severity === 'CRITICAL').length,
      highCount: findings.filter((f) => f.severity === 'HIGH').length,
      warnCount: findings.filter((f) => f.severity === 'WARN').length,
    },
  };
}

function scanWorkspace(rootDir) {
  const files = walkWorkspace(rootDir);
  const findings = [];
  for (const fp of files) {
    try { findings.push(...scanFileContent(fp, fs.readFileSync(fp, 'utf8')).findings); } catch {}
  }
  return summarizeAudit(files, findings);
}

function buildSarifReport(audit, rootDir = '') {
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'CA SB 942 AI Transparency & C2PA Linter', version: require('../package.json').version, informationUri: WEB_TOOL_URL } },
      results: (audit.findings || []).map((f) => ({
        ruleId: f.code,
        level: f.severity === 'CRITICAL' || f.severity === 'HIGH' ? 'error' : 'warning',
        message: { text: `[${f.citation}] ${f.detail}` },
        locations: [{ physicalLocation: { artifactLocation: { uri: rootDir && f.filePath ? path.relative(rootDir, f.filePath).replace(/\\/g, '/') : f.filePath || 'workspace' }, region: { startLine: Math.max(1, Number(f.line || 1)) } } }],
      })),
    }],
  };
}

function buildMarkdownReport(audit) {
  const m = audit.metrics;
  const rows = (audit.findings || []).map((f) => `| ${f.severity} | \`${f.code}\` | ${f.citation} | ${path.basename(f.filePath || 'workspace')}:${f.line || 1} | ${f.detail} |`);
  return [
    '# CA SB 942 AI Transparency & C2PA Preflight Report',
    '',
    '- **Rollout**: **Aug 2, 2026** (GenAI providers) | **Jan 1, 2027** (large online platforms / model hosts)',
    `- **Findings**: ${m.criticalCount} CRITICAL | ${m.highCount} HIGH | ${m.warnCount} WARN`,
    '',
    rows.length === 0 ? 'No CA SB 942 C2PA or disclosure issues detected locally.' : ['| Severity | Rule | Citation | Location | Detail |', '| :--- | :--- | :--- | :--- | :--- |', ...rows].join('\n'),
    '',
    `> ${TECHNICAL_DISCLAIMER}`,
    '',
    `- **Web Audit**: ${WEB_TOOL_URL}`,
    `- **30-Day Solo Pass ($9 one-time, zero auto-renew)**: ${CREEM_SOLO_PASS_9_URL}`,
    `- **90-Day Team Pass ($49 one-time, 15,000 calls, zero auto-renew)**: ${CREEM_TEAM_PASS_49_URL}`,
    `- **Claim Key**: ${KEY_CLAIM_URL}`,
    '',
  ].join('\n');
}

module.exports = {
  HOSTED_GATEWAY_MCP_URL, KEY_CLAIM_URL, KEY_CLAIM_API_URL, CREEM_SOLO_PASS_9_URL, CREEM_TEAM_PASS_49_URL,
  SOLO_GO_URL, TEAM_GO_URL,
  WEB_TOOL_URL, TECHNICAL_DISCLAIMER, MANAGER_EXPENSE_NOTE,
  isSupportedFile, extractCheckoutId, formatAllowance, scanFileContent, scanWorkspace, summarizeAudit,
  buildSarifReport, buildMarkdownReport,
};
