export type Network = "mainnet" | "testnet";

export const API_URL: Record<Network, string> = {
  mainnet: "https://api.hyperliquid.xyz",
  testnet: "https://api.hyperliquid-testnet.xyz",
};

export const STATS_URL = "https://stats-data.hyperliquid.xyz";

/** Unset means testnet, for local runs. Anything else but the two names is a misconfiguration and throws. */
export function networkFrom(value: string | undefined): Network {
  if (value === undefined) return "testnet";
  if (value === "mainnet" || value === "testnet") return value;
  throw new Error(`unknown Hyperliquid network "${value}": use mainnet or testnet`);
}
