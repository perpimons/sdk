import { createHash } from "node:crypto";
import { toMicro } from "@perpimons/core";
import { decompressFrame } from "./lz4.ts";
import { STATS_URL, type Network } from "./net.ts";

export interface BuilderFill {
  /** Unix time, ms; the file has second precision. */
  time: number;
  user: string;
  coin: string;
  side: "B" | "A";
  px: string;
  sz: string;
  crossed: boolean;
  tif: string;
  isTrigger: boolean;
  twapId: number;
  /** micro-USD */
  builderFee: bigint;
}

const REQUIRED = ["time", "user", "coin", "side", "px", "sz", "builder_fee"] as const;

export class BuilderFileError extends Error {}

export function parseBuilderCsv(text: string): BuilderFill[] {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0) return [];
  const header = lines[0]!.split(",");
  const col = new Map(header.map((h, i) => [h.trim(), i]));
  for (const r of REQUIRED) if (!col.has(r)) throw new BuilderFileError(`builder file is missing column ${r}`);
  const at = (cells: string[], name: string) => cells[col.get(name) ?? -1] ?? "";

  return lines.slice(1).map((line, n) => {
    const c = line.split(",");
    if (c.length !== header.length) throw new BuilderFileError(`row ${n + 1} has ${c.length} cells, header has ${header.length}`);
    const side = at(c, "side");
    if (side !== "Bid" && side !== "Ask") throw new BuilderFileError(`row ${n + 1} has side ${side}`);
    const time = Date.parse(at(c, "time"));
    if (Number.isNaN(time)) throw new BuilderFileError(`row ${n + 1} has time ${at(c, "time")}`);
    return {
      time,
      user: at(c, "user").toLowerCase(),
      coin: at(c, "coin"),
      side: side === "Bid" ? "B" : "A",
      px: at(c, "px"),
      sz: at(c, "sz"),
      crossed: at(c, "crossed") === "true",
      tif: at(c, "tif"),
      isTrigger: at(c, "is_trigger") === "true",
      twapId: Number(at(c, "twap_id") || 0),
      builderFee: toMicro(at(c, "builder_fee")),
    };
  });
}

export function builderFileUrl(builder: string, day: string, network: Network = "mainnet"): string {
  const net = network === "mainnet" ? "Mainnet" : "Testnet";
  return `${STATS_URL}/${net}/builder_fills/${builder.toLowerCase()}/${day}.csv.lz4`;
}

export interface BuilderDay {
  fills: BuilderFill[];
  lastModified: string | null;
  /** sha256 of the compressed file as served, so a result can cite the exact file it came from. */
  sha256: string;
  /** The compressed bytes as served, for callers that keep the original. */
  raw: Uint8Array;
}

/**
 * Fetches one UTC day of a builder's fills. Returns null when the file does not exist, which the bucket reports as
 * 403: either the day had no fills or the file is not published yet (files appear a few hours after the day closes).
 */
export async function fetchBuilderFills(
  builder: string,
  day: string,
  opts: { network?: Network; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<BuilderDay | null> {
  const res = await (opts.fetch ?? fetch)(builderFileUrl(builder, day, opts.network), { signal: AbortSignal.timeout(opts.timeoutMs ?? 60_000) });
  if (res.status === 403 || res.status === 404) return null;
  if (!res.ok) throw new BuilderFileError(`builder file ${day} returned ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder().decode(decompressFrame(bytes));
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { fills: parseBuilderCsv(text), lastModified: res.headers.get("last-modified"), sha256, raw: bytes };
}

export interface UserFees {
  fees: bigint;
  fills: number;
}

export function feesByUser(fills: BuilderFill[]): Map<string, UserFees> {
  const out = new Map<string, UserFees>();
  for (const f of fills) {
    const cur = out.get(f.user) ?? { fees: 0n, fills: 0 };
    cur.fees += f.builderFee;
    cur.fills += 1;
    out.set(f.user, cur);
  }
  return out;
}
