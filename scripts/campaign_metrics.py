"""Summon's on-chain activity on Base Sepolia, from Blockscout's public API (no key): rounds the factory
opened, and in them every pledge, fill, claim, refund and withdrawal; swaps through SummonSwap; the distinct
wallets behind them; and the transactions that emitted any of these events. Test USDC has 6 decimals.

    python3 scripts/campaign_metrics.py

Every wallet counted so far is one of the project's own demo or test wallets (see README, "Known limits").
"""
import json,urllib.request,time,collections
B='https://base-sepolia.blockscout.com/api/v2'
def get(u):
    for i in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(u,headers={'User-Agent':'metrics'}),timeout=30) as r: return json.load(r)
        except Exception as e: time.sleep(2)
    raise SystemExit('fail '+u)
def logs(addr):
    out=[];q=''
    while True:
        d=get(f'{B}/addresses/{addr}/logs'+q); out+=d['items']
        n=d.get('next_page_params')
        if not n: return out
        q='?'+'&'.join(f'{k}={v}' for k,v in n.items())
T=dict(RO='0xf6c00a169d918e8158ff8acb540991f0073f7383263417f58b1a383b1f393c35',PL='0xb8765119b6cc15a7b5d15b95f6c505f2f3c24754824af1892788aad4c0e9945f',
FI='0x41a2b55e1615b51de608e9c7ed8de8db66e58c4c0f1cec19849f538217f8d94d',CL='0x987d620f307ff6b94d58743cb7a7509f24071586a77759b77c2d4e29f75a2f9a',
RF='0xd7dee2702d63ad89917b6a4da9981c90c4d24f8c2bdfd64c604ecae57d8d0651',SW='0xf11f4acdea1fbba296a66106511fcc144164a6a8024c4943bf744b92140c1cb4',
WD='0x92ccf450a286a957af52509bc1c9939d1a6a481783e142e41e2499f0bb66ebc6')
w=lambda d,i: int(d[2+64*i:2+64*(i+1)],16)
addr=lambda t: '0x'+t[-40:]
fac=logs('0xc1Dc57aEf69e96B7817fC801f003AFA1a59EE7B9')
rounds=[addr(l['data'][2:66]) for l in fac if l['topics'][0]==T['RO']]
txs=set(); wallets=set(); c=collections.Counter(); usd=collections.Counter()
for l in fac: txs.add(l['transaction_hash'])
for r in rounds:
    for l in logs(r):
        t0=l['topics'][0]; txs.add(l['transaction_hash']); d=l['data']
        if t0==T['PL']: c['pledges']+=1; usd['pledged']+=w(d,0); wallets.add(addr(l['topics'][1]))
        elif t0==T['FI']: c['fills']+=1; usd['filled']+=w(d,3); wallets.add(addr(l['topics'][1]))
        elif t0==T['CL']: c['claims']+=1; wallets.add(addr(l['topics'][1]))
        elif t0==T['RF']: c['refunds']+=1; wallets.add(addr(l['topics'][1]))
        elif t0==T['WD']: c['withdrawals']+=1
sw=logs('0x6C584a7B9eD6C2137494fFd3D651713B175c6527')
for l in sw:
    if l['topics'][0]==T['SW']: c['swaps']+=1; wallets.add(addr(l['topics'][2])); txs.add(l['transaction_hash'])
print('rounds',len(rounds)); print(dict(c)); print({k:v/1e6 for k,v in usd.items()}); print('wallets',len(wallets),sorted(wallets)); print('txs',len(txs))
