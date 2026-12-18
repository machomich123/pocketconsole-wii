import {summarize} from '../../ios-check.mjs';
import assert from 'node:assert/strict';
const header='{"timestamp":"2026-12-18 13:09:18 +0100","incident_id":"PRIVATE"}\n';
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
