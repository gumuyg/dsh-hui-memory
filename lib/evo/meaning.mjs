// 原文中的绝对日期按 UTC 半开区间保存。含糊的相对时间只作标签，禁止据此补造日期。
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

