const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('static/js/planning.js','utf8'),app=fs.readFileSync('static/js/app.js','utf8');
const ctx={};vm.createContext(ctx);
vm.runInContext(app.slice(app.indexOf('function utcISODate('),app.indexOf('function searchRange('))+app.slice(app.indexOf('function unitDirectory('),app.indexOf('function setUnitStatus(')),ctx);
vm.runInContext(source.slice(source.indexOf('const planOf='),source.indexOf('function selectTabs('))+source.slice(source.indexOf('function reportBounds('),source.indexOf('function monthLabel('))+'\nthis.planRows=planRows;this.planState=planState;this.maintMatch=maintMatch;this.reportStats=reportStats;this.reportBounds=reportBounds;',ctx);
const records=[{type:'T',unit:'A',date:'2026-11-01',createdAt:1,value:'100',unitOfValue:'mi',addedBy:'Agent'},{type:'T',unit:'a',date:'2026-12-05',createdAt:100,value:'150',unitOfValue:'mi',addedBy:'Agent'},{type:'R',unit:'A',date:'2026-12-05',createdAt:2,value:'5',unitOfValue:'hr',addedBy:'Other'}];
const profiles={T_A:{currentValue:200,maintenancePlan:{date:'2026-12-04',createdAt:50}},R_A:{currentValue:50,maintenancePlan:{date:'2026-12-09',createdAt:50}}};
const units=ctx.planRows(records,profiles,{T:100,R:50},'2026-12-10');
assert.equal(units[0].type,'R');assert.equal(units[0].planState,'late');assert.equal(ctx.maintMatch(units[0],'over'),true);
assert.equal(units[1].planState,'completed');assert.equal(ctx.maintMatch(units[1],'scheduled'),false);
const stats=ctx.reportStats(records,'all','2026-11-01','2026-12-31');assert.equal(stats.rows.length,3);assert.equal(stats.units,2);assert.equal(stats.trucks,1);assert.equal(stats.reefers,1);assert.equal(stats.agents[0][1],2);
assert.equal(ctx.reportStats(records,'R','','').rows.length,1);
assert.deepEqual(Array.from(ctx.reportBounds('previous','2026-01-15','')),['2025-12-01','2025-12-31']);
assert.deepEqual(Array.from(ctx.reportBounds('custom','2026-12-10','2024-02')),['2024-02-01','2024-02-29']);
for(const layout of ['desktop','mobile']){const html=fs.readFileSync('static/pages/app-'+layout+'.html','utf8');for(const id of ['screen-maintenance','screen-reports','maintenance-results','report-total','reports-month','report-export'])assert.equal(html.split('id="'+id+'"').length-1,1);}
console.log('Maintenance appointment state, report statistics, dates and both shell structures passed');

// True time series include intermediate zero buckets, distinguish trucks and reefers,
// and use prior history for interval calculations without mixing incompatible measures.
vm.runInContext(source.slice(source.indexOf('function trendBuckets('),source.indexOf('function donutMarkup('))+'\nthis.trendBuckets=trendBuckets;this.intervalAnalytics=intervalAnalytics;this.fleetAnalytics=fleetAnalytics;',ctx);
const trend=ctx.trendBuckets(records.filter(r=>r.date==='2026-12-05'),'2026-12-04','2026-12-06');
assert.equal(trend.granularity,'day');assert.equal(trend.buckets.length,3);assert.equal(trend.buckets[0].total,0);assert.equal(trend.buckets[1].T,1);assert.equal(trend.buckets[1].R,1);assert.equal(trend.buckets[2].total,0);
const monthly=ctx.trendBuckets(records,'2026-08-01','2026-12-31');assert.equal(monthly.granularity,'month');assert.equal(monthly.buckets.length,5);assert.equal(monthly.buckets[4].total,2);
const intervals=ctx.intervalAnalytics(records,records.filter(r=>r.date==='2026-12-05'));assert.equal(intervals.T.average,50);assert.equal(intervals.T.samples,1);assert.equal(intervals.R.average,null);
const bad=records.concat([{type:'T',unit:'A',date:'2026-12-06',createdAt:102,value:'5',unitOfValue:'mi'},{type:'T',unit:'A',date:'2026-12-07',createdAt:103,value:'1000',unitOfValue:'hr'}]);
assert.equal(ctx.intervalAnalytics(bad,bad).T.samples,1);
const health=ctx.fleetAnalytics(records,profiles,{T:100,R:50},'all');assert.equal(Object.values(health).reduce((a,b)=>a+b,0),2);
for(const layout of ['desktop','mobile']){const html=fs.readFileSync('static/pages/app-'+layout+'.html','utf8');for(const id of ['report-health','report-intervals','unit-history-metrics'])assert.equal(html.split('id="'+id+'"').length-1,1);assert.ok(html.includes('<dialog class="oil-confirm-dialog history-popup"'));}
console.log('Analytics: zero buckets, equipment breakdown, comparable intervals, fleet snapshot, and popup structure passed');
