import { adminActor, type AuthEnv } from "./auth";
import { runValidator, type ValidatorEnv } from "./validator";
import { parseRegistry, realDate } from "./guard";
import { addMonths, computeWeights, HOURS_PER_MONTH, priceUsd, standing, type Delivered, type Inputs, type Obligation, type Payee } from "./ledger";

export interface Env extends AuthEnv, ValidatorEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  NETUID: string; // "" until the subnet is registered
  TREASURY_HOTKEY: string;
  EXPENSE_HOTKEY: string;
  CATCHUP_DAYS: string;
}

const SS58 = /^5[1-9A-HJ-NP-Za-km-z]{47}$/;
const DATE = { test: (s: string) => realDate(s) }; // real calendar dates only (rejects 2026-02-31)
const MAX_USD = 10_000_000; // sanity cap on any single amount
const DAY = 86_400_000;
/** A date within [today - 90 days, today + 366 days]: catches typos like 1970 or 2062. */
const sensibleDate = (s: string) => {
  const t = Date.parse(s + "T00:00:00Z"), now = Date.now();
  return realDate(s) && t >= now - 90 * DAY && t <= now + 366 * DAY;
};
const amountOk = (n: number) => Number.isFinite(n) && n > 0 && n <= MAX_USD;
/** Hotkeys the validator may pay (deployed config). Empty registry = no early check. */
const payable = (env: Env) => {
  try { return parseRegistry(env.PAYABLE, Number(env.CAP_MULT) || 2); } catch { return new Map(); }
};

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*", ...extra },
  });
const bad = (msg: string, status = 400) => json({ error: msg }, status);

async function loadState(env: Env) {
  const [obl, pay, del, rep] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM obligations ORDER BY id"),
    env.DB.prepare("SELECT obligation_id, hotkey, share FROM payees ORDER BY obligation_id, share DESC, hotkey"),
    env.DB.prepare("SELECT obligation_id, hotkey, SUM(usd) AS usd, SUM(alpha) AS alpha FROM deliveries GROUP BY obligation_id, hotkey"),
    env.DB.prepare("SELECT block, received_at, miner_alpha_per_day, moving_price_tao, tao_usd FROM reports ORDER BY block DESC LIMIT 1"),
  ]);
  const obligations = obl.results as unknown as (Obligation & Record<string, unknown>)[];
  const payees = pay.results as unknown as Payee[];
  const delivered = del.results as unknown as Delivered[];
  const latest = (rep.results[0] as unknown as (Inputs & { received_at: string }) | undefined) ?? null;
  return { obligations, payees, delivered, latest };
}

function weightsFor(env: Env, s: Awaited<ReturnType<typeof loadState>>, nowMs: number) {
  return computeWeights({
    obligations: s.obligations,
    payees: s.payees,
    delivered: s.delivered,
    inputs: s.latest,
    treasuryHotkey: env.TREASURY_HOTKEY,
    nowMs,
    catchupDays: Number(env.CATCHUP_DAYS) || 1,
  });
}

async function getLedger(env: Env): Promise<Response> {
  const now = Date.now();
  const s = await loadState(env);
  const { rows, budget_usd_day } = weightsFor(env, s, now);
  const { byObligation } = standing(s.obligations, s.payees, s.delivered, now);
  const [gamma, burns, reports, runs, stages] = await env.DB.batch([
    env.DB.prepare("SELECT id, date, gamma, tao, usd, buyer, extrinsic, memo FROM gamma_purchases ORDER BY date DESC, id DESC"),
    env.DB.prepare("SELECT id, date, alpha, method, extrinsic, memo FROM burns ORDER BY date DESC, id DESC"),
    env.DB.prepare("SELECT block, received_at, miner_alpha_per_day, moving_price_tao, tao_usd FROM reports ORDER BY block DESC LIMIT 48"),
    env.DB.prepare("SELECT at, block, action, ok, detail FROM validator_runs WHERE action != 'skip' ORDER BY id DESC LIMIT 20"),
    env.DB.prepare("SELECT obligation_id, stage, effective, note FROM stage_log ORDER BY id"),
  ]);
  const deliveredBy = new Map<string, { usd: number; alpha: number }>();
  for (const d of s.delivered) {
    const cur = deliveredBy.get(d.hotkey) ?? { usd: 0, alpha: 0 };
    deliveredBy.set(d.hotkey, { usd: cur.usd + d.usd, alpha: cur.alpha + d.alpha });
  }
  const roleOf = (hk: string) =>
    hk === env.TREASURY_HOTKEY ? "treasury" : hk === env.EXPENSE_HOTKEY ? "expense" : "contract";
  const hotkeys = new Set<string>([env.TREASURY_HOTKEY, env.EXPENSE_HOTKEY, ...s.payees.map((p) => p.hotkey), ...deliveredBy.keys()]);
  return json(
    {
      generated_at: new Date(now).toISOString(),
      netuid: env.NETUID ? Number(env.NETUID) : null,
      inputs: s.latest && { ...s.latest, alpha_usd: priceUsd(s.latest), budget_usd_day },
      weights: rows,
      hotkeys: [...hotkeys].map((hk) => ({
        hotkey: hk,
        role: roleOf(hk),
        delivered_usd: deliveredBy.get(hk)?.usd ?? 0,
        delivered_alpha: deliveredBy.get(hk)?.alpha ?? 0,
      })),
      obligations: s.obligations.map((o) => ({
        ...o,
        ...(byObligation.get(o.id) ?? { accrued: 0, paid: 0, owed: 0, payees: [] }),
        stages: (stages.results as { obligation_id: number }[]).filter((x) => x.obligation_id === o.id),
      })),
      gamma_purchases: gamma.results,
      burns: burns.results,
      reports: reports.results,
      validator_runs: runs.results,
    },
    200,
    { "cache-control": "public, max-age=30" },
  );
}

