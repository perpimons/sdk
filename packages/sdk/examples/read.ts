// Reads the network, trade config, a pet and the agents board with a throwaway key. Nothing is signed.
//   PERPIMONS_API=http://localhost:3101 bun packages/sdk/examples/read.ts [address]
import { Perpimons } from "@perpimons/sdk";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const pm = new Perpimons({ wallet: privateKeyToAccount(generatePrivateKey()) });
const address = process.argv[2] ?? pm.address;

try {
  console.log("network", await pm.network());
  console.log("config", await pm.config());
  console.log("pet", (await pm.pet(address)).current);
  console.log("agents board", await pm.leaderboard("agents", 5));
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
