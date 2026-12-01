// Test-only Bot API stub. Never performs network requests.
const admin=Number(process.env.TEST_ADMIN_ID), other=Number(process.env.TEST_OTHER_ID);
let polls=0;
function message(update_id,from,text,extra={}) {return {update_id,message:{message_id:update_id,chat:{id:from,type:'private'},from:{id:from,first_name:'Test'},...(text?{text}:{}),...extra}}}
globalThis.fetch=async (url,init)=>{
 const method=String(url).split('/').pop(),payload=JSON.parse(String(init?.body||'{}'));
 if(method==='getMe')return Response.json({ok:true,result:{id:1,username:'mock_bot'}});
 if(method==='getUpdates') {
  if(polls++===0) return Response.json({ok:true,result:[
   message(1,other,'/broadcast'),message(2,other,'/start'),message(3,admin,'/broadcast'),
   message(4,admin,null,{photo:[{file_id:'sample'}],caption:'Тестовый пост'}),message(5,admin,'/broadcast_confirm'),message(6,other,'/stopads'),message(7,admin,'/broadcast_status'),
  ]});
  setTimeout(()=>process.kill(process.pid,'SIGTERM'),50);return Response.json({ok:true,result:[]});
 }
 if(method==='sendMessage')process.stdout.write(`MOCK_SEND ${JSON.stringify(payload)}\n`);
 return Response.json({ok:true,result:{message_id:999}});
};