/**
 * Payees of a contract, from `payees: [{hotkey, share}]` or a single `hotkey`.
 * Shares are relative. Returns an error string when the input is not usable.
 */
function parsePayees(b: Record<string, unknown>, env: Env): { hotkey: string; share: number }[] | string {
  const raw: unknown[] = Array.isArray(b.payees) ? b.payees : typeof b.hotkey === "string" ? [{ hotkey: b.hotkey, share: 1 }] : [];
  if (!raw.length) return "give hotkey, or payees: [{hotkey, share}]";
  if (raw.length > 16) return "at most 16 payees";
  const out: { hotkey: string; share: number }[] = [];
  for (const r of raw) {
    const hotkey = String((r as { hotkey?: unknown })?.hotkey ?? "").trim();
    const share = Number((r as { share?: unknown })?.share ?? 1);
    if (!SS58.test(hotkey)) return "each payee hotkey must be an ss58 address";
    if (!(share > 0) || !Number.isFinite(share)) return "each payee share must be > 0";
    if (hotkey === env.TREASURY_HOTKEY || hotkey === env.EXPENSE_HOTKEY) return "a contract cannot pay the treasury or expense hotkey";
    if (out.some((p) => p.hotkey === hotkey)) return "a hotkey can appear once per contract";
    const reg = payable(env);
    if (reg.size && !reg.has(hotkey)) return `hotkey ${hotkey} is not in the payable registry (PAYABLE in wrangler.jsonc); add it there and deploy first`;
    out.push({ hotkey, share });
  }
  return out.sort((x, y) => y.share - x.share);
}

const payeeInserts = (env: Env, id: number, payees: { hotkey: string; share: number }[]) =>
  payees.map((p) => env.DB.prepare("INSERT INTO payees (obligation_id, hotkey, share) VALUES (?,?,?)").bind(id, p.hotkey, p.share));

/** Replace a contract's payees. Payments already made stay counted against the contract. */
async function setPayees(env: Env, id: number, payees: { hotkey: string; share: number }[]) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM payees WHERE obligation_id = ?").bind(id),
    ...payeeInserts(env, id, payees),
    env.DB.prepare("UPDATE obligations SET hotkey = ? WHERE id = ?").bind(payees[0].hotkey, id),
  ]);
}

async function adminPayees(req: Request, env: Env, id: number): Promise<Response> {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return bad("expected JSON");
  const o = await env.DB.prepare("SELECT id FROM obligations WHERE id = ? AND kind = 'contract'").bind(id).first();
  if (!o) return bad("no such contract", 404);
  const payees = parsePayees(b, env);
  if (typeof payees === "string") return bad(payees);
  await setPayees(env, id, payees);
  return json({ ok: true, id, payees });
}

const STAGES = ["sourcing", "signed", "active", "complete"] as const;
type StageName = (typeof STAGES)[number];

