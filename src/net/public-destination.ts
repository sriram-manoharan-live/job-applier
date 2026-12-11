import { lookup, type LookupAddress, type LookupAllOptions } from "node:dns";
import { BlockList, type LookupFunction } from "node:net";
import { Agent } from "undici";

type LookupAll = (
  hostname: string,
  options: LookupAllOptions,
  callback: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

const specialUse = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) {
  specialUse.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) {
  specialUse.addSubnet(network, prefix, "ipv6");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

function isPublicAddress({ address, family }: LookupAddress): boolean {
  if (family === 4) return !specialUse.check(address, "ipv4");
  return globalV6.check(address, "ipv6") && !specialUse.check(address, "ipv6");
}

/** Give the socket only checked addresses, with no second DNS lookup between check and connect. */
export function publicLookup(resolve: LookupAll = lookup): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, "");
      const allowed = addresses.filter(isPublicAddress);
      const first = allowed[0];
      if (!first) return callback(new Error("Host has no public addresses"), "");
      if (options.all) return callback(null, allowed);
      callback(null, first.address, first.family);
    });
  };
}

export const publicDispatcher = new Agent({ connect: { lookup: publicLookup() } });
