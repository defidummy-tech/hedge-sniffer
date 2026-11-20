# Unified portfolio tracker

One view across on-chain wallets, Hyperliquid, protocol staking, and broker equities.

```bash
node scripts/portfolio.mjs          # summary + holdings
node scripts/portfolio.mjs --all    # also show dust / unpriced / quarantined
node scripts/portfolio.mjs --json   # machine-readable
```

Or the dashboard at `/portfolio` (`npm run dev`), which adds the analysis layer:
a value chart, 24h moves, exposure breakdowns and concentration measures.

## Analysis (`/portfolio/analysis`)

Risk and correlation, measured over the history window across the largest exposures,
grouped by what they are exposure *to* rather than where they are held.

- **Value and P&L over time** — a rotatable 3D ridgeline, one ridge per holding across
  the window. Three modes: **Value** (dollars, so big positions dominate — which is the
  point), **P&L** (gain or loss against the window start, losses below the floor plane),
  and **% change** (which puts a small holding and a large one on the same footing).
  Drag to rotate, scroll to zoom, shift-drag to pan, hover a bar for its exact figure.
- **Correlation space** — assets embedded in 3D by correlation distance, rotatable.
- **Correlation matrix** — red moves together, blue moves opposite, grey unrelated.
- **Risk and return** — volatility (or drawdown) against period return, sized by weight.
- **Drawdown** — how far below its running peak the portfolio sat each day.
- **Exposures** — the same numbers as a table, readable without colour.

**Diversification ratio** is the weighted-average volatility of the parts divided by the
volatility of the whole. Above 1 means the mix is calmer than its components; the gap is
what diversification is actually buying.

**Return / risk** is deliberately not called a Sharpe ratio — no risk-free rate is
subtracted.

### Why one chart is 3D and the others are not

3D distorts quantitative comparison: perspective shrinks the far side and nearer marks
hide what is behind them, so a 3D bar or pie reads wrong by construction and rotating it
does not help. None of the magnitude charts use it.

Two charts here are the exception, because their data genuinely has three dimensions.
The ridgeline is asset x time x value — every holding has its own curve through the
same days — so rotating it shows which positions carry the mass, when moves happened,
and which ridges share a silhouette. It is for **shape and timing**; precise magnitudes
belong to the table, and the chart says so under itself.

The correlation space is the other, because the data genuinely has three dimensions.
Assets are positioned by correlation distance, and no flat projection of that structure
is the correct one — clusters that appear merged from one angle separate from another,
which is the thing rotation is for. Even there, size is encoded as the area of a
flat disc rather than the volume of a solid, and is not scaled by depth, so position
sizes stay comparable wherever a mark happens to sit.

## Forward-looking risk

The analysis page carries a risk forecast. It is worth being precise about what it does
and does not claim.

**It does not predict returns.** There is no honest way to do that from this data, and
nothing here tries. The simulation has the historical drift deliberately **removed**, so
a median near zero is by construction rather than a view. What remains is dispersion —
how far things could plausibly move — which volatility clustering and persistent
correlations do make estimable.

**Method: vector bootstrap.** Each simulated day is a whole historical day resampled at
random, every asset's return from that same day kept together. That preserves the real
correlation structure and the real fat tails without assuming a normal distribution,
which would badly understate the tails for a book this crypto-heavy.

| Output | Meaning |
|---|---|
| **95% / 99% VaR** | The loss exceeded on 1 day in 20, and 1 in 100 |
| **Expected shortfall** | The *average* loss on those bad days — how bad a bad day actually gets |
| **Stress scenarios** | A shock to one holding, others moved by beta to it |
| **Liquidation risk** | Chance each perp *touches* its liquidation price within a month |

Liquidation counts a path the first time it crosses, not merely whether it ends beyond —
which is the difference between being liquidated and a round trip.

### External inputs, ranked by how much they deserve

Not everything that looks like information is worth acting on, so the hierarchy is
explicit and only the top tier touches any number.

1. **Implied volatility** — Deribit's DVOL for crypto, VIX for equities. The only
   genuinely forward-looking input: real money, continuously repriced, about the next
   30 days rather than the last 90. This is the one that adjusts the risk figures,
   by rescaling the simulation to match what the options market charges (filtered
   historical simulation — the shape and correlations stay as observed, only the
   magnitude is stretched).

   The comparison is like-for-like or it is worthless: VIX prices the **S&P 500**, so
   it is compared against the **index's** realised volatility, never against single
   stocks, which are always more volatile than the index containing them. Getting that
   wrong scales equity risk *down* exactly when it should go up.

