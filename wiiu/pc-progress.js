// Percent is a weighted completed-stage estimate, not elapsed time.
export function progressFor(stage,target=2048){
 if(/^Play pressed/.test(stage))return 5;
 if(/^Initializing Cemu runtime/.test(stage))return 10;
 if(/^Before pthread/.test(stage))return 52;
 if(/^Preparing .*workers/.test(stage))return 55;
 if(/^Allocating /.test(stage))return 17;
 if(/^Allocated 256/.test(stage))return 22;
 const m=stage.match(/^Memory grown to (\d+) MiB/);
 if(m)return Math.min(48,22+Math.round(26*(Number(m[1])-256)/(target-256)));
 if(/^Shared memory allocated/.test(stage))return 50;
 if(/^Initial workers ready/.test(stage))return 60;
 if(/^Runtime initialized/.test(stage))return 68;
 if(/^Calling game entry/.test(stage))return 72;
 if(/^Game entry dispatched/.test(stage))return 75;
 if(/Cemu Web starting/.test(stage))return 78;
 if(/OPFS.*mount|mounted at \/opfs/i.test(stage))return 81;
 if(/mounted at \/game|game file mount/i.test(stage))return 84;
 if(/WebGPU.*(?:ready|initialized|adapter|device)/i.test(stage))return 89;
 if(/Run title|launching title|RPL link time|Loaded module/i.test(stage))return 94;
 if(/^First emulated frame/.test(stage))return 96;
 if(/^First game draw submitted/.test(stage))return 100;
 return null;
}
