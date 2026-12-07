#!/usr/bin/env node
// Headless admin for the Layer 1 ledger. Token: subnet/keys/admin-token.txt.
//
//   node admin.mjs list
//   node admin.mjs contract --title "2x 8xB300" --hotkey 5F... --usd-gpu-hour 4.50 --gpus 16 --term-months 36 [--stage sourcing|signed|active] [--start 2026-12-18] [--counterparty X] [--doc-url https://..] [--doc-sha256 ..] [--memo ..]
//      (or --usd-monthly 52560 instead of --usd-gpu-hour/--gpus; default stage signed; active needs --start)
//   node admin.mjs stage <id> sourcing|signed|active|complete [--date 2026-12-18] [--note "delivered"]
//   node admin.mjs edit <id> --usd-gpu-hour 4.25 --title "..." --start-date 2026-12-18   (any field, dashes or underscores)
//   node admin.mjs delete <id>   |   delete-gamma <id>   |   delete-burn <id>
//   node admin.mjs expense  --title "Colocation, Dec" --usd 12000 --date 2026-12-01 [--category colocation] [--counterparty X] [--doc-url ..] [--memo ..]
//   node admin.mjs gamma    --date 2026-12-20 --gamma 1200 [--tao 8] [--usd 1250] [--buyer "SN64"] [--extrinsic 0x..] [--memo ..]
//   node admin.mjs burn     --date 2026-12-20 --alpha 5000 [--method recycle|burn] [--extrinsic 0x..] [--memo ..]
//   node admin.mjs void <id> --reason "entered twice"
//
// Base URL: L1_BASE env, default https://layer1compute.com
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.L1_BASE || "https://layer1compute.com";
const TOKEN = fs.readFileSync(path.join(here, "keys/admin-token.txt"), "utf8").trim();

const [cmd, ...rest] = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith("--")) flags[rest[i].slice(2)] = rest[++i];
  else pos.push(rest[i]);
}

async function post(p, body) {
  const r = await fetch(BASE + p, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`${r.status} ${j.error ?? JSON.stringify(j)}`);
  return j;
}

const usd = (n) => "$" + Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });

try {
  if (cmd === "contract") {
    console.log(await post("/api/admin/obligations", {
      kind: "contract", title: flags.title, hotkey: flags.hotkey, stage: flags.stage,
      usd_gpu_hour: flags["usd-gpu-hour"] != null ? Number(flags["usd-gpu-hour"]) : undefined,
      gpus: flags.gpus != null ? Number(flags.gpus) : undefined,
      usd_monthly: flags["usd-monthly"] != null ? Number(flags["usd-monthly"]) : undefined,
      term_months: Number(flags["term-months"]), start_date: flags.start,
      counterparty: flags.counterparty, memo: flags.memo, doc_url: flags["doc-url"], doc_sha256: flags["doc-sha256"],
    }));
  } else if (cmd === "edit") {
    const body = Object.fromEntries(Object.entries(flags).map(([k, v]) => [k.replace(/-/g, "_"), v]));
    console.log(await post(`/api/admin/obligations/${pos[0]}/update`, body));
  } else if (cmd === "delete") {
    console.log(await post(`/api/admin/obligations/${pos[0]}/delete`, {}));
  } else if (cmd === "delete-gamma") {
    console.log(await post(`/api/admin/gamma_purchases/${pos[0]}/delete`, {}));
  } else if (cmd === "delete-burn") {
    console.log(await post(`/api/admin/burns/${pos[0]}/delete`, {}));
  } else if (cmd === "stage") {
    console.log(await post(`/api/admin/obligations/${pos[0]}/stage`, { stage: pos[1], date: flags.date, note: flags.note }));
  } else if (cmd === "expense") {
    console.log(await post("/api/admin/obligations", {
      kind: "expense", title: flags.title, usd_amount: Number(flags.usd), start_date: flags.date,
      category: flags.category, counterparty: flags.counterparty, memo: flags.memo, doc_url: flags["doc-url"],
    }));
  } else if (cmd === "gamma") {
    console.log(await post("/api/admin/gamma", { date: flags.date, gamma: flags.gamma, tao: flags.tao, usd: flags.usd, buyer: flags.buyer, extrinsic: flags.extrinsic, memo: flags.memo }));
  } else if (cmd === "burn") {
    console.log(await post("/api/admin/burns", { date: flags.date, alpha: flags.alpha, method: flags.method, extrinsic: flags.extrinsic, memo: flags.memo }));
  } else if (cmd === "void") {
    console.log(await post(`/api/admin/obligations/${pos[0]}/void`, { reason: flags.reason }));
  } else if (cmd === "list") {
    const j = await (await fetch(BASE + "/api/ledger", { cache: "no-store" })).json();
    for (const o of j.obligations) {
      const amt = o.kind === "contract"
        ? `${usd(o.usd_monthly)}/mo, ${o.term_months} mo${o.start_date ? `, ${o.start_date}→${o.end_date}` : ""}`
        : `${usd(o.usd_amount)} ${o.start_date}`;
      const st = o.kind === "contract" ? o.stage : "expense";
      console.log(`#${o.id} ${st.padEnd(8)}${o.status === "void" ? " VOID" : ""} ${o.title} | ${amt} | accrued ${usd(o.accrued)} paid ${usd(o.paid)}`);
    }
    for (const g of j.gamma_purchases) console.log(`gamma #${g.id} ${g.date} ${g.gamma} γ ${g.tao ?? ""} TAO ${g.buyer ?? ""}`);
    for (const b of j.burns) console.log(`burn #${b.id} ${b.date} ${b.alpha} α (${b.method})`);
    console.log("weights:", j.weights.map((w) => `${w.role} ${(w.u16 / 655.35).toFixed(2)}%`).join(", "));
  } else {
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 16).join("\n"));
  }
} catch (e) {
  console.error("error:", e.message);
  process.exit(1);
}