2. **Positioning** — funding rates and open interest on the markets actually held.
   Sentiment expressed with capital at risk and a carrying cost. A long paying funding
   is both bleeding and standing in a crowded queue, which is what makes a liquidation
   cascade possible. Builder dexes are separate clearinghouses, so funding is fetched
   per dex.

3. **Sentiment indices** — Fear & Greed. Derived from price and volatility, so it
   largely restates what already happened. Shown as context; feeds nothing.

**Social-media sentiment is deliberately excluded.** Retail post-scraping is dominated
by bots and promotion, its out-of-sample record for predicting returns is poor, and the
usable feeds are paid. Funding rates are the same idea done properly — what people did
with money, not what they posted.

### What it cannot tell you

- A bootstrap only recombines days it has **seen**. With ~90 days of history the extreme
  tail is understated by construction.
- **Market risk only.** A contract exploit, a protocol failure, an exchange freezing
  withdrawals, a venue delisting a token — none of it is here, and for this portfolio
  those are not small risks.
- Correlations are measured over the same short window and tend to **converge towards 1
  in a real crash**, which makes diversification look better here than it behaves then.
- Scenario rows beyond the shocked asset are **beta-implied**: how holdings usually move
  when that factor moves, not what they will do this time.

### Not every holding appears here

The correlation matrix, the ridgeline and the exposures table all show the **largest
exposures, not all of them** — a matrix of fifty names is unreadable, and a ridgeline of
fifty ridges is a hairball. The page states how many it is showing, what share of value
that covers, and how many it left out; hover that figure for the list.

If something you expect is missing it is almost always the ranking cap, not a bug. Two
other reasons are possible: an exposure below $50, or one without enough overlapping
price history to correlate against anything.

### A caveat that applies to all of it

These are the risk characteristics of the portfolio **as it stands today**, measured by
valuing current holdings at past prices. They describe what you are exposed to now,
which is usually the more useful question — but they are not a record of how the
portfolio actually performed, because they cannot know what you held at the time.

## Reading the dashboard

**Portfolio value** has two lines, and they mean different things:

- **Reconstructed** (green) — today's quantities valued at each past day's real
  prices. It answers *"what would what I hold now have been worth then"*. It is **not
  your performance**: it cannot know what you actually held, so trades, deposits and
  withdrawals are invisible, and a position opened yesterday is projected backwards as
  if you had always had it.
- **Recorded** (amber) — actual measured totals, one per day, written from the first
  run onwards. This one does include the effect of trades. It needs two days before it
  can draw a line.

The header says what share of value the chart covers; anything with no usable price
history is excluded and named under Sources.

**What you own** groups by economic exposure rather than by location — tokenised NVIDIA
on BNB Chain is semiconductor risk, not "crypto" risk, and a perp on silver is a
commodity position. Grouping by wallet would hide that.

**Underlying** is the view worth checking first. The same bet often sits in several
places — a broker holding, a tokenised version and a perp — and only looks diversified
until they are added together.

**Effective holdings** is 1/HHI: the number of equally-sized positions the portfolio is
equivalent to. Lower than the position count means concentration.

**Perp leverage** is notional over margin. The table shows distance to liquidation per
position, coloured once it gets close.

## Why this exists

Generic trackers miss staked positions. This one treats `staked`, `unbonding`, `lp` and
`perp` as first-class kinds rather than flattening everything into "tokens you hold".
Position types it picks up that a wallet-balance scan does not:

| Position type | Why a generic tracker misses it |
|---|---|
| Protocol staking (e.g. Venice.ai VVV) | Locked in a staking contract — invisible as a wallet balance |
| Hyperliquid validator delegations | Needs a separate `delegations` API call |
| `stkAAVE` | Looks like a plain ERC-20; is actually staked AAVE on a 20-day cooldown |
| `stkATOM` | Liquid-staked Cosmos, held on Ethereum |
| `mSOL`, `jitoSOL`, `bSOL` | Liquid-staked SOL |
| `wNXM` | Wrapped Nexus Mutual stake |
| Solana native stake accounts | Not token accounts at all — a separate program scan |
| Raydium farm deposits | Staked RAY lives in a farm ledger account, not a token account |
| Hyperliquid builder-dex perps | HIP-3 dexes need `clearinghouseState` **per dex name** |
| Hyperliquid vault deposits | Reported only by `userVaultEquities` |
| Kamino lending obligations | Program accounts, not tokens — and leveraged, so the borrow leg counts too |
| BNB Chain RWA tokens | Needs an explicit token list; no keyless explorer API |

## Setup

