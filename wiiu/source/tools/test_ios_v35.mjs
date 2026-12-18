import {summarize} from '../../ios-check.mjs';
import assert from 'node:assert/strict';
const header='{"timestamp":"2025-01-01 13:09:18 +0100","incident_id":"PRIVATE"}\n';
const log={memoryStatus:{pageSize:16384},processes:[
 {name:'unrelated',reason:'PRIVATE'}, {name:'WebKit.GPU'},
 {name:'com.apple.WebKit.WebContent',reason:'per-process-limit',rpages:16384}]};
const summary=summarize(header+JSON.stringify(log));
assert.equal(summary.victims.length,1);
assert.equal(summary.victims[0].MiB,256);
assert.ok(!JSON.stringify(summary).includes('PRIVATE'));
assert.equal(summarize('{"processes":[]}').match,false);
assert.equal(summarize(header+'{"procName":"WebKit.GPU","exception":{"type":"EXC_BAD_ACCESS"}}').exception,'EXC_BAD_ACCESS');
assert.throws(()=>summarize('invalid'));
console.log('PASS iOS report parsing and filtering');
import {compareTime} from '../../ios-check.mjs';
const start=Date.parse('2025-01-01T15:28:17.470Z');
const event=compareTime('2025-01-01 16:26:12.6999 +0100',start,start+63442);
assert.deepEqual(event,{beforeStart:true,fromStartSec:-125,fromLastSec:-188});
assert.equal(compareTime('2025-01-01 16:29:21 +01:00',start,start+63442).fromLastSec,0);
assert.equal(compareTime('2025-01-01 16:29:21',start,start+63442),undefined);
const sample=summarize(JSON.stringify({procName:'Edge',exception:{type:'EXC_GUARD',subtype:'GUARD_TYPE_FD PRIVATE'},termination:{namespace:'WEBKIT',code:0,reasons:['PRIVATE unresponsive']}}));
assert.equal(sample.guard,'GUARD_TYPE_FD');
assert.deepEqual(sample.hints,['unresponsive']);
assert.ok(!JSON.stringify(sample).includes('PRIVATE'));