async function adminCreateObligation(req: Request, env: Env, actor: string): Promise<Response> {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return bad("expected JSON");
  const str = (k: string, max = 500) => (typeof b[k] === "string" && (b[k] as string).trim() ? (b[k] as string).trim().slice(0, max) : null);
  const kind = str("kind");
  const title = str("title", 200);
  if (kind !== "contract" && kind !== "expense") return bad("kind must be contract or expense");
  if (!title) return bad("title required");
  const docUrl = str("doc_url");
  if (docUrl && !docUrl.startsWith("https://")) return bad("doc_url must be https");
  const sha = str("doc_sha256");
  if (sha && !/^[0-9a-f]{64}$/i.test(sha)) return bad("doc_sha256 must be 64 hex chars");

  let payees: { hotkey: string; share: number }[];
  let hotkey: string, stage: StageName | null = null, usdMonthly: number | null = null, usdAmount: number | null = null;
  let gpus: number | null = null, rate: number | null = null, term: number | null = null;
  let start: string | null = str("start_date"), end: string | null = null;
  if (kind === "contract") {
    const parsed = parsePayees(b, env);
    if (typeof parsed === "string") return bad(parsed);
    payees = parsed;
    hotkey = payees[0].hotkey; // the largest payee, kept on the record for reference
    stage = (str("stage") ?? "signed") as StageName;
    if (stage !== "sourcing" && stage !== "signed" && stage !== "active") return bad("a new contract is sourcing, signed or active");
    term = Number(b.term_months);
    if (!Number.isInteger(term) || term <= 0 || term > 120) return bad("term_months must be a whole number of months");
    if (b.usd_gpu_hour != null && b.gpus != null) {
      rate = Number(b.usd_gpu_hour);
      gpus = Number(b.gpus);
      if (!(rate > 0) || rate > 1000 || !Number.isInteger(gpus) || gpus <= 0 || gpus > 100_000) return bad("usd_gpu_hour in (0, 1000] and gpus a whole number up to 100,000");
      usdMonthly = Math.round(rate * gpus * HOURS_PER_MONTH * 100) / 100;
    } else {
      usdMonthly = Number(b.usd_monthly);
      if (!amountOk(usdMonthly)) return bad(`give usd_gpu_hour and gpus, or usd_monthly in (0, ${MAX_USD}]`);
    }
    if (stage === "active") {
      if (!start || !sensibleDate(start)) return bad("an active contract needs a start_date YYYY-MM-DD within the last 90 days or the next year");
      end = addMonths(start, term);
    } else start = null;
  } else {
    hotkey = env.EXPENSE_HOTKEY;
    payees = [{ hotkey, share: 1 }];
    usdAmount = Number(b.usd_amount);
    if (!amountOk(usdAmount)) return bad(`usd_amount must be in (0, ${MAX_USD}]`);
    if (!start || !sensibleDate(start)) return bad("start_date must be YYYY-MM-DD within the last 90 days or the next year");
  }
  const r = await env.DB.prepare(
    `INSERT INTO obligations (kind, stage, hotkey, title, counterparty, category, usd_monthly, usd_amount, gpus, usd_gpu_hour, term_months, start_date, end_date, memo, doc_url, doc_sha256, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`,
  )
    .bind(kind, stage, hotkey, title, str("counterparty", 200), str("category", 100), usdMonthly, usdAmount, gpus, rate, term, start, end, str("memo", 2000), docUrl, sha, actor)
    .first<{ id: number }>();
  if (r) {
    await env.DB.batch([
      ...payeeInserts(env, r.id, payees),
      ...(stage
        ? [env.DB.prepare("INSERT INTO stage_log (obligation_id, stage, effective, by) VALUES (?,?,?,?)")
            .bind(r.id, stage, start ?? new Date().toISOString().slice(0, 10), actor)]
        : []),
    ]);
  }
  return json({ ok: true, id: r?.id, usd_monthly: usdMonthly, start_date: start, end_date: end, payees }, 201);
}

/** Set a contract's stage. Going active needs a start date (end = start + term). */
async function adminStage(req: Request, env: Env, actor: string, id: number): Promise<Response> {
  const b = (await req.json().catch(() => ({}))) as { stage?: string; date?: string; note?: string };
  const to = b.stage as StageName;
  if (!STAGES.includes(to)) return bad(`stage must be one of ${STAGES.join(", ")}`);
  const o = await env.DB.prepare("SELECT * FROM obligations WHERE id = ? AND kind = 'contract'")
    .bind(id).first<{ stage: StageName; term_months: number; start_date: string | null; end_date: string | null }>();
  if (!o) return bad("no such contract", 404);
  const date = b.date ?? new Date().toISOString().slice(0, 10);
  if (!DATE.test(date)) return bad("date must be YYYY-MM-DD");
  if (to === "active" && b.date && !sensibleDate(date)) return bad("activation date must be within the last 90 days or the next year");
  let start = o.start_date, end = o.end_date;
  if (to === "sourcing" || to === "signed") { start = null; end = null; }
  if (to === "active") { start = b.date ? date : start ?? date; end = addMonths(start, o.term_months); }
  if (to === "complete") {
    if (!start) return bad("set the contract active (with a start date) before completing it");
    end = date;
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE obligations SET stage = ?, start_date = ?, end_date = ? WHERE id = ?").bind(to, start, end, id),
    env.DB.prepare("INSERT INTO stage_log (obligation_id, stage, effective, note, by) VALUES (?,?,?,?,?)")
      .bind(id, to, date, b.note?.trim().slice(0, 500) || null, actor),
  ]);
  return json({ ok: true, id, stage: to, start_date: start, end_date: end });
}