**This repo is public.** Your real addresses and share counts live in gitignored
files; only redacted `.example.json` templates are committed. On a fresh clone:

```bash
cd portfolio/config
cp wallets.example.json   wallets.json
cp equities.example.json  equities.json
cp overrides.example.json overrides.json
```

Then fill them in. Never rename a real config to `*.example.json` — that commits it.

## Configuration

Everything lives in `portfolio/config/` (all three are gitignored):

- **`wallets.json`** — addresses to scan, and protocol staking contracts to read.
- **`equities.json`** — broker holdings. **Quantities are manual**; prices are live.
  After a trade, update `qty`. Nothing else needs touching.
- **`overrides.json`** — `dustUsd` threshold, plus `denylist` / `allowlist` of
  contract addresses or mints.

### Adding a wallet

```json
{ "id": "evm-cold", "label": "Cold wallet", "address": "0x…",
  "kind": "evm", "chains": ["ethereum", "base", "arbitrum"] }
```

`kind` is one of `evm`, `solana`, `bitcoin`, `hyperliquid`. One address can appear
under several entries — a Hyperliquid account and an EVM wallet are different
`kind`s and are collected separately.

Every position is namespaced by the wallet it came from and tagged with that
wallet's `label`, so two accounts holding the same asset on the same venue stay
distinct rather than silently merging. `label` is what the dashboard's Account
breakdown and grouping show, so make it something you will recognise.

### Adding a staked asset the tracker doesn't know

Staking derivatives that sit in a wallet as ordinary tokens are listed in
`portfolio/lib/staked-assets.mjs`, keyed by lowercased contract address or mint.
Add an entry and it gets reclassified from `spot` to `staked` automatically.

## How numbers are kept honest

The headline total counts **only** positions in the `ok` bucket. Everything else is
subtotalled separately and shown in its own tab, never silently folded in or dropped:

- **`dust`** — real but below `dustUsd`.
- **`unpriced`** — no price source would quote it. Mostly dead tokens and spam.
- **`spam`** — unsolicited airdrops that imitate real tokens, and tokens whose name
  promises a return. Several in these wallets spell their ticker with Cyrillic
  lookalikes and carry a "claim" URL. **Do not interact with them** — approving one is
  how wallets get drained. Heuristics do not catch everything: a scam with an ordinary
  name still reads as a genuine holding, so `overrides.json` has a `denylist` of
  contracts to always quarantine, with `_denylistNotes` to record why.
- **`unverified`** — the tracker can read a number but can't confirm what it means.

Every row carries its `priceSource`, so any figure can be traced to whoever quoted it.
A collector that fails is reported as *failed*, never as zero — a silent zero is how a
tracker ends up quietly disagreeing with the exchange.

Two deliberate non-obvious choices:

- **Perps are valued at margin + unrealized PnL, not notional.** Counting notional
  would wildly overstate the portfolio.
- **Explorer balances are re-read on-chain.** Blockscout is used to discover *which*
  tokens an address has touched, but every balance is then verified with `balanceOf`
  via multicall. Indexed balances go stale through token migrations — a completed
  MKR→SKY conversion kept reporting the old MKR balance, which would have added several
  thousand dollars of tokens that no longer exist. The index is a candidate list; the
  chain is the truth.

- **Two different staking contracts sit next to each other on Base.** `StakingV2`
  (proxy `0x321b7ff7…`) is Venice.ai and stakes VVV into sVVV. The thirdweb
  `StakingWithUnbonding` at `0xfF9Ddab7…` is Crestal Nation and stakes NATION. They are
  easy to confuse because the wallet interacts with both; `StakingWithUnbonding` does
  not expose `stakingToken()`, so its token must be read from `STAKING_TOKEN`. Reading
  the wrong one and assuming the token mislabels one protocol's position as another's.

## Known gaps

- **Raydium LP farms** — single-sided RAY staking is read and priced. Deposits into
  *LP* farms are detected but listed unvalued, since pricing an LP token needs the
  pool's reserves. CLMM position NFTs are detected via the position PDA.
- **Raydium pending rewards** — not computed; it needs the farm's reward accumulator.
- **Uniswap V3 LP** — a position NFT is held on Ethereum but is listed unvalued.
  Pricing it means reading the tick range and pool state.
- **Solana NFTs** — listed unvalued. Floor prices need a marketplace API.
- **BNB Chain token discovery is manual.** There is no keyless token-balance API for
  BSC, so its token contracts are listed under `chainTokens.bsc` in `wallets.json` and
  read with on-chain `balanceOf`. A wrong address is harmless — the balance reads 0 and
  the row is dropped — but a token you buy later will not appear until it is added.
  Discovery there instead walks PancakeSwap's public token list and runs `balanceOf`
  over every entry, keeping only the ones with a real balance — keyless, and it picks
  up new purchases automatically as long as the token is on that list. Anything not on
  it still needs a `chainTokens` entry.
