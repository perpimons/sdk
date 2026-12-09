import { isAddress, keccak256, toHex, zeroAddress, type Address, type Hex } from "viem";

/**
 * Requests that change an account's medicine are EIP-712 messages signed by the account's main wallet. The message
 * names the action and the hash of its payload, and is good for five minutes.
 */
export const requestTypes = {
  Request: [
    { name: "account", type: "address" },
    { name: "action", type: "string" },
    { name: "payload", type: "bytes32" },
    { name: "issuedAt", type: "uint256" },
  ],
} as const;

export interface RequestContext {
  chainId: number;
  registry: Address;
  genesis: number;
  target: "fork" | "testnet" | "mainnet";
  network: "testnet" | "mainnet";
}

export function requestDomain(context: RequestContext) {
  const { chainId, registry, genesis, target, network } = context;
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error("Invalid medicine chain ID.");
  if (!isAddress(registry, { strict: false }) || registry.toLowerCase() === zeroAddress) throw new Error("Invalid medicine registry.");
  if (!Number.isSafeInteger(genesis) || genesis < 0) throw new Error("Invalid medicine deployment genesis.");
  if (!["fork", "testnet", "mainnet"].includes(target)) throw new Error("Invalid medicine chain target.");
  if (network !== "testnet" && network !== "mainnet") throw new Error("Invalid medicine Hyperliquid network.");
  return {
    name: "Perpimons",
    version: "2",
    chainId,
    verifyingContract: registry,
    // Forks can share mainnet's chain ID and contract addresses.
    salt: payloadHash({ genesis, target, network }),
  } as const;
}

export const REQUEST_MAX_AGE_S = 300;

export interface SignedRequest {
  account: Address;
  action: string;
  payload: Hex;
  issuedAt: number;
  signature: Hex;
}

/** keccak256 of the payload's JSON with keys sorted, so client and server agree byte for byte. */
export function payloadHash(value: unknown): Hex {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
        : v;
  return keccak256(toHex(JSON.stringify(canon(value))));
}

type Signer = { signTypedData: (args: never) => Promise<Hex> };

export async function signRequest(signer: Signer, account: Address, context: RequestContext, action: string, payload: unknown, nowS = Math.floor(Date.now() / 1000)): Promise<SignedRequest> {
  const message = { account, action, payload: payloadHash(payload), issuedAt: BigInt(nowS) };
  const signature = await signer.signTypedData({ account, domain: requestDomain(context), types: requestTypes, primaryType: "Request", message } as never);
  return { account, action, payload: message.payload, issuedAt: nowS, signature };
}
