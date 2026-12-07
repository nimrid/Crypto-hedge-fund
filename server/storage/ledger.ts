import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  DEFAULT_MANDATES,
  DEFAULT_UNIVERSE_LONGTAIL,
  DEFAULT_UNIVERSE_SOLANA_CORE,
} from '../../src/data/agents.ts';
import { applyOrdersToBook } from '../engine/costs.ts';
import { computeScorecardAndAllocation } from '../engine/scorecard.ts';
import type {
  AssetInput,
  AutonomyCadence,
  BacktestResult,
  DecisionRecord,
  DeployedFundManifest,
  EquityPoint,
  FundAutonomyConfig,
  FundControlState,
  FundMandateSpec,
  PortfolioPosition,
  ReplayedFundState,
  SessionRecord,
} from '../../src/types/hedgeFund.ts';

const DATA_ROOT = path.resolve(process.cwd(), '.longtail-data');
const WORKSPACES_ROOT = path.resolve(DATA_ROOT, 'workspaces');

const SLUG_REGEX = /^[a-z0-9-]{2,48}$/;
const WORKSPACE_ID_REGEX = /^[a-z0-9_-]{6,64}$/i;

export const CADENCE_MS: Record<AutonomyCadence, number> = {
  off: 0,
  '2m': 2 * 60_000,
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
};

export function DEFAULT_AUTONOMY_CONFIG(): FundAutonomyConfig {
  return {
    mode: 'copilot',
    cadence: 'off',
    maxTurnoverPct: 35,
    maxSingleOrderPct: 20,
    pauseOnRiskClamp: true,
    nextRunAt: null,
    lastAutoRunAt: null,
  };
}

export function normalizeWorkspaceId(raw?: string | null): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  if (trimmed && WORKSPACE_ID_REGEX.test(trimmed)) {
    return trimmed;
  }
  return 'default-demo';
}

export function isValidSlug(slug: string): boolean {
  return SLUG_REGEX.test(slug);
}

export function slugify(input: string): string {
  const clean = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  return clean.length >= 2 ? clean : `fund-${Date.now().toString(36).slice(-4)}`;
}

/**
 * Confines every resolved path strictly inside DATA_ROOT using trailing path.sep boundary check.
 */
function confinedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  if (resolvedBase !== DATA_ROOT && !resolvedBase.startsWith(DATA_ROOT + path.sep)) {
    throw new Error('Invalid storage base directory.');
  }
  const target = path.resolve(resolvedBase, ...segments);
  if (!target.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return target;
}

function getWorkspaceDirs(workspaceIdRaw?: string | null) {
  const wsId = normalizeWorkspaceId(workspaceIdRaw);
  const root = confinedPath(WORKSPACES_ROOT, wsId);
  return {
    wsId,
    root,
    mandatesDir: confinedPath(root, 'mandates'),
    paperDir: confinedPath(root, 'paper'),
    researchDir: confinedPath(root, 'research'),
  };
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  if (!filePath.startsWith(DATA_ROOT + path.sep)) {
    throw new Error('Write target outside confined storage root.');
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!filePath.startsWith(DATA_ROOT + path.sep)) {
    throw new Error('Read target outside confined storage root.');
  }
  if (!fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw) as T;
}