- **Public Solana RPC rate-limits.** Set `SOLANA_RPC_URL` to a paid endpoint if
  collection starts failing.

## Desktop widget

A compact always-on-top window at `/portfolio/widget` — net worth, today's move, a
30-day sparkline, the biggest movers and the liquid/staked/borrowed split. Not the
dashboard scaled down: a widget is read in glances, so it carries only what answers
"is anything happening", with the full view one click away.

Launch it with the **Portfolio Widget** shortcut on the Desktop, or:

```bat
scripts\widget.cmd          REM open it
scripts\widget.cmd /top     REM ...and pin it above other windows
```

The launcher starts the server if it is not already running, waits for it to answer,
then opens the page in the browser's app mode — no tabs, no address bar. It uses Edge
(always present on Windows 11) or Chrome, with its own user-data-dir so the window
stays out of your normal browsing session and keeps its own size and position.

Always-on-top goes through the Win32 window manager in `scripts/pin-window.ps1`, since
no browser exposes a switch for it. Nothing is installed and nothing changes
permanently — the flag lives on that window and dies with it. To unpin without
closing:

```powershell
powershell -File scripts\pin-window.ps1 -Unpin
```

The widget reads the same cached snapshot as the dashboard rather than forcing its own
collection, so running both costs no extra upstream traffic.

## On your phone

The server listens on localhost, which a phone cannot reach, so something has to
change. All three options below keep the data private — none of them put it on the
public internet.

**Nothing is reachable from another device until you set a token.** Remote requests
are refused outright while `PORTFOLIO_ACCESS_TOKEN` is unset, because an unset secret
should fail closed rather than open. Localhost never needs it.

### Same Wi-Fi (simplest)

```bat
npm run dev:lan
```

Then on the phone, once, open `http://<your-pc-ip>:3000/portfolio/widget?k=<token>`.
The token is swapped for an httpOnly cookie and stripped from the URL, so it does not
linger in history or a screenshot. After that the plain URL works for 90 days.

Works only while the PC is awake, on the same network. Note that `dev:lan` exposes the
port to **everyone on that Wi-Fi** — the token is what stands between them and your
net worth, which is exactly why it is not optional. Think twice on café or office
networks.

### Anywhere, privately (recommended)

