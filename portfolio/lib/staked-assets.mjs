// Registry of assets that LOOK like plain tokens in a wallet but actually represent a
// staked / locked position. Generic trackers list these as ordinary holdings (or miss
// them), which is the specific gap this tracker exists to close.
//
// Keyed by lowercased contract address (EVM) or mint (Solana).

export var STAKED_TOKENS = {
  // --- Solana liquid staking ---
  "msolzycxhdygdzu16g5qsh3i5k3z3kzk7ytfqcjm7so": { kind: "staked", via: "Marinade", underlying: "SOL", note: "liquid staked SOL" },
  "j1toso1uck3rlmjorhttrvwy9hj7x8v9yyac6y7kgcpn": { kind: "staked", via: "Jito",     underlying: "SOL", note: "liquid staked SOL" },
  "bsol4ki7xhbg7v8vfvhqpaqkbfnv1jsvsyrtlmfkwxh":  { kind: "staked", via: "BlazeStake", underlying: "SOL", note: "liquid staked SOL" },
  "jupsoljaxd1dxtfqmeunzlfjlkyevpdmnnqmxkhcxwt": { kind: "staked", via: "Jupiter",  underlying: "SOL", note: "liquid staked SOL" },
  "5on2dunboxqrqcemm2ebkjnbkrcclcpjmvdncv6na1pg": { kind: "staked", via: "Sanctum",  underlying: "SOL", note: "liquid staked SOL" },

  // --- EVM staking derivatives ---
  "0x4da27a545c0c5b758a6ba100e3a049001de870f5": { kind: "staked", via: "Aave Safety Module", underlying: "AAVE", note: "stkAAVE - 20-day cooldown to unstake" },
  "0x44017598f2af1bd733f9d87b5017b4e7c1b28dde": { kind: "staked", via: "pSTAKE",             underlying: "ATOM", note: "stkATOM - liquid staked Cosmos" },
  "0xae7ab96520de3a18e5e111b5eaab095312d7fe84": { kind: "staked", via: "Lido",               underlying: "ETH",  note: "stETH" },
  "0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0": { kind: "staked", via: "Lido",               underlying: "ETH",  note: "wstETH" },
  "0xae78736cd615f374d3085123a210448e74fc6393": { kind: "staked", via: "Rocket Pool",        underlying: "ETH",  note: "rETH" },
  "0xbe9895146f7af43049ca1c1ae358b0541ea49704": { kind: "staked", via: "Coinbase",           underlying: "ETH",  note: "cbETH" },
  "0x0d438f3b5175bebc262bf23753c1e53d03432bde": { kind: "staked", via: "Nexus Mutual",       underlying: "NXM",  note: "wNXM - wrapped mutual stake" },
};

/** LP / position NFTs that represent pooled liquidity rather than a fungible balance. */
export var LP_POSITION_CONTRACTS = {
  "0xc36442b4a4522e871399cd717abdd847ab11fe88": { protocol: "Uniswap V3", note: "position NFT - value requires reading tick range + pool state" },
};

export function stakedInfo(idLower) {
  return STAKED_TOKENS[idLower] || null;
}
export function lpInfo(idLower) {
  return LP_POSITION_CONTRACTS[idLower] || null;
}
