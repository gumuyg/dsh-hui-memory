// 只对已召回的候选做二次核对，不扩大空间、来源或授权。
const route=/中转|经由|必经|要经过|必须经过|途经/;
const place=/^([\p{L}\d]{2,16}?)(?:的出口是|直通|直达|通往|通向|连接|可抵达|到达|连至)([\p{L}\d]{2,16})[。.]?$/u;
const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const filler=/^(?:什么|今天|真的|只要|已经|现在|目前|以前|问题|哪里|怎么|如何|哪个|哪些|确认|应该|允许|需要|不要|消息|假设|内容|不许|直接|只有|提供|回答|结果|是否|以后|任务|事情|办理|时候|只写|发生|之一|或者|可以|写出|告诉|名字|本次|实际|两项|登记|请问|到底|我们|相关|必须|确实|请你|故事|虚构|参考|能否|完成|事实|正确|列出|要求|假如|不能|只答)$/;
const processWord=/顺序|先后|工序|流程|步骤|前置|两步|操作次序/;
const constraint=/允许|能否|可以|可存|准许|许可|禁放|哪两|哪几/;
const mentions=t=>[...new Set(Array.from(segmenter.segment(t),v=>v.segment).filter(v=>v.length>1&&!filler.test(v)&&/^[\p{L}\d_-]+$/u.test(v)))];
const former=/^(以前|从前|原先|曾经)|(?:原来|此前|之前)(?:叫|称|用|是|为)|旧版(?:中|的|为)/;

// 查分享过的歌名时，在同一个分句核对分享者、动作和曲名，不从相邻经历拼接事实。
const sharing=/发给|发来|分享|推荐|放给|给[我你他她][听放]/u;
const sender=s=>s.slice(0,s.search(sharing)).trim().split(/[，,：:]/u).at(-1).replace(/(?:曾经|曾|以前|之前|上次|当时|那天|昨天|后来|又|给我|给你|，|\s)+$/u,'');
export function songRequest(q){
  if(!/(?:歌|曲).{0,14}(?:叫(?:什么|啥)|名字是|名称是)|哪(?:一)?首歌|(?:歌名|曲名)(?:是|叫|[？?]|$)/u.test(q)||!sharing.test(q))return null;
  const who=sender(q.replace(/^(?:请问|还记得|你还记得|你记得|请告诉我)/,'')).match(/[\p{L}\d]{1,12}$/u)?.[0];
  return x=>{
    const titles=new Set();
    for(const line of x.body.split(/(?<=[。！？?!；;])|\n| \/ /u)){
      if(!sharing.test(line)||who&&sender(line)!==who)continue;
      const text=line.slice(line.search(sharing)).trim();
      if(/(?:发给|分享给|推荐给|放给|给)(?:他|她|别人|其他人)|[？?]|没有|并未|没发|不是|并非|不曾|不确定|可能|也许|猜|好像|忘了|计划|打算|下次|想要|将要|叫什么|哪首|是否|如果|要是|吗|《[^》]*》.*《/u.test(text))continue;
      const m=text.match(/^(?:发给|发来|分享|推荐|放给|给[我你他她][听放])(?:过|了|给|我|你|的|听|一|那|这|首|歌曲?|曲子|音乐|名字|歌名|名为|叫做?|是|为|[:：，,\s]){0,22}《([^《》\n]{1,100})》/u);
      if(m&&/(?:听|歌|音乐|曲|放)/u.test(text.slice(0,text.indexOf('《'))))titles.add(m[1]);
      else{
        const plain=text.match(/^[^，,。；《》]{0,24}?(?:歌名|曲名|歌曲?|曲子)(?:叫做?|是|名为|[:：])\s*([\p{L}\d][\p{L}\d ·~-]{0,39})[。！!]?$/u);
        if(plain&&!/什么|未知|不详|不知|忘记/u.test(plain[1]))titles.add(plain[1].trim());
      }
    }
    return titles.size===1?[...titles][0]:null;
  };
}
export function probe(q){
  const current=/目前|现在|现行|当下|仍然|现用|如今|当前/.test(q);
  const name=/称呼|称谓|叫我|怎么称/.test(q);
  const done=/做完|完成|办妥/.test(q);
  const words=mentions(q.slice(0,480)),multi=constraint.test(q);
  const subject=q.replace(/^(?:请问|我们|我的|这个|关于)/,'').match(/^([\p{L}\d_-]{2,12}?)(?:可|能|里|内|允许|准许|上|中|的|需|要)/u)?.[1];
  const head=q.match(/^(?:请问|那|这个)?([\p{L}\d_-]{2,14}?)(?:目前|如今|现行|现在|仍然|之前|当前|最近)/u)?.[1];
  return {
    route:route.test(q),current,workflow:processWord.test(q),
    old:x=>former.test(x.body)&&(current||name),
    match(x){
      const b=x.body;
      if(name&&/(?:叫我|称呼我|称我|我的称谓)/.test(b)&&!former.test(b))return true;
      if(done&&x.truth==='firsthand'&&/(?:已|刚|刚刚)(?:完成|做完|办妥)/.test(b))return true;
      if(head&&b.includes(head)&&!former.test(b))return true;
      if(!x.shared&&x.zone==='memory'&&!former.test(b)){
        if(words.filter(t=>b.includes(t)).length>=2)return true;
        if(multi&&subject&&b.startsWith(subject)&&/允许|可|准许|禁止|不得|不准/.test(b))return true;
      }
      return false;
    }
  };
}
export function linkRoute(q,candidates){
  const edges=[];
  for(const v of candidates.values()){
    const x=v.item;
    if(x.shared||x.conflict||x.truth==='inference'||x.truth==='disputed'||x.zone!=='memory')continue;
    const m=place.exec(x.body);
    if(m)edges.push({v,a:m[1],b:m[2]});
  }
  const routes=new Map();
  for(const left of edges)for(const right of edges){
    const i=q.indexOf(left.a);
    if(i>=0&&left.b===right.a&&left.a!==right.b&&q.indexOf(right.b,i+left.a.length)>=0)
      routes.set(left.b,[left.v,right.v]);
  }
  // 无可核实路径或多条路线不能断言唯一中转点。
  return new Set(routes.size===1?[...routes.values()][0]:[]);
}

// 只沿原文中明确出现的先后连接词回看一跳，不把共现、相邻或推断当成流程。
export function workflow(q,candidates){
  const rows=[...candidates.values()].filter(({item:x})=>!x.shared&&x.zone==='memory'&&!x.conflict&&
    x.truth!=='inference'&&x.truth!=='disputed'&&x.body.length<=240);
  const links=[];
  for(const a of rows.slice(0,24)){
    const m=a.item.body.match(/([\p{L}\d]{2,16}?)(?:之?前|前置)(?:需要|需|必须|应当|应|请|要)?先?(?:进行)?([\p{L}\d]{2,10})[。.]?$/u);
    if(!m)continue;
    const target=m[1].slice(-2);
    if(!q.includes(target))continue;
    const next=rows.filter(b=>a!==b&&b.item.body.includes(m[2])&&b.item.body.includes(target)&&
      /(?:之后|后|再|然后).{1,28}(?:才|方可)/.test(b.item.body)&&!/(?:禁止|不用|无需|不能)/.test(b.item.body));
    if(next.length===1)links.push([a,next[0]]);
  }
  if(links.length===1)for(const [i,v] of links[0].entries()){
    v.anchor=true;v.step=i+1;v.reasons.push('原文顺序'+v.step);
  }
}