Install [Tailscale](https://tailscale.com) on the PC and the phone. They join a private
network of your own; nothing is published. Then `npm run dev:lan` and use the PC's
Tailscale name. This works off your home network, survives IP changes, and
`tailscale serve` can put real HTTPS in front — which is what lets Android install it
as a proper app.

### Add it to the home screen

With the page open on the phone: **iOS** Share → Add to Home Screen; **Android**
menu → Install app / Add to Home Screen. You get the generated icon, no address bar,
and it launches like an app. Android only offers a true install over HTTPS, hence the
Tailscale suggestion; over plain http it still works as a home-screen shortcut.

Icons are generated, not committed as design assets:

```bash
node scripts/make-icons.mjs
```

## Checking the unpriced tail

```bash
node scripts/check-unpriced.mjs
```

Positions the tracker cannot price are excluded from net worth. That is the safe
default, but it leaves holdings in limbo — dead, or merely missing a feed? This asks
what each could actually be **sold** for: any DEX pair and its depth on-chain, and the
live bid book on Hyperliquid.

Worth re-running after a token migration, since a token moving to a new contract looks
identical to one going to zero.

### Quoted price is an opinion; the bid is a fact

Hyperliquid spot balances are valued from their **order book**, not from `markPx`,
because that field proved unreliable in both directions on HIP-1 tokens: one here
marks at $11.59 against a real best bid of $0.0000002 — overstating by a factor of 58
million — while another marks near zero yet has genuine bids hundreds of dollars deep.
Taking marks at face value would have booked seven figures of value that cannot be sold
for the price of a coffee, and simultaneously discarded real money.

So a spot row shows what walking the live bids would actually pay, and says so in its
flags. If the book cannot absorb the whole position, the row says that too.

## Keeping it current

**Prices and on-chain balances** are fetched fresh on every collection — nothing is
cached beyond 60 seconds. **Broker share counts are not**: they come from screenshots
and sit in `equities.json` until you edit them. Update `qty` after a stock trade;
the price updates itself.

**The dashboard polls every 60 seconds** while its tab is visible, and pauses when it
is hidden so a forgotten background tab does not keep eleven upstreams busy. The header
shows a live dot and how stale the data is; the Live button pauses it.

Background polls **read the cache**; only the Refresh button forces a collection, and
even that is honoured at most once every 45 seconds. This matters more than it sounds:
a collection takes longer than the poll interval, so a timer that forces one means the
server never serves a cached result and collects nose-to-tail forever. Several open
tabs compound it until every request takes minutes — which is exactly what happened
before the poll was changed to read the cache.

**A Windows scheduled task** records one snapshot per day:

| | |
|---|---|
| Task | `HedgeSniffer Portfolio Snapshot` |
| Runs | `scripts/snapshot.cmd` daily at 22:30 (after the US close) |
| Log | `portfolio/snapshots/_run.log` |

This matters because the measured history line can only have a point for a day that
was actually recorded. A missed day is a permanent hole — nothing can reconstruct what
was held then.

**A recorded day is only as good as the run that produced it.** A partial collection
yields a total that is too low by an unknown amount, and on disk it is indistinguishable
from a real crash. Exactly that happened here: eight partial runs put an apparent 67%
drawdown into the record against a real figure of 29%, with the worst file collecting 25
positions where a healthy run collects 81.

Snapshots now carry `incomplete`, the failing sources and a source-health count. A
partial run never overwrites a complete one for the same day, and `measuredSeries()`
excludes unsound days and reports which ones rather than dropping them quietly. Older
files predate the flag, so they are judged on shape instead: far fewer positions or
venues than a typical run means a source was lost, whatever the file claimed at the
time.

Two defaults were left in place because changing them needs an elevated process:
the task will **not** catch up a run missed while the machine was off, and will **not**
start while on battery. To fix both, in an **Administrator** PowerShell:

```powershell
$t = 'HedgeSniffer Portfolio Snapshot'
$s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
     -DontStopIfGoingOnBatteries -RunOnlyIfNetworkAvailable `
     -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances IgnoreNew
$d = New-ScheduledTaskTrigger -Daily -At 22:30
$l = New-ScheduledTaskTrigger -AtLogOn; $l.Delay = 'PT5M'
Set-ScheduledTask -TaskName $t -Trigger $d,$l -Settings $s
```

To change the time, or remove it entirely:

```powershell
schtasks /Change /TN "HedgeSniffer Portfolio Snapshot" /ST 18:00
schtasks /Delete /TN "HedgeSniffer Portfolio Snapshot" /F
```

## Secrets

`.env.local` is gitignored and holds optional keys:

| Variable | Effect |
|---|---|
| `ETHERSCAN_API_KEY` | Token discovery on Ethereum and Arbitrum. **The free tier does not cover BNB Chain or Base** — it returns "Free API access is not supported for this chain" — so it does not help there. Optional; Blockscout already covers both those chains. |
| `SOLANA_RPC_URL` | A paid Solana RPC; the public one rate-limits under load. |

Both the CLI and the dashboard read it. Neither is required.

Discovery strategy per chain, in order: explorer index (Blockscout) → Etherscan V2 if a
key is set and the chain is covered → public token list → the explicit `chainTokens`
entries. Whatever the source, every candidate balance is confirmed with an on-chain
`balanceOf`, so a bad or stale candidate drops out instead of inventing a holding.

### When the warnings say "fell back"

Those are informational, not failures — but they are not all equally harmless.

Blockscout's Base and Arbitrum instances now sit behind Cloudflare and answer a plain
request with a challenge page, which surfaces as HTTP 403. Nothing is broken on your
side and the data still exists; a scripted fetch simply cannot pass a JS challenge.

- **Falling back to Etherscan is complete.** It enumerates what the address actually
  touched, so coverage is as good as the explorer's.
- **Falling back to a token list is NOT complete.** A list can only propose tokens that
  are *on* it. Anything obscure is invisible — and invisible is worse than unpriced,
  because an unpriced holding at least appears somewhere you might notice it.

That gap is real: a token held on Base here is absent from CoinGecko's list and was
being missed entirely until it was named in `chainTokens`. If you buy something
obscure on a chain whose warning mentions `token-list`, add its contract there.

## Price sources

| Asset class | Source | Key needed |
|---|---|---|
| Equities, FX | Yahoo Finance chart endpoint | no |
| Kamino lending | Kamino public API | no |
| EVM + Solana tokens | DefiLlama | no |
| Hyperliquid | Hyperliquid info API | no |
| Bitcoin | Blockstream + DefiLlama | no |