const EDITABLE = ["title", "counterparty", "category", "usd_monthly", "usd_amount", "gpus", "usd_gpu_hour",
  "term_months", "start_date", "end_date", "memo", "doc_url", "doc_sha256"] as const;

/** Edit any fields of an obligation. Rate x GPUs recomputes the monthly amount. */
async function adminUpdate(req: Request, env: Env, id: number): Promise<Response> {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return bad("expected JSON");
  const o = await env.DB.prepare("SELECT * FROM obligations WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!o) return bad("not found", 404);
  const next: Record<string, unknown> = {};
  for (const k of EDITABLE) if (k in b) next[k] = b[k] === "" ? null : b[k];
  for (const k of ["start_date", "end_date"]) if (next[k] != null && !DATE.test(String(next[k]))) return bad(`${k} must be YYYY-MM-DD`);
  // A hotkey edit replaces the payee of a single-payee contract; history stays with the contract.
  let newPayees: { hotkey: string; share: number }[] | null = null;
  if ("hotkey" in b || "payees" in b) {
    if (o.kind !== "contract") return bad("an expense is always paid to the expense hotkey");
    const parsed = parsePayees(b, env);
    if (typeof parsed === "string") return bad(parsed);
    if (!("payees" in b)) {
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM payees WHERE obligation_id = ?").bind(id).first<{ n: number }>();
      if ((n?.n ?? 0) > 1) return bad("this contract has several payees; set them all with payees");
    }
    newPayees = parsed;
  }
  for (const k of ["usd_monthly", "usd_amount", "gpus", "usd_gpu_hour", "term_months"]) if (next[k] != null) next[k] = Number(next[k]);
  for (const k of ["usd_monthly", "usd_amount"]) if (next[k] != null && !amountOk(next[k] as number)) return bad(`${k} must be in (0, ${MAX_USD}]`);
  if (next.usd_gpu_hour != null && !((next.usd_gpu_hour as number) > 0 && (next.usd_gpu_hour as number) <= 1000)) return bad("usd_gpu_hour must be in (0, 1000]");
  if (next.gpus != null && !(Number.isInteger(next.gpus) && (next.gpus as number) > 0 && (next.gpus as number) <= 100_000)) return bad("gpus must be a whole number up to 100,000");
  if (next.term_months != null && !(Number.isInteger(next.term_months) && (next.term_months as number) > 0 && (next.term_months as number) <= 120)) return bad("term_months must be 1-120");
  if (next.start_date != null && !sensibleDate(String(next.start_date))) return bad("start_date must be within the last 90 days or the next year");
  if (next.doc_url != null && !String(next.doc_url).startsWith("https://")) return bad("doc_url must be https");
  const rate = (next.usd_gpu_hour ?? o.usd_gpu_hour) as number | null, gpus = (next.gpus ?? o.gpus) as number | null;
  if (("usd_gpu_hour" in next || "gpus" in next) && rate && gpus) next.usd_monthly = Math.round(rate * gpus * HOURS_PER_MONTH * 100) / 100;
  if ("term_months" in next && !("end_date" in next) && o.start_date) next.end_date = addMonths(String(next.start_date ?? o.start_date), Number(next.term_months));
  const keys = Object.keys(next);
  if (!keys.length && !newPayees) return bad(`nothing to change; editable: ${EDITABLE.join(", ")}, hotkey, payees`);
  try {
    if (keys.length) await env.DB.prepare(`UPDATE obligations SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).bind(...keys.map((k) => next[k]), id).run();
  } catch (e) {
    return bad(`rejected: ${(e as Error).message}`);
  }
  if (newPayees) await setPayees(env, id, newPayees);
  return json({ ok: true, id, changed: { ...next, ...(newPayees ? { payees: newPayees } : {}) } });
}

async function adminDelete(env: Env, table: "obligations" | "gamma_purchases" | "burns", id: number): Promise<Response> {
  const stmts = table === "obligations"
    ? [env.DB.prepare("DELETE FROM stage_log WHERE obligation_id = ?").bind(id), env.DB.prepare("DELETE FROM payees WHERE obligation_id = ?").bind(id), env.DB.prepare("DELETE FROM obligations WHERE id = ?").bind(id)]
    : [env.DB.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(id)];
  const r = await env.DB.batch(stmts);
  return r[r.length - 1].meta.changes ? json({ ok: true, deleted: id }) : bad("not found", 404);
}

async function adminVoid(req: Request, env: Env, actor: string, id: number): Promise<Response> {
  const b = (await req.json().catch(() => ({}))) as { reason?: string };
  if (!b.reason?.trim()) return bad("reason required");
  const r = await env.DB.prepare(
    "UPDATE obligations SET status='void', void_reason=?, voided_at=strftime('%Y-%m-%dT%H:%M:%SZ','now'), voided_by=? WHERE id=? AND status='active'",
  ).bind(b.reason.trim().slice(0, 500), actor, id).run();
  return r.meta.changes ? json({ ok: true }) : bad("not found or already void", 404);
}

const DATE_RE = DATE;
async function adminRecord(req: Request, env: Env, table: "gamma_purchases" | "burns"): Promise<Response> {
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return bad("expected JSON");
  const date = String(b.date ?? new Date().toISOString().slice(0, 10));
  if (!DATE_RE.test(date)) return bad("date must be YYYY-MM-DD");
  const opt = (k: string) => (b[k] == null || b[k] === "" ? null : Number(b[k]));
  const txt = (k: string, n = 500) => (typeof b[k] === "string" && b[k] ? String(b[k]).trim().slice(0, n) : null);
  if (table === "gamma_purchases") {
    const gamma = Number(b.gamma);
    if (!(gamma > 0)) return bad("gamma must be > 0");
    const r = await env.DB.prepare("INSERT INTO gamma_purchases (date, gamma, tao, usd, buyer, extrinsic, memo) VALUES (?,?,?,?,?,?,?) RETURNING id")
      .bind(date, gamma, opt("tao"), opt("usd"), txt("buyer", 200), txt("extrinsic", 100), txt("memo")).first<{ id: number }>();
    return json({ ok: true, id: r?.id }, 201);
  }
  const alpha = Number(b.alpha);
  const method = (txt("method") ?? "recycle") as string;
  if (!(alpha > 0)) return bad("alpha must be > 0");
  if (method !== "recycle" && method !== "burn") return bad("method is recycle or burn");
  const r = await env.DB.prepare("INSERT INTO burns (date, alpha, method, extrinsic, memo) VALUES (?,?,?,?,?) RETURNING id")
    .bind(date, alpha, method, txt("extrinsic", 100), txt("memo")).first<{ id: number }>();
  return json({ ok: true, id: r?.id }, 201);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const m = req.method;

    if (m === "OPTIONS") return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" } });
    if (m === "GET" && path === "/api/ledger") return getLedger(env);

    if (path.startsWith("/api/admin")) {
      const actor = await adminActor(req, env);
      if (!actor) return bad("forbidden", 403);
      if (m === "GET" && path === "/api/admin/whoami") return json({ actor });
      if (m === "POST" && path === "/api/admin/obligations") return adminCreateObligation(req, env, actor);
      const v = path.match(/^\/api\/admin\/obligations\/(\d+)\/void$/);
      if (m === "POST" && v) return adminVoid(req, env, actor, Number(v[1]));
      const st = path.match(/^\/api\/admin\/obligations\/(\d+)\/stage$/);
      if (m === "POST" && st) return adminStage(req, env, actor, Number(st[1]));
      const up = path.match(/^\/api\/admin\/obligations\/(\d+)\/update$/);
      if (m === "POST" && up) return adminUpdate(req, env, Number(up[1]));
      const py = path.match(/^\/api\/admin\/obligations\/(\d+)\/payees$/);
      if (m === "POST" && py) return adminPayees(req, env, Number(py[1]));
      const del = path.match(/^\/api\/admin\/(obligations|gamma_purchases|burns)\/(\d+)\/delete$/);
      if (m === "POST" && del) return adminDelete(env, del[1] as "obligations" | "gamma_purchases" | "burns", Number(del[2]));
      if (m === "POST" && path === "/api/admin/gamma") return adminRecord(req, env, "gamma_purchases");
      if (m === "POST" && path === "/api/admin/burns") return adminRecord(req, env, "burns");
      return bad("not found", 404);
    }
    if (path.startsWith("/api/")) return bad("not found", 404);
    return env.ASSETS.fetch(req);
  },
  async scheduled(_c: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runValidator(env));
  },
} satisfies ExportedHandler<Env>;
