'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const {
  CREEM_SOLO_PASS_9_URL, CREEM_TEAM_PASS_49_URL, SOLO_GO_URL, TEAM_GO_URL, HOSTED_GATEWAY_MCP_URL, KEY_CLAIM_API_URL, KEY_CLAIM_URL,
  MANAGER_EXPENSE_NOTE, TECHNICAL_DISCLAIMER, buildMarkdownReport, buildSarifReport, extractCheckoutId,
  formatAllowance, isSupportedFile, scanFileContent, scanWorkspace, summarizeAudit,
} = require('./caSb942Rules');

const SECRET_KEY_ID = 'caSb942Linter.bearerKey';
async function claimKey(raw) {
  const cid = extractCheckoutId(raw);
  if (!cid) throw new Error('Invalid Creem checkout ID.');
  const res = await fetch(KEY_CLAIM_API_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ checkout_id: cid }) });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok || !data?.apiKey) throw new Error(`Activation failed (${data?.error || 'HTTP_' + res.status})`);
  return { apiKey: String(data.apiKey), tier: String(data.tier || 'starter_pass'), monthlyQuota: Number(data.monthlyQuota || 0) };
}
class SbItem extends vscode.TreeItem { constructor(label, desc = '', cmd = undefined) { super(label, vscode.TreeItemCollapsibleState.None); this.description = desc; this.command = cmd; } }
class SbTree {
  constructor() { this._e = new vscode.EventEmitter(); this.onDidChangeTreeData = this._e.event; this.lastAudit = null; this.hasKey = false; }
  refresh(a, k) { this.lastAudit = a; this.hasKey = Boolean(k); this._e.fire(); }
  getTreeItem(e) { return e; }
  getChildren(e) {
    if (e) return [];
    const items = [
      new SbItem(this.hasKey ? 'Tier: KEY SAVED' : 'Tier: FREE (Local + 2 live calls/day per IP)', this.hasKey ? 'Click to update' : 'Unlock $9 Solo / $49 Team', { command: this.hasKey ? 'caSb942Linter.activateKey' : 'caSb942Linter.openUpgrade', title: 'Plan' }),
      new SbItem('Scan Local SB 942 / C2PA JSON', 'Latent, manifest & detection URL checks', { command: 'caSb942Linter.scanWorkspace', title: 'Scan' }),
      new SbItem('Run Hosted Preflight (2/day IP)', 'Via us-compliance-api.tryouraitools.com', { command: 'caSb942Linter.verifyLiveGateway', title: 'Verify' }),
      new SbItem('Export SARIF 2.1.0 & Report', this.hasKey ? 'Writes .ca-sb942/' : 'Requires $9 Solo or $49 Team Pass', { command: 'caSb942Linter.exportSarifReport', title: 'Export' }),
    ];
    if (this.lastAudit) {
      const m = this.lastAudit.metrics;
      items.push(new SbItem(`Summary: ${m.criticalCount} CRIT / ${m.highCount} HIGH`, `${this.lastAudit.scannedFiles.length} file(s)`));
      for (const f of this.lastAudit.findings.slice(0, 25)) items.push(new SbItem(`[${f.severity}] ${f.code}`, `${f.citation}: ${f.detail}`, f.filePath && fs.existsSync(f.filePath) ? { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(f.filePath)] } : undefined));
    }
    return items;
  }
}
function publish(col, audit) {
  col.clear();
  const byFile = new Map();
  for (const f of audit.findings || []) {
    if (!f.filePath) continue;
    if (!byFile.has(f.filePath)) byFile.set(f.filePath, []);
    const d = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 120), `[${f.code} · ${f.citation}] ${f.detail}`, vscode.DiagnosticSeverity.Error);
    d.source = 'CA SB 942 Linter';
    byFile.get(f.filePath).push(d);
  }
  for (const [fp, list] of byFile.entries()) col.set(vscode.Uri.file(fp), list);
}
async function showUpgrade() {
  const p = await vscode.window.showQuickPick([
    { label: '30-Day Solo Pass ($9 one-time via Creem)', description: '1,000 live calls / 30 days, zero auto-renew, PDF/VAT receipt', url: CREEM_SOLO_PASS_9_URL },
    { label: '90-Day Team Pass ($49 one-time via Creem)', description: 'Up to 5 devs, 15,000 calls / 90 days, shared across 5 Track B gateways', url: CREEM_TEAM_PASS_49_URL },
    { label: 'Copy Manager Expense Note', description: '2-line expense note', action: 'expense' },
    { label: 'Claim Bearer Key Online', description: 'Verify Creem checkout_id', url: KEY_CLAIM_URL },
  ], { placeHolder: 'CA SB 942 AI Transparency Linter - zero auto-renew' });
  if (p?.action === 'expense') await vscode.commands.executeCommand('caSb942Linter.copyExpenseNote');
  else if (p?.url) vscode.env.openExternal(vscode.Uri.parse(p.url));
}
function activate(context) {
  const col = vscode.languages.createDiagnosticCollection('ca-sb942-ai-transparency-linter');
  const tree = new SbTree();
  vscode.window.registerTreeDataProvider('caSb942LinterView', tree);
  context.subscriptions.push(col);
  async function runScan() {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || '';
    let audit = root ? scanWorkspace(root) : summarizeAudit([], []);
    if (audit.scannedFiles.length === 0) {
      const doc = vscode.window.activeTextEditor?.document;
      if (doc?.uri?.scheme === 'file' && isSupportedFile(doc.uri.fsPath)) audit = summarizeAudit([doc.uri.fsPath], scanFileContent(doc.uri.fsPath, doc.getText()).findings);
    }
    const key = await context.secrets.get(SECRET_KEY_ID);
    publish(col, audit); tree.refresh(audit, Boolean(key));
    return { audit, root, key };
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('caSb942Linter.scanWorkspace', async () => { const { audit } = await runScan(); vscode.window.showInformationMessage(`CA SB 942 Linter: ${audit.metrics.criticalCount} CRIT / ${audit.metrics.highCount} HIGH across ${audit.scannedFiles.length} file(s). ${TECHNICAL_DISCLAIMER}`); }),
    vscode.commands.registerCommand('caSb942Linter.copyExpenseNote', async () => { await vscode.env.clipboard.writeText(MANAGER_EXPENSE_NOTE); vscode.window.showInformationMessage('Copied 2-line Manager Expense Note (Creem PDF/VAT receipt, zero auto-renew).'); }),
    vscode.commands.registerCommand('caSb942Linter.openUpgrade', showUpgrade),
    vscode.commands.registerCommand('caSb942Linter.activateKey', async () => {
      const raw = await vscode.window.showInputBox({ prompt: 'Paste Creem Checkout ID (ch_...) or Bearer Key (huc_...)', password: true });
      if (!raw?.trim()) return;
      const val = raw.trim();
      if (extractCheckoutId(val)) {
        try { const c = await claimKey(val); await context.secrets.store(SECRET_KEY_ID, c.apiKey); await runScan(); vscode.window.showInformationMessage(`Activated (${c.tier.toUpperCase()} - ${formatAllowance(c.tier, c.monthlyQuota)}).`); }
        catch (err) { vscode.window.showErrorMessage(`Activation failed: ${err.message}`); }
        return;
      }
      await context.secrets.store(SECRET_KEY_ID, val); await runScan(); vscode.window.showInformationMessage('Saved CA SB 942 Bearer key.');
    }),
    vscode.commands.registerCommand('caSb942Linter.verifyLiveGateway', async () => {
      const { audit, key } = await runScan();
      const fp = audit.scannedFiles[0];
      if (!fp) { vscode.window.showInformationMessage('Open a *sb942*.json / *c2pa*.json / *ai-transparency*.json manifest first.'); return; }
      const headers = { 'Content-Type': 'application/json' }; if (key) headers.Authorization = `Bearer ${key}`;
      try {
        const res = await fetch(HOSTED_GATEWAY_MCP_URL, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 'sb-1', method: 'tools/call', params: { name: 'ca-sb942-ai-transparency-audit', arguments: { fileName: path.basename(fp), content: fs.readFileSync(fp, 'utf8').slice(0, 65000) } } }) });
        if (res.status === 402 || res.status === 429) {
          const body = await res.json().catch(() => null);
          const msg = (body && typeof body.message === 'string' && body.message.trim())
            ? body.message.trim().slice(0, 220)
            : (key ? 'Hosted request limited. Check plan quota.' : 'Daily free limit reached (2 free calls/day per IP). Unlock $9 30d Solo or $49 90d Team Pass (zero auto-renew).');
          const choice = await vscode.window.showWarningMessage(
            msg,
            'Get $9 Solo Pass (30d)',
            'Get $49 Team Pass (90d)',
            'Activate Key'
          );
          if (choice === 'Get $9 Solo Pass (30d)') vscode.env.openExternal(vscode.Uri.parse(SOLO_GO_URL));
          else if (choice === 'Get $49 Team Pass (90d)') vscode.env.openExternal(vscode.Uri.parse(TEAM_GO_URL));
          else if (choice === 'Activate Key') await vscode.commands.executeCommand('caSb942Linter.activateKey');
          return;
        }
        vscode.window.showInformationMessage(`Hosted CA SB 942 check completed (HTTP ${res.status}).`);
      } catch (err) { vscode.window.showErrorMessage(`Hosted check error: ${err.message}`); }
    }),
    vscode.commands.registerCommand('caSb942Linter.exportSarifReport', async () => {
      const { audit, root, key } = await runScan();
      if (!key) {
        const c = await vscode.window.showWarningMessage('SARIF 2.1.0 export requires a $9 one-time 30d Solo Pass or $49 one-time 90d Team Pass.', 'Get $9 Solo Pass (30d)', 'View Plans', 'Activate Key');
        if (c === 'Get $9 Solo Pass (30d)') vscode.env.openExternal(vscode.Uri.parse(CREEM_SOLO_PASS_9_URL));
        if (c === 'View Plans') await showUpgrade();
        if (c === 'Activate Key') await vscode.commands.executeCommand('caSb942Linter.activateKey');
        return;
      }
      if (!root) { vscode.window.showErrorMessage('Open a workspace folder first.'); return; }
      const outDir = path.join(root, '.ca-sb942'); fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'report.sarif.json'), JSON.stringify(buildSarifReport(audit, root), null, 2), 'utf8');
      const mdPath = path.join(outDir, 'SB942_REPORT.md'); fs.writeFileSync(mdPath, buildMarkdownReport(audit), 'utf8');
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(mdPath));
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => { if (isSupportedFile(doc.uri.fsPath)) runScan(); }),
  );
  runScan();
}
function deactivate() {}
module.exports = { activate, deactivate };