export function computeSessionRecordHash(
  recordWithoutHash: Omit<SessionRecord, 'recordHash'>,
): string {
  const canonical = JSON.stringify({
    index: recordWithoutHash.index,
    sessionId: recordWithoutHash.sessionId,
    timestamp: recordWithoutHash.timestamp,
    prevHash: recordWithoutHash.prevHash,
    marks: recordWithoutHash.marks,
    finalTargets: recordWithoutHash.decision.finalTargets,
    fills: recordWithoutHash.cycle.fills,
    navAfter: recordWithoutHash.navAfter,
    cashAfter: recordWithoutHash.cashAfter,
    peakNavAfter: recordWithoutHash.peakNavAfter,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function ensureStorageSeeded(workspaceId?: string | null): void {
  const { mandatesDir, paperDir, researchDir } = getWorkspaceDirs(workspaceId);
  fs.mkdirSync(mandatesDir, { recursive: true });
  fs.mkdirSync(paperDir, { recursive: true });
  fs.mkdirSync(researchDir, { recursive: true });

  const existingMandates = fs.readdirSync(mandatesDir).filter((f) => f.endsWith('.json'));
  if (existingMandates.length === 0) {
    for (const mandate of DEFAULT_MANDATES) {
      saveMandate(mandate, workspaceId);
    }
  }

  const existingFunds = fs
    .readdirSync(paperDir, { withFileTypes: true })
    .filter((d) => d.isDirectory());
  if (existingFunds.length === 0) {
    createDeployedFund(
      {
        fundId: 'solana-core-fund',
        name: 'Solana Core Multi-Pod',
        mandate: DEFAULT_MANDATES[0],
        universe: DEFAULT_UNIVERSE_SOLANA_CORE,
        autonomy: {
          ...DEFAULT_AUTONOMY_CONFIG(),
          mode: 'copilot',
          cadence: 'off',
        },
      },
      workspaceId,
    );
    createDeployedFund(
      {
        fundId: 'longtail-alpha-fund',
        name: 'Long-Tail Alpha L/S',
        mandate: DEFAULT_MANDATES[1],
        universe: DEFAULT_UNIVERSE_LONGTAIL,
        autonomy: {
          ...DEFAULT_AUTONOMY_CONFIG(),
          mode: 'bounded_autopilot',
          cadence: '15m',
          nextRunAt: new Date(Date.now() + CADENCE_MS['15m']).toISOString(),
        },
      },
      workspaceId,
    );
  }
}

// ---------- Mandates ----------

export function listMandates(workspaceId?: string | null): FundMandateSpec[] {
  ensureStorageSeeded(workspaceId);
  const { mandatesDir } = getWorkspaceDirs(workspaceId);
  const files = fs.readdirSync(mandatesDir).filter((f) => f.endsWith('.json')).sort();
  const list: FundMandateSpec[] = [];
  for (const file of files) {
    const item = readJsonSafe<FundMandateSpec>(confinedPath(mandatesDir, file));
    if (item) list.push(item);
  }
  return list;
}

export function getMandate(slug: string, workspaceId?: string | null): FundMandateSpec | null {
  if (!isValidSlug(slug)) return null;
  ensureStorageSeeded(workspaceId);
  const { mandatesDir } = getWorkspaceDirs(workspaceId);
  return readJsonSafe<FundMandateSpec>(confinedPath(mandatesDir, `${slug}.json`));
}

export function saveMandate(spec: FundMandateSpec, workspaceId?: string | null): FundMandateSpec {
  const { mandatesDir } = getWorkspaceDirs(workspaceId);
  const cleanSlug = isValidSlug(spec.slug) ? spec.slug : slugify(spec.name);
  const normalized: FundMandateSpec = {
    ...spec,
    schemaVersion: 2,
    slug: cleanSlug,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(confinedPath(mandatesDir, `${cleanSlug}.json`), normalized);
  return normalized;
}

// ---------- Deployed Paper Funds ----------

function fundDir(fundId: string, workspaceId?: string | null): string {
  if (!isValidSlug(fundId)) {
    throw new Error(`Invalid fund ID: ${fundId}`);
  }
  const { paperDir } = getWorkspaceDirs(workspaceId);
  return confinedPath(paperDir, fundId);
}

export function createDeployedFund(
  params: {
    fundId?: string;
    name: string;
    mandate: FundMandateSpec;
    universe: AssetInput[];
    autonomy?: Partial<FundAutonomyConfig>;
  },
  workspaceId?: string | null,
): DeployedFundManifest {
  const { paperDir } = getWorkspaceDirs(workspaceId);
  fs.mkdirSync(paperDir, { recursive: true });

  const cleanId =
    params.fundId && isValidSlug(params.fundId) ? params.fundId : slugify(params.name);

  let finalId = cleanId;
  let suffix = 2;
  while (fs.existsSync(confinedPath(paperDir, finalId))) {
    finalId = `${cleanId.slice(0, 40)}-${suffix}`;
    suffix += 1;
  }

  const dir = fundDir(finalId, workspaceId);
  fs.mkdirSync(confinedPath(dir, 'ledger'), { recursive: true });

  const manifest: DeployedFundManifest = {
    fundId: finalId,
    name: params.name.trim() || params.mandate.name,
    createdAt: new Date().toISOString(),
    mandate: { ...params.mandate, schemaVersion: 2 },
    universe: params.universe.slice(0, 12),
  };

  const control: FundControlState = {
    halted: false,
    haltedAt: null,
    haltReason: null,
  };

  const baseAuto = DEFAULT_AUTONOMY_CONFIG();
  const cadence: AutonomyCadence =
    params.autonomy?.cadence && params.autonomy.cadence in CADENCE_MS
      ? params.autonomy.cadence
      : baseAuto.cadence;
  const autonomy: FundAutonomyConfig = {
    mode: params.autonomy?.mode === 'bounded_autopilot' ? 'bounded_autopilot' : 'copilot',
    cadence,
    maxTurnoverPct: clampNumber(params.autonomy?.maxTurnoverPct ?? baseAuto.maxTurnoverPct, 5, 100),
    maxSingleOrderPct: clampNumber(
      params.autonomy?.maxSingleOrderPct ?? baseAuto.maxSingleOrderPct,
      5,
      100,
    ),
    pauseOnRiskClamp:
      params.autonomy?.pauseOnRiskClamp !== undefined
        ? Boolean(params.autonomy.pauseOnRiskClamp)
        : baseAuto.pauseOnRiskClamp,
    nextRunAt:
      cadence !== 'off'
        ? params.autonomy?.nextRunAt ?? new Date(Date.now() + CADENCE_MS[cadence]).toISOString()
        : null,
    lastAutoRunAt: null,
  };

  writeJsonAtomic(confinedPath(dir, 'manifest.json'), manifest);
  writeJsonAtomic(confinedPath(dir, 'control.json'), control);
  writeJsonAtomic(confinedPath(dir, 'autonomy.json'), autonomy);
  return manifest;
}

function clampNumber(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, Math.round(val)));
}

export function listDeployedFundIds(workspaceId?: string | null): string[] {
  ensureStorageSeeded(workspaceId);
  const { paperDir } = getWorkspaceDirs(workspaceId);
  return fs
    .readdirSync(paperDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isValidSlug(d.name))
    .map((d) => d.name)
    .sort();
}

export function getFundControl(fundId: string, workspaceId?: string | null): FundControlState {
  const dir = fundDir(fundId, workspaceId);
  return (
    readJsonSafe<FundControlState>(confinedPath(dir, 'control.json')) ?? {
      halted: false,
      haltedAt: null,
      haltReason: null,
    }
  );
}

export function setFundControl(
  fundId: string,
  halted: boolean,
  reason?: string | null,
  workspaceId?: string | null,
): FundControlState {
  const dir = fundDir(fundId, workspaceId);
  const next: FundControlState = {
    halted,
    haltedAt: halted ? new Date().toISOString() : null,
    haltReason: halted ? reason?.trim() || 'Manual kill switch activated' : null,
  };
  writeJsonAtomic(confinedPath(dir, 'control.json'), next);
  return next;
}

export function getFundAutonomy(fundId: string, workspaceId?: string | null): FundAutonomyConfig {
  const dir = fundDir(fundId, workspaceId);
  return readJsonSafe<FundAutonomyConfig>(confinedPath(dir, 'autonomy.json')) ?? DEFAULT_AUTONOMY_CONFIG();
}

export function setFundAutonomy(
  fundId: string,
  patch: Partial<FundAutonomyConfig>,
  workspaceId?: string | null,
): FundAutonomyConfig {
  const dir = fundDir(fundId, workspaceId);
  const current = getFundAutonomy(fundId, workspaceId);
  const nextCadence: AutonomyCadence =
    patch.cadence && patch.cadence in CADENCE_MS ? patch.cadence : current.cadence;
  const cadenceChanged = patch.cadence !== undefined && patch.cadence !== current.cadence;

  let nextRunAt = patch.nextRunAt !== undefined ? patch.nextRunAt : current.nextRunAt;
  if (nextCadence === 'off') {
    nextRunAt = null;
  } else if (cadenceChanged || !nextRunAt) {
    nextRunAt = new Date(Date.now() + CADENCE_MS[nextCadence]).toISOString();
  }

  const next: FundAutonomyConfig = {
    mode:
      patch.mode === 'bounded_autopilot' || patch.mode === 'copilot'
        ? patch.mode
        : current.mode,
    cadence: nextCadence,
    maxTurnoverPct:
      patch.maxTurnoverPct !== undefined
        ? clampNumber(patch.maxTurnoverPct, 5, 100)
        : current.maxTurnoverPct,
    maxSingleOrderPct:
      patch.maxSingleOrderPct !== undefined
        ? clampNumber(patch.maxSingleOrderPct, 5, 100)
        : current.maxSingleOrderPct,
    pauseOnRiskClamp:
      patch.pauseOnRiskClamp !== undefined
        ? Boolean(patch.pauseOnRiskClamp)
        : current.pauseOnRiskClamp,
    nextRunAt,
    lastAutoRunAt:
      patch.lastAutoRunAt !== undefined ? patch.lastAutoRunAt : current.lastAutoRunAt,
  };

  writeJsonAtomic(confinedPath(dir, 'autonomy.json'), next);
  return next;
}

export function updateFundUniverse(
  fundId: string,
  universe: AssetInput[],
  workspaceId?: string | null,
): DeployedFundManifest {
  const dir = fundDir(fundId, workspaceId);
  const manifest = readJsonSafe<DeployedFundManifest>(confinedPath(dir, 'manifest.json'));
  if (!manifest) throw new Error(`Fund not found: ${fundId}`);
  const next: DeployedFundManifest = { ...manifest, universe: universe.slice(0, 12) };
  writeJsonAtomic(confinedPath(dir, 'manifest.json'), next);
  return next;
}

export function savePendingDecision(
  fundId: string,
  decision: DecisionRecord | null,
  workspaceId?: string | null,
): void {
  const dir = fundDir(fundId, workspaceId);
  const pendingPath = confinedPath(dir, 'pending.json');
  if (decision === null) {
    if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
  } else {
    writeJsonAtomic(pendingPath, decision);
  }
}

export function getPendingDecision(
  fundId: string,
  workspaceId?: string | null,
): DecisionRecord | null {
  const dir = fundDir(fundId, workspaceId);
  return readJsonSafe<DecisionRecord>(confinedPath(dir, 'pending.json'));
}

export function readLedgerSessions(fundId: string, workspaceId?: string | null): SessionRecord[] {
  const ledgerDir = confinedPath(fundDir(fundId, workspaceId), 'ledger');
  if (!fs.existsSync(ledgerDir)) return [];
  const files = fs
    .readdirSync(ledgerDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const records: SessionRecord[] = [];
  for (const f of files) {
    const rec = readJsonSafe<SessionRecord>(confinedPath(ledgerDir, f));
    if (rec) records.push(rec);
  }
  return records.sort((a, b) => a.index - b.index);
}

export function appendSessionRecord(
  fundId: string,
  recordWithoutHash: Omit<SessionRecord, 'recordHash'>,
  workspaceId?: string | null,
): SessionRecord {
  const ledgerDir = confinedPath(fundDir(fundId, workspaceId), 'ledger');
  fs.mkdirSync(ledgerDir, { recursive: true });
  const recordHash = computeSessionRecordHash(recordWithoutHash);
  const fullRecord: SessionRecord = {
    ...recordWithoutHash,
    recordHash,
  };
  const padded = String(fullRecord.index).padStart(4, '0');
  const fileName = `${padded}_${fullRecord.sessionId}.json`;
  writeJsonAtomic(confinedPath(ledgerDir, fileName), fullRecord);
  return fullRecord;
}

/**
 * Replays the entire SHA-256 hash-chained ledger from genesis to verify every link
 * and deterministically reconstruct FundState (NAV, positions, peak NAV, drawdown,
 * costs, scorecard, autonomy, and live allocation weights).
 */
export function replayFund(fundId: string, workspaceId?: string | null): ReplayedFundState {
  ensureStorageSeeded(workspaceId);
  const dir = fundDir(fundId, workspaceId);
  const manifest = readJsonSafe<DeployedFundManifest>(confinedPath(dir, 'manifest.json'));
  if (!manifest) {
    throw new Error(`Deployed fund not found: ${fundId}`);
  }

  const control = getFundControl(fundId, workspaceId);
  const autonomy = getFundAutonomy(fundId, workspaceId);
  const pendingDecision = getPendingDecision(fundId, workspaceId);
  const sessions = readLedgerSessions(fundId, workspaceId);

  let chainVerified = true;
  let chainError: string | null = null;
  let expectedPrevHash = 'GENESIS';

  let cash = manifest.mandate.capital;
  let positions: Record<string, PortfolioPosition> = {};
  let peakNav = manifest.mandate.capital;
  let realizedPnl = 0;
  let totalCostsPaidUsd = 0;
  let latestMarks: Record<string, number> = {};

  const equityHistory: EquityPoint[] = [
    {
      sessionId: 'genesis',
      date: manifest.createdAt.slice(0, 10),
      nav: manifest.mandate.capital,
      drawdownPct: 0,
      grossExposurePct: 0,
      netExposurePct: 0,
      cumulativeCostsUsd: 0,
    },
  ];

  const namesByCoinId: Record<string, string> = {};
  for (const a of manifest.universe) namesByCoinId[a.id] = a.name;

  for (let i = 0; i < sessions.length; i++) {
    const rec = sessions[i];

    if (rec.index !== i + 1) {
      chainVerified = false;
      chainError = `Session sequence gap at index ${i + 1} (found ${rec.index}).`;
    } else if (rec.prevHash !== expectedPrevHash) {
      chainVerified = false;
      chainError = `Broken hash link at session #${rec.index} (${rec.sessionId}).`;
    } else {
      const { recordHash, ...withoutHash } = rec;
      const recomputed = computeSessionRecordHash(withoutHash);
      if (recomputed !== recordHash) {
        chainVerified = false;
        chainError = `Tampered record hash detected at session #${rec.index} (${rec.sessionId}).`;
      }
    }
    expectedPrevHash = rec.recordHash;

    const applied = applyOrdersToBook({
      cash,
      positions,
      orders: rec.decision.proposedOrders,
      namesByCoinId,
    });

    cash = applied.cashAfter;
    positions = applied.positionsAfter;
    realizedPnl = Number((realizedPnl + applied.realizedPnlUsd).toFixed(2));
    totalCostsPaidUsd = Number((totalCostsPaidUsd + applied.totalCostUsd).toFixed(2));
    latestMarks = { ...latestMarks, ...rec.marks };

    let holdingsVal = 0;
    let grossNotional = 0;
    let netNotional = 0;
    for (const pos of Object.values(positions)) {
      const m = latestMarks[pos.coinId] ?? pos.avgPrice;
      const val = pos.qty * m;
      holdingsVal += val;
      grossNotional += Math.abs(val);
      netNotional += val;
    }

    const nav = Number(Math.max(0, cash + holdingsVal).toFixed(2));
    if (nav > peakNav) peakNav = nav;
    const dd = peakNav > 0 ? Math.max(0, (peakNav - nav) / peakNav) : 0;

    equityHistory.push({
      sessionId: rec.sessionId,
      date: rec.timestamp.slice(0, 10),
      nav,
      drawdownPct: Number((-dd * 100).toFixed(2)),
      grossExposurePct: nav > 0 ? Number(((grossNotional / nav) * 100).toFixed(1)) : 0,
      netExposurePct: nav > 0 ? Number(((netNotional / nav) * 100).toFixed(1)) : 0,
      cumulativeCostsUsd: totalCostsPaidUsd,
    });
  }

  let holdingsVal = 0;
  let grossNotional = 0;
  let netNotional = 0;
  for (const pos of Object.values(positions)) {
    const m = latestMarks[pos.coinId] ?? pos.avgPrice;
    const val = pos.qty * m;
    holdingsVal += val;
    grossNotional += Math.abs(val);
    netNotional += val;
  }

  const nav = Number(Math.max(0, cash + holdingsVal).toFixed(2));
  if (nav > peakNav) peakNav = nav;
  const drawdownPct = peakNav > 0 ? Number(((peakNav - nav) / peakNav).toFixed(4)) : 0;
  const cumulativeReturnPct =
    manifest.mandate.capital > 0
      ? Number((((nav - manifest.mandate.capital) / manifest.mandate.capital) * 100).toFixed(2))
      : 0;

  const { scorecard, allocation } = computeScorecardAndAllocation(manifest.mandate, sessions);

  return {
    manifest,
    control,
    autonomy,
    cash,
    nav,
    peakNav,
    drawdownPct,
    cumulativeReturnPct,
    realizedPnl,
    totalCostsPaidUsd,
    grossExposure: nav > 0 ? Number((grossNotional / nav).toFixed(4)) : 0,
    netExposure: nav > 0 ? Number((netNotional / nav).toFixed(4)) : 0,
    positions,
    latestMarks,
    chainVerified,
    chainError,
    sessionCount: sessions.length,
    pendingDecision,
    sessions: [...sessions].reverse(),
    equityHistory,
    scorecard,
    currentAllocation: allocation,
  };
}

// ---------- Research / Saved Backtest History ----------

export function saveBacktestResearch(result: BacktestResult, workspaceId?: string | null): void {
  ensureStorageSeeded(workspaceId);
  if (!isValidSlug(result.id)) {
    throw new Error('Invalid backtest research ID');
  }
  const { researchDir } = getWorkspaceDirs(workspaceId);
  writeJsonAtomic(confinedPath(researchDir, `${result.id}.json`), result);
}

export function listBacktestResearch(workspaceId?: string | null): Array<{
  id: string;
  createdAt: string;
  mandateName: string;
  tickers: string[];
  days: number;
  totalReturnPct: number;
  alphaPct: number;
  sharpeRatio: number;
}> {
  ensureStorageSeeded(workspaceId);
  const { researchDir } = getWorkspaceDirs(workspaceId);
  const files = fs.readdirSync(researchDir).filter((f) => f.endsWith('.json'));
  const summaries: Array<{
    id: string;
    createdAt: string;
    mandateName: string;
    tickers: string[];
    days: number;
    totalReturnPct: number;
    alphaPct: number;
    sharpeRatio: number;
  }> = [];

  for (const file of files) {
    const item = readJsonSafe<BacktestResult>(confinedPath(researchDir, file));
    if (!item) continue;
    summaries.push({
      id: item.id,
      createdAt: item.createdAt,
      mandateName: item.summary.mandateName,
      tickers: item.universe.map((a) => a.symbol),
      days: item.summary.days,
      totalReturnPct: item.summary.totalReturnPct,
      alphaPct: item.summary.alphaPct,
      sharpeRatio: item.summary.sharpeRatio,
    });
  }

  return summaries.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
}

export function getBacktestResearch(
  id: string,
  workspaceId?: string | null,
): BacktestResult | null {
  if (!isValidSlug(id)) return null;
  ensureStorageSeeded(workspaceId);
  const { researchDir } = getWorkspaceDirs(workspaceId);
  return readJsonSafe<BacktestResult>(confinedPath(researchDir, `${id}.json`));
}
