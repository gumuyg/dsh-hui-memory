// 与面板共用同一套北京时间规则，时间区间左闭右开。
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing
// 仅列法定假日，不将工作日调休误判为低峰。未收录年份的工作日保守避峰。
const dsHolidays={
  2026:'01-01 02-16 02-17 02-18 02-19 04-05 05-01 05-02 06-19 09-25 10-01 10-02 10-03',
  2027:'01-01 02-05 02-06 02-07 02-08 04-05 05-01 05-02 06-09 09-15 10-01 10-02 10-03'
};
export function beijingTime(d=new Date()){
  const b=new Date(d.getTime()+8*3600000),day=b.toISOString().slice(0,10),weekday=b.getUTCDay();
  const holiday=!!dsHolidays[day.slice(0,4)]?.split(' ').includes(day.slice(5));
  return {day,weekday,minute:b.getUTCHours()*60+b.getUTCMinutes(),holiday,hasPeak:weekday>0&&weekday<6&&!holiday};
}
export const clockLabel=m=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
export const peakMinute=m=>m>=540&&m<720||m>=840&&m<1080;
export function allowedMinutes(p,hasPeak=true){
  const minutes=t=>Number(t.slice(0,2))*60+Number(t.slice(3));
  const range=(a,b)=>{const x=minutes(a),y=minutes(b);return m=>x<y?m>=x&&m<y:m>=x||m<y};
  const windows=p.mode==='window'?p.windows.map(([a,b])=>range(a,b)):[];
  const silent=p.quiet&&range(p.from,p.to),out=[];
  for(let m=0;m<1440;m++){
    if(p.offPeak&&hasPeak&&peakMinute(m)||silent&&silent(m))continue;
    if(!windows.length||windows.some(test=>test(m)))out.push(m);
  }
  return out;
}
