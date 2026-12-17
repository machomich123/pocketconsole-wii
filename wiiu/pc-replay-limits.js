// Reproduce the validated desktop dynamic-binding policy on a higher-limit adapter.
// Does not invent features or claim the actual device is a different GPU.
function pcEffectiveLimit(key, actual, replay, mobileLimits) {
 if(typeof actual!=="number")return actual;
 const other=replay?.limits?.[key];
 let value=typeof other==="number"&&Number.isFinite(other)?(key.startsWith("min")?Math.max(actual,other):Math.min(actual,other)):actual;
 if(mobileLimits&&key==="maxDynamicUniformBuffersPerPipelineLayout")value=Math.min(value,10);
 if(mobileLimits&&key==="maxDynamicStorageBuffersPerPipelineLayout")value=Math.min(value,8);
 return value;
}
function pcConstrainRequestedLimits(required,adapterLimits,target) {
 const out={...required};
 if(!target)return out;
 // Only constrain explicitly requested fields: other values remain real device defaults.
 for(const k of Object.keys(out)){
  const actual=adapterLimits[k],cap=target[k];
  if(typeof actual!=="number"||!Number.isFinite(cap))continue;
  out[k]=k.startsWith("min")?Math.max(actual,cap,out[k]):Math.min(actual,cap,out[k]);
 }
 return out;
}
