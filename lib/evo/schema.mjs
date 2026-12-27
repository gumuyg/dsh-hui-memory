export const kinds = ['experience','fact','preference','knowledge','lesson','hypothesis',
  'core','card','goal','document','passage','entity','issue','policy'];
export const fields = ['id','space','kind','claim','body','truth','at','recorded','source','evidence','confidence',
  'importance','strength','version','until','status','conflict','replaces','zone','lastSettle','uses','extra'];
const str = {type:'string'}, id={...str,minLength:1,maxLength:256};
const time={type:'integer',minimum:0}, score={type:'number',minimum:0,maximum:1};
const version={type:'integer',minimum:1};
const obj=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const evidence={type:'array',maxItems:128,items:obj({id,version,locator:str})};
export const memorySchema=obj({
  id,space:id,kind:{enum:kinds},claim:{...str,minLength:1,maxLength:8192},body:{...str,maxLength:4000000},
  truth:{enum:['fact','inference','firsthand','reported','disputed']},at:time,recorded:time,source:id,evidence,
  confidence:score,importance:score,strength:score,version,until:{anyOf:[time,{type:'null'}]},
  status:{enum:['active','fixed','deep','superseded','archived','pending']},conflict:{type:'boolean'},
  replaces:{anyOf:[id,{type:'null'}]},zone:{enum:['memory','internal','external']},lastSettle:time,uses:time,extra:{type:'object'}
});
export const eventSchema=obj({id,space:id,module:{enum:['memory','replay','recall','injection','atlas','brain','docs','reflection','config','vector','access']},
  type:id,at:time,object:id,version:time,evidence,confidence:score,result:{type:'object'},task:str});
export const inputSchema={...memorySchema,properties:Object.fromEntries(['kind','claim','body','confidence','importance','at','until'].map(k=>[k,memorySchema.properties[k]])),required:['kind','claim','body']};
inputSchema.properties.kind={enum:kinds.slice(0,6)};

