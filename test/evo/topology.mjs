// 只取审核库副本中的连接拓扑。重编编号与标题，浏览器不接触真实正文。
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {Library,requireOk} from '../../lib/evo/db.mjs';
import {graph} from '../../lib/evo/atlas.mjs';
const [from,to]=process.argv.slice(2);
requireOk(from&&to&&existsSync(join(from,'registry.db'))&&!existsSync(to),'需要审核库副本和新目录');
const source=new Library(from),dest=new Library(to);
try{
  const sizes=source.all().map(({id})=>({id,n:source.space(id).one('SELECT count(*) n FROM items').n})).sort((a,b)=>b.n-a.n);
  const g=graph(source.space(sizes[0].id),{limit:20000});
  const labels=new Map(g.nodes.map((n,i)=>[n.id,'node-'+(i+1)]));
  const s=dest.space();
  s.atomic(()=>{
    for(const n of g.nodes){
      const id=labels.get(n.id);
      s.add({id,claim:'节点 '+id,body:'脱敏拓扑验收',kind:n.kind,extra:{region:n.regionKey},status:n.status,strength:n.strength});
    }
    for(const e of g.edges)s.link(labels.get(e.src),labels.get(e.dst),'连接-'+e.kind.length+'-'+e.kind.codePointAt(0),e.w);
  });
  const actual=graph(s,{limit:20000});
  requireOk(actual.edges.length===g.edges.length&&actual.total===g.total,'重编号后连接数不符');
  console.log(JSON.stringify({nodes:g.total,edges:g.edges.length,regions:g.regions.length,bridges:g.bridges.length,scope:'largest single space'}));
}finally{source.close();dest.close()}
