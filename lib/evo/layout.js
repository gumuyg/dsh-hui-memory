onmessage=({data:{nodes,edges,regions}})=>{
  const regionOf=new Map(),hubPos=new Map([['hub:main',{x:0,y:0,z:0}]]),all=nodes.concat({id:'hub:main'});
  regions.forEach((r,i)=>{
    for(const id of r.ids)regionOf.set(id,r);
    all.push({id:r.hubId});
    hubPos.set(r.hubId,hubPoint(i,regions.length,135+11*regions.length));
  });
  const positions=layout3d(all,edges,null,{regionOf,hubPos});
  postMessage(positions,[positions.buffer]);
};
