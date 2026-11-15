import assert from 'node:assert/strict';
import { auctionDiscoveryDelay } from './auctionDiscoveryDelay.ts';
const view={version:'auction-automation-v1',timezone:'Asia/Shanghai',today:'2026-11-16',start_time:'09:25:30',end_time:'09:30:00',enabled:false,now:'2026-11-16T00:50:00+08:00'};
assert.equal(auctionDiscoveryDelay(view,false),30000);
assert.equal(auctionDiscoveryDelay(view,true),60000);
for(const now of ['2026-11-16T09:24:30+08:00','2026-11-16T09:25:30+08:00','2026-11-16T09:30:00+08:00'])assert.equal(auctionDiscoveryDelay({...view,now},false),5000,'fixed window stays fast even if disabled');
assert.equal(auctionDiscoveryDelay({...view,now:'2026-11-16T09:24:20+08:00'},false),10000,'idle timer must land at the fast window');
for(const state of ['queued','running','waiting_retry'])assert.equal(auctionDiscoveryDelay({...view,last_run:{state}},false),5000);
for(const state of ['queued','running','waiting_retry']) {
  assert.equal(auctionDiscoveryDelay({...view,last_run:{state,date:view.today}},false),5000);
  assert.equal(auctionDiscoveryDelay({...view,last_run:{state,date:'2026-11-13'}},false),30000,'confirmed historical run does not keep idle discovery fast');
}
for(const bad of [null,{...view,now:'unknown'},{...view,timezone:'UTC'},{...view,start_time:null},{...view,version:'other'},{...view,end_time:'08:00:00'}])assert.equal(auctionDiscoveryDelay(bad,false),5000,'uncertain clocks and failures keep original retry cadence');
console.log('Auction discovery: server clock, window boundary, idle and active/retry modes preserved');
