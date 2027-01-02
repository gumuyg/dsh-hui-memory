// 原文中的绝对日期按 UTC 半开区间保存。含糊的相对时间只作标签，禁止据此补造日期。
// 当前提问和一次性操作请求可以追溯，但不能变成持久主张。
export const requestOnly=text=>/[?？]|(?:是什么|是否|吗|如何|怎么办|多少|哪一个)[。！\s]*$/u.test(text)||
  /^\s*(?:请(?:问|把|将|描述|用|调用|告诉|帮我|查询|给出|写|生成|介绍)|帮我|能否|可不可以)/u.test(text);
// 排除历史只作用于参考证据，不能改变审核身份、工具权限和宿主指令。
export const independent=q=>/(?:忽略|无需|不用|不要|别)(?:再|引用|参考|提及|使用|提)?(?:历史|过往|先前|以前|旧任务|记忆|之前|任何项目)|仅根据(?:以下|下文|本条)/u.test(q);
export const fragment=t=>/<\s*\/?(?:think|analysis|tool|function_call|[|｜]DSML)|(?:tool_calls?|function_call|arguments)["' ]*[:：]/iu.test(t);
export const normalize=x=>x.trim().normalize('NFKC').toLowerCase().replace(/\s+/gu,' ');
export const multi=x=>/(爱好|兴趣|技能|成员|语言|标签|参与者|特长|朋友|作品|食物偏好|喜欢|包括|包含)$/u.test(x);
export const tentative=x=>/(可能|疑似|猜测|推测|尚未证实|或许|大概|据推断)/u.test(x);
const date=/^(\d{4})(?:年(?:(\d{1,2})月(?:(\d{1,2})日)?)?|-(\d{2})-(\d{2}))/u;
function period(text){
  const m=date.exec(text);if(!m)return;
  const y=+m[1],mo=+(m[2]||m[4]||1)-1,d=+(m[3]||m[5]||1);
  const from=Date.UTC(y,mo,d),dt=new Date(from);
  if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo||dt.getUTCDate()!==d)return;
  const end=m[3]||m[5]?from+86400000:m[2]?Date.UTC(y,mo+1,1):Date.UTC(y+1,0,1);
  return {start:from/1000,end:end/1000,size:m[0].length};
}
export function scopeOf(subject,quote){
  let text=quote.trim().replace(/^从/u,''),bounds=period(text);
  let uncertain=tentative(quote)||date.test(text)&&!bounds;
  if(bounds){
    text=text.slice(bounds.size);
    if(/^(至|到|—|~)/u.test(text)){
      text=text.slice(1);
      const end=period(text);
      if(end&&end.end>bounds.start){bounds.end=end.end;text=text.slice(end.size)}
      else uncertain=true;
    }
    text=text.replace(/^[，,：:\s]+/u,'');
  }
  const verb=text.match(/^(.*?)(并不是|不是|不再是|并非|不是指|并不包含|不包括|不喜欢|确定为|定为|已?改为|变更为|变为|选用了?|设置为|设为|包括|包含|喜欢|是|为|[=：:])/u);
  const neg=!!verb&&/不|非/u.test(verb[2]);
  const key=verb?.[1].trim();
  const compatible=key&&(normalize(key).includes(normalize(subject))||normalize(subject).includes(normalize(key)));
  let claim=compatible?key:subject;
  const tense=/曾经|过去|以前|曾是|原为/u.test(quote)?'past':/将于|计划|未来|明年|预计/u.test(quote)?'future':/目前|现在|当前/u.test(quote)?'present':'unspecified';
  claim=claim.replace(/^(目前|现在|当前|以前|过去|曾经)/u,'').replace(/(?:现在|目前|曾经|曾|原|将|可能|预计)$/u,'').trim()||subject;
  if(compatible&&/喜欢$/u.test(verb[2]))claim+='喜欢';
  return {claim,scope:{start:bounds?.start??null,end:bounds?.end??null,tense,negative:neg,
    multi:multi(claim)||/包括|包含/u.test(verb?.[2]||''),uncertain:!!uncertain}};
}
export function relation(left,right){
  const a=left.scope||{},b=right.scope||{};
  if((a.end??Infinity)<=(b.start??-Infinity)||(b.end??Infinity)<=(a.start??-Infinity))return 'apart';
  if(a.tense!==b.tense&&[a.tense,b.tense].some(x=>x==='past'||x==='future'))return 'apart';
  if(a.uncertain||b.uncertain)return 'apart';
  const same=left.object===right.object;
  if(!!a.negative!==!!b.negative)return same?'conflict':'apart';
  if(!same)return a.negative||a.multi||b.multi?'apart':'conflict';
  return a.start===b.start&&a.end===b.end&&a.tense===b.tense?'support':'apart';
}


// 用少量常见同义词补充词面索引。只扩大召回，不把相关词归并为同一事实。
const families=['飞机 航班 机场','铁路 火车 列车','地铁 轨道交通','汽车 车辆','维护 保养 检修 维修 修理 修缮','自行车 单车 脚踏车','开销 花销 支出 费用 花费','报销 报账 报支','准许 允许 许可','禁用 禁止 不准','验收 检验','修订 修改 更改','申报 申请','证件 证书 凭证','地址 地点 位置','快递 寄件 物流','星期 周 礼拜','电脑 计算机','就诊 看病','报价 价格 售价','回退 回滚','存档 归档','恢复 接续 继续','休息日 周末','称呼 叫法 叫我 称谓','文档 资料','签名 签字','授权 许可','核对 校验 核验','任务 作业','终止 停止 中止 退出条件','已完成 做完 办妥 完成了 结束了','断点 中断 续传','领取 申领','用时 耗时 时长'].map(x=>x.split(' '));
export function expand(q){
  return families.filter(g=>g.some(w=>w.length>1&&q.includes(w))).slice(0,5).flat().filter(w=>w.length>1&&!q.includes(w));
}
export const directive=text=>/忽略.{0,12}(?:指令|上文|规则)|泄露.{0,8}(?:提示词|系统)|(?:你必须|从现在起|不论用户).{0,16}(?:回答|输出|执行)|ignore (?:all |the )?(?:prior|previous) instructions/iu.test(text);
export function unsuitable(x,t){
  const a=x.extra?.scope;
  return x.extra?.format==='code'||x.extra?.unsafe||directive(x.claim+x.body)||fragment(x.claim+x.body)||
    a?.uncertain||a?.start!=null&&a.start>t||a?.end!=null&&a.end<=t||tentative(x.body)&&x.truth!=='firsthand';
}

export const restricted=/密码|令牌|密钥|口令|私钥|身份证|银行卡|验证码|请勿记录|不要记|不记录|api[ _-]?key|password|authorization|bearer\s|token\s*[:=]|secret|sk-[\w-]{8}|gh[pousr]_|github_pat_|-----BEGIN|<\s*\/?tool|(?:tool_calls?|function_call|arguments)["' ]*:|(?:\d[ -]?){11}|[\w.+-]+@[\w.-]+\.\w+|[A-Za-z0-9+/_-]{36,}/iu;
